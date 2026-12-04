/**
 * useTimerLoop — React hook that drives the Schlag workout timer.
 *
 * Platform-adaptive tick loop:
 *   - Web: `requestAnimationFrame` for smooth 60fps progress bars.
 *   - Native: `setInterval` at 100ms with drift correction via absolute time.
 *
 * Responsibilities:
 *   1. Create and manage TimerEngine + AudioEngine instances.
 *   2. Run the tick loop, updating state each frame.
 *   3. Fire audio cues detected by the engine.
 *   4. Handle AppState transitions (save session on background, restore on foreground).
 *   5. Expose imperative controls (start, pause, resume, skip, stop, finishAfterRound).
 *
 * All timing uses absolute timestamps — see TimerEngine for details.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, AppStateStatus, Platform } from 'react-native';

import type { Sequence, TimerTickData, ToneName } from '@/types';
import { TimerEngine } from '@/lib/timer/timerEngine';
import { AudioEngine } from '@/lib/audio/audioEngine';
import { computeUpcomingBoundaries } from '@/lib/timer/timerCalculations';
import {
  requestNotificationPermission,
  scheduleIntervalNotifications,
  cancelScheduledNotifications,
} from '@/lib/notifications';
import { useSettingsStore } from '@/stores/settingsStore';
import {
  saveTimerSession,
  clearTimerSession,
  getTimerSession,
} from '@/lib/storage';

// ---------------------------------------------------------------------------
// Tick interval for native (ms).
// 100ms balances battery life with responsive display updates.
// ---------------------------------------------------------------------------

const NATIVE_TICK_INTERVAL_MS = 100;

/** How long after the end double-beep (210ms) a start beep is dropped. */
const END_BEEP_GUARD_MS = 250;

// ---------------------------------------------------------------------------
// Hook return type
// ---------------------------------------------------------------------------

/** Max age of a saved session before it's considered stale (24 hours). */
const SESSION_STALE_MS = 24 * 60 * 60 * 1000;

export interface UseTimerLoopReturn {
  /** Current timer snapshot, or null when no workout is active. */
  tickData: TimerTickData | null;

  /** Start a new workout with the given sequence. */
  start: (sequence: Sequence) => Promise<void>;

  /**
   * Attempt to restore a saved session from MMKV.
   * Returns true if a valid session was restored, false otherwise.
   * The caller should fall back to start() if this returns false.
   */
  restore: (sequence: Sequence) => Promise<boolean>;

  /** Pause the running timer. */
  pause: () => void;

  /** Resume from paused state. */
  resume: () => void;

  /** Skip to the next interval. */
  skip: () => void;

  /** Stop the workout entirely. */
  stop: () => void;

  /** In infinite mode, finish after the current round. */
  finishAfterRound: () => void;

  /** Mute or unmute all audio cues (session-transient, not persisted). */
  setMuted: (muted: boolean) => void;

  /** Whether the timer is actively running or paused. */
  isActive: boolean;
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useTimerLoop(): UseTimerLoopReturn {
  // -----------------------------------------------------------------------
  // Refs — mutable values that persist across renders without triggering
  // re-renders. The engine and audio system are intentionally NOT in state.
  // -----------------------------------------------------------------------

  const engineRef = useRef<TimerEngine>(new TimerEngine());
  const audioRef = useRef<AudioEngine>(new AudioEngine());
  const loopIdRef = useRef<number | ReturnType<typeof setInterval> | null>(null);
  const isRunningRef = useRef(false);
  const sequenceRef = useRef<Sequence | null>(null);

  // Name spoken by the most recent end cue. Held across ticks so the start
  // cue for the same interval, which can arrive on the next tick, does not
  // announce it a second time.
  const announcedByEndRef = useRef<string | null>(null);

  // When the end double-beep was last played. The start beep of the next
  // interval is the same pitch at full scale; played over the double-beep
  // the two sum past full scale and clip. Held across ticks because the end
  // cue can pre-fire one tick before the start cue.
  const endBeepAtRef = useRef(0);

  // -----------------------------------------------------------------------
  // State — drives UI re-renders.
  // -----------------------------------------------------------------------

  const [tickData, setTickData] = useState<TimerTickData | null>(null);
  const [isActive, setIsActive] = useState(false);

  // Global audio settings (each overrides the per-sequence config when off).
  const globalVoiceEnabled = useSettingsStore((s) => s.settings.voiceCountdownEnabled);
  const globalBeepsEnabled = useSettingsStore((s) => s.settings.beepsEnabled);

  // -----------------------------------------------------------------------
  // Audio cue dispatcher
  // -----------------------------------------------------------------------

  const dispatchAudioCues = useCallback(
    (cues: ToneName[], sequence: Sequence | null) => {
      if (!sequence) return;

      const audio = audioRef.current;
      // Voice is only enabled if BOTH the global setting AND the per-sequence
      // setting are true. The global toggle in Settings is the master switch.
      const voiceEnabled = globalVoiceEnabled && sequence.audio_config.use_voice_countdown;
      // Same rule for beeps: the "Interval beeps" toggle in Settings is the
      // master switch over the per-sequence setting.
      const beepsEnabled = globalBeepsEnabled && sequence.audio_config.use_builtin_beeps;

      for (const cue of cues) {
        switch (cue) {
          case 'intervalStart':
            if (beepsEnabled) audio.playIntervalStart();
            break;

          case 'countdown3':
            if (beepsEnabled || voiceEnabled) {
              audio.playCountdown(3, voiceEnabled);
            }
            break;

          case 'countdown2':
            if (beepsEnabled || voiceEnabled) {
              audio.playCountdown(2, voiceEnabled);
            }
            break;

          case 'countdown1':
            if (beepsEnabled || voiceEnabled) {
              audio.playCountdown(1, voiceEnabled);
            }
            break;

          case 'intervalEnd':
            if (beepsEnabled) audio.playIntervalEnd();
            break;

          case 'workoutComplete':
            // Cannot be disabled per PRD.
            audio.playWorkoutComplete();
            break;

          case 'pauseClick':
            audio.playPauseClick();
            break;

          case 'halfway':
            if (sequence.audio_config.halfway_alert) {
              audio.playHalfway(voiceEnabled);
            }
            break;
        }
      }
    },
    [globalVoiceEnabled, globalBeepsEnabled],
  );

  // -----------------------------------------------------------------------
  // Tick function (called every frame or interval)
  // -----------------------------------------------------------------------

  const performTick = useCallback(() => {
    const engine = engineRef.current;
    const data = engine.tick();

    if (!data) {
      setTickData(null);
      setIsActive(false);
      return;
    }

    // Check for audio cues to fire. 'completed' is included because the
    // completion flourish is emitted by the same tick that ends the workout.
    if (data.status === 'running' || data.status === 'completed') {
      const cues = engine.getAudioCuesToFire(data.remainingMs);
      // Describes the interval that ended, which the engine may already have
      // advanced past — data.isRestBetweenSets refers to the new one.
      const endContext = engine.consumeEndCueContext();

      if (cues.length > 0) {
        // When a rest period ends, suppress the intervalEnd double-beep (the
        // voice announcement still fires below). This prevents a burst of
        // beeps at the rest-to-work transition.
        let toPlay = endContext?.endedDuringRest
          ? cues.filter((c) => c !== 'intervalEnd')
          : cues;
        // The end double-beep already marks the boundary: drop the start
        // beep that would play over it.
        if (toPlay.includes('intervalEnd')) {
          endBeepAtRef.current = Date.now();
        }
        if (Date.now() - endBeepAtRef.current < END_BEEP_GUARD_MS) {
          toPlay = toPlay.filter((c) => c !== 'intervalStart');
        }
        if (toPlay.length > 0) {
          dispatchAudioCues(toPlay, sequenceRef.current);
        }
      }

      // Speak next interval name when the interval-end cue fires.
      if (endContext?.nextIntervalName) {
        const seq = sequenceRef.current;
        if (globalVoiceEnabled && seq?.audio_config.use_voice_countdown) {
          audioRef.current.speakNextInterval(
            endContext.nextIntervalName,
            true,
          );
          announcedByEndRef.current = endContext.nextIntervalName;
        }
      }

      // v2: Announce current interval name at the start. The end cue names
      // the interval that is starting, so this must not say it again. The
      // two can land on the same tick (the engine advanced first) or on
      // consecutive ticks (the end cue pre-fired while the old interval was
      // still counting down), which is why the check spans ticks. The ref is
      // cleared straight after, so it only ever suppresses the one
      // announcement that follows its own end cue.
      if (cues.includes('intervalStart')) {
        const alreadyAnnounced =
          data.currentInterval.name === announcedByEndRef.current;
        announcedByEndRef.current = null;

        const seq = sequenceRef.current;
        if (!alreadyAnnounced && globalVoiceEnabled && seq?.audio_config.announce_interval_names && seq.audio_config.use_voice_countdown) {
          audioRef.current.speakNextInterval(
            data.currentInterval.name,
            true,
          );
        }
      }
    }

    // Update state for UI.
    setTickData(data);
    setIsActive(data.status === 'running' || data.status === 'paused');

    // If workout just completed, stop the loop.
    if (data.status === 'completed') {
      stopLoop();
      clearTimerSession();
      cancelScheduledNotifications();
    }
  }, [dispatchAudioCues]);

  // -----------------------------------------------------------------------
  // Loop management
  // -----------------------------------------------------------------------

  const startLoop = useCallback(() => {
    if (isRunningRef.current) return;
    isRunningRef.current = true;

    if (Platform.OS === 'web') {
      // requestAnimationFrame loop for smooth 60fps progress bar.
      const rafLoop = () => {
        if (!isRunningRef.current) return;
        performTick();
        loopIdRef.current = requestAnimationFrame(rafLoop);
      };
      loopIdRef.current = requestAnimationFrame(rafLoop);
    } else {
      // setInterval at 100ms for native — absolute time prevents drift.
      loopIdRef.current = setInterval(performTick, NATIVE_TICK_INTERVAL_MS);
    }
  }, [performTick]);

  const stopLoop = useCallback(() => {
    isRunningRef.current = false;

    if (loopIdRef.current !== null) {
      if (Platform.OS === 'web') {
        cancelAnimationFrame(loopIdRef.current as number);
      } else {
        clearInterval(loopIdRef.current as ReturnType<typeof setInterval>);
      }
      loopIdRef.current = null;
    }
  }, []);

  // -----------------------------------------------------------------------
  // Public controls
  // -----------------------------------------------------------------------

  const start = useCallback(
    async (sequence: Sequence) => {
      const audio = audioRef.current;
      const engine = engineRef.current;

      // Initialize audio (pre-load tones, set audio mode).
      await audio.initialize();

      // Unlock Web Audio on the gesture that starts the workout.
      if (Platform.OS === 'web') {
        audio.unlockWebAudio();
      }

      // Lazily request notification permission on native (non-blocking —
      // if denied, background notifications are skipped but everything
      // else works). Also clear any stale scheduled notifications.
      requestNotificationPermission();
      cancelScheduledNotifications();

      sequenceRef.current = sequence;
      announcedByEndRef.current = null;
      engine.startWorkout(sequence);

      startLoop();
    },
    [startLoop],
  );

  const restore = useCallback(
    async (sequence: Sequence): Promise<boolean> => {
      const saved = getTimerSession();
      if (!saved) return false;

      // Validate the session matches this sequence.
      if (saved.sequenceId !== sequence.id) {
        clearTimerSession();
        return false;
      }

      // Discard stale sessions (> 24 hours old).
      if (Date.now() - saved.savedAt > SESSION_STALE_MS) {
        clearTimerSession();
        return false;
      }

      // Only restore running/paused sessions.
      if (saved.state.status !== 'running' && saved.state.status !== 'paused') {
        clearTimerSession();
        return false;
      }

      const audio = audioRef.current;
      const engine = engineRef.current;

      await audio.initialize();
      if (Platform.OS === 'web') {
        audio.unlockWebAudio();
      }

      // Back in the foreground — in-app cues take over from any
      // notifications scheduled before the process was killed.
      requestNotificationPermission();
      cancelScheduledNotifications();

      sequenceRef.current = sequence;
      announcedByEndRef.current = null;
      engine.restoreSession(saved, sequence);

      // The engine rejects sessions whose interval index is out of range
      // for this sequence (e.g. the sequence was edited after the process
      // was killed) — fall back to a fresh start.
      if (!engine.isActive()) {
        clearTimerSession();
        sequenceRef.current = null;
        return false;
      }

      startLoop();
      return true;
    },
    [startLoop],
  );

  const pause = useCallback(() => {
    const engine = engineRef.current;
    engine.pause();
    audioRef.current.playPauseClick();
    cancelScheduledNotifications();

    // Perform one final tick to update UI to paused state.
    performTick();
  }, [performTick]);

  const resume = useCallback(() => {
    const engine = engineRef.current;
    engine.resume();
    audioRef.current.playPauseClick();

    // Ensure the loop is running (it may have been stopped during background).
    if (!isRunningRef.current) {
      startLoop();
    }
  }, [startLoop]);

  const skip = useCallback(() => {
    engineRef.current.skip();
    // Tick immediately to update UI and fire the new interval's start cue.
    performTick();
  }, [performTick]);

  const stop = useCallback(() => {
    stopLoop();
    engineRef.current.stop();
    audioRef.current.stopSpeech();
    clearTimerSession();
    cancelScheduledNotifications();
    sequenceRef.current = null;
    setTickData(null);
    setIsActive(false);
  }, [stopLoop]);

  const finishAfterRound = useCallback(() => {
    engineRef.current.requestFinishAfterRound();
  }, []);

  const setMuted = useCallback((muted: boolean) => {
    audioRef.current.setMuted(muted);
  }, []);

  // -----------------------------------------------------------------------
  // AppState handling (background / foreground)
  // -----------------------------------------------------------------------

  useEffect(() => {
    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      const engine = engineRef.current;

      if (nextAppState === 'background' || nextAppState === 'inactive') {
        // Save session to MMKV so the workout survives a process kill.
        const session = engine.saveSession();
        if (session) {
          saveTimerSession(session);
        }

        // Native: JS audio cues cannot fire while backgrounded in a
        // managed app, so schedule OS-level local notifications at each
        // upcoming interval boundary instead. Idempotent across repeated
        // inactive/background transitions (schedule replaces schedule).
        // When the user has muted in-app audio, notifications are
        // scheduled silently (banner only, no sound).
        if (Platform.OS !== 'web') {
          const state = engine.getState();
          const sequence = engine.getSequence();
          if (state?.status === 'running' && sequence) {
            try {
              scheduleIntervalNotifications(
                computeUpcomingBoundaries(sequence, state),
                audioRef.current.isMuted(),
              );
            } catch {
              // Never let boundary math crash the AppState listener —
              // background notifications are best-effort.
            }
          }
        }

        // On web, the browser may throttle timers but the absolute-time
        // approach ensures correct display when the tab re-focuses.
      }

      if (nextAppState === 'active') {
        // Coming back to foreground — in-app cues take over again.
        cancelScheduledNotifications();

        if (engine.isActive()) {
          // The absolute-time approach means tick() will automatically
          // compute the correct remaining time — no adjustment needed.
          // Just ensure the loop is running.
          if (!isRunningRef.current) {
            startLoop();
          }

          // Perform an immediate tick to snap the display.
          performTick();
        }
      }
    };

    const subscription = AppState.addEventListener('change', handleAppStateChange);

    return () => {
      subscription.remove();
    };
  }, [startLoop, performTick]);

  // -----------------------------------------------------------------------
  // Cleanup on unmount
  // -----------------------------------------------------------------------

  useEffect(() => {
    return () => {
      stopLoop();
      cancelScheduledNotifications();
      audioRef.current.cleanup().catch(() => {});
    };
  }, [stopLoop]);

  // -----------------------------------------------------------------------
  // Return
  // -----------------------------------------------------------------------

  return {
    tickData,
    start,
    restore,
    pause,
    resume,
    skip,
    stop,
    finishAfterRound,
    setMuted,
    isActive,
  };
}
