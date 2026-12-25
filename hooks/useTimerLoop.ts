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
import { musicSectionStarts, musicTarget, sequenceForMusic } from '@/lib/audio/musicSync';
import type { StyleId } from '@/lib/music/types';
import { planFromSequence } from '@/lib/music/plan';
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

/**
 * How far ahead tones are planned (ms). Web schedules them on the audio
 * clock, so they still play when the tab is in the background and the loop
 * runs rarely or not at all. Native plays each tone on the tick it comes
 * due and only needs to see the next tick.
 */
const WEB_CUE_HORIZON_MS = 5 * 60 * 1000;
const NATIVE_CUE_HORIZON_MS = 1000;

/** Web: the tone plan is extended at least this often (ms). */
const WEB_CUE_RESYNC_MS = 1000;

/** Web: shortest time between two syncs of the tone plan (ms). */
const WEB_CUE_RETRY_MS = 50;

/** Web: tones this far ahead make room for themselves in the music (ms). */
const MUSIC_DUCK_HORIZON_MS = 4000;

/**
 * Web: tick interval of the timer that runs beside requestAnimationFrame
 * (ms). A background tab gets no animation frames; this keeps the engine
 * and the tone plan moving there.
 */
const WEB_BACKGROUND_TICK_MS = 1000;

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

  /**
   * Choose the music of this workout (web), or null for none. Can be called
   * before the workout starts, so the first drop is ready, and at any time
   * during it. The music follows the timer.
   */
  setMusic: (sequence: Sequence, style: StyleId | null) => Promise<void>;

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

  // Web: the engine state the tone plan was last made for, and when. The
  // plan only changes when the state does, so it is not rebuilt each frame.
  const cueSyncRef = useRef({ key: '', at: 0 });
  const backgroundTickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Web: the music of this workout, null while it is off. `key` and `at`
  // are for the ducks what cueSyncRef is for the tones.
  const musicRef = useRef<{ starts: number[]; key: string; at: number } | null>(null);
  const musicSeedRef = useRef(0);

  // -----------------------------------------------------------------------
  // State — drives UI re-renders.
  // -----------------------------------------------------------------------

  const [tickData, setTickData] = useState<TimerTickData | null>(null);
  const [isActive, setIsActive] = useState(false);

  // Global audio settings (each overrides the per-sequence config when off).
  const globalVoiceEnabled = useSettingsStore((s) => s.settings.voiceCountdownEnabled);
  const globalBeepsEnabled = useSettingsStore((s) => s.settings.beepsEnabled);

  // -----------------------------------------------------------------------
  // Tones — played from the engine's plan
  // -----------------------------------------------------------------------

  const syncTones = useCallback(() => {
    const engine = engineRef.current;
    const audio = audioRef.current;
    const sequence = sequenceRef.current;
    const isWeb = Platform.OS === 'web';

    // The "Interval beeps" toggle in Settings is the master switch over
    // the per-sequence setting.
    const beeps = globalBeepsEnabled && !!sequence?.audio_config.use_builtin_beeps;
    const halfway = !!sequence?.audio_config.halfway_alert;

    if (isWeb) {
      const state = engine.getState();
      const key = state
        ? [
            state.status,
            state.currentRound,
            state.currentIntervalIndex,
            state.isRestBetweenSets,
            state.absoluteStartTime,
            state.pausedElapsed,
            state.finishAfterRound,
            beeps,
            halfway,
            audio.isMuted(),
          ].join('|')
        : '';
      const last = cueSyncRef.current;
      const wait = key === last.key ? WEB_CUE_RESYNC_MS : WEB_CUE_RETRY_MS;
      if (Date.now() - last.at < wait) return;

      const done = audio.syncCues(
        engine.getUpcomingCues({ horizonMs: WEB_CUE_HORIZON_MS, beeps, halfway }),
      );
      // Not done: the audio context is not running yet (it is starting, or
      // the browser waits for a tap). An empty key makes the next try soon.
      cueSyncRef.current = { key: done ? key : '', at: Date.now() };
      return;
    }

    audio.syncCues(engine.getUpcomingCues({ horizonMs: NATIVE_CUE_HORIZON_MS, beeps, halfway }));
  }, [globalBeepsEnabled]);

  // -----------------------------------------------------------------------
  // Music — follows the engine's state
  // -----------------------------------------------------------------------

  const syncMusic = useCallback(() => {
    const music = musicRef.current;
    const sequence = sequenceRef.current;
    if (!music || !sequence) return;

    const engine = engineRef.current;
    const audio = audioRef.current;
    const state = engine.getState();
    const target = musicTarget(sequence, state, music.starts);
    audio.syncMusic(target, state?.status === 'completed');

    const beeps = globalBeepsEnabled && sequence.audio_config.use_builtin_beeps;
    const key = `${state?.status}|${target?.originMs}|${beeps}`;
    if (key === music.key && Date.now() - music.at < WEB_CUE_RESYNC_MS) return;
    const done = audio.syncMusicDucks(
      engine.getUpcomingCues({
        horizonMs: MUSIC_DUCK_HORIZON_MS,
        beeps,
        halfway: sequence.audio_config.halfway_alert,
      }),
    );
    music.key = done ? key : '';
    music.at = Date.now();
  }, [globalBeepsEnabled]);

  // -----------------------------------------------------------------------
  // Voice — spoken as the engine reports each moment
  // -----------------------------------------------------------------------

  const speakCues = useCallback(
    (cues: ToneName[], sequence: Sequence | null) => {
      if (!sequence) return;

      const audio = audioRef.current;
      // Voice is only enabled if BOTH the global setting AND the per-sequence
      // setting are true. The global toggle in Settings is the master switch.
      const voiceEnabled = globalVoiceEnabled && sequence.audio_config.use_voice_countdown;

      for (const cue of cues) {
        switch (cue) {
          case 'countdown3':
            audio.speakCountdown(3, voiceEnabled);
            break;

          case 'countdown2':
            audio.speakCountdown(2, voiceEnabled);
            break;

          case 'countdown1':
            audio.speakCountdown(1, voiceEnabled);
            break;

          case 'halfway':
            if (sequence.audio_config.halfway_alert) {
              audio.speakHalfway(voiceEnabled);
            }
            break;
        }
      }
    },
    [globalVoiceEnabled],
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

    // Moments the voice speaks at. The tones are not played from these; see
    // syncTones below.
    if (data.status === 'running' || data.status === 'completed') {
      const cues = engine.getAudioCuesToFire(data.remainingMs);
      // Describes the interval that ended, which the engine may already have
      // advanced past.
      const endContext = engine.consumeEndCueContext();

      if (cues.length > 0) {
        speakCues(cues, sequenceRef.current);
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

    // Tones. Also runs while paused, where the plan is empty and tones
    // that were scheduled ahead are cancelled.
    syncTones();
    syncMusic();

    // Update state for UI.
    setTickData(data);
    setIsActive(data.status === 'running' || data.status === 'paused');

    // If workout just completed, stop the loop.
    if (data.status === 'completed') {
      stopLoop();
      clearTimerSession();
      cancelScheduledNotifications();
    }
  }, [speakCues, syncTones, syncMusic]);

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
      backgroundTickRef.current = setInterval(performTick, WEB_BACKGROUND_TICK_MS);
    } else {
      // setInterval at 100ms for native — absolute time prevents drift.
      loopIdRef.current = setInterval(performTick, NATIVE_TICK_INTERVAL_MS);
    }
  }, [performTick]);

  const stopLoop = useCallback(() => {
    isRunningRef.current = false;

    if (backgroundTickRef.current !== null) {
      clearInterval(backgroundTickRef.current);
      backgroundTickRef.current = null;
    }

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
    // Cancel the tones that were scheduled ahead.
    audioRef.current.syncCues([]);
    if (musicRef.current) audioRef.current.syncMusic(null);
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

  const setMusic = useCallback(async (sequence: Sequence, style: StyleId | null) => {
    if (Platform.OS !== 'web') return;
    const audio = audioRef.current;
    if (!style) {
      if (musicRef.current) audio.loadMusic(null);
      musicRef.current = null;
      return;
    }

    await audio.initialize();

    // One seed for the whole workout: another style plays the same class.
    if (musicSeedRef.current === 0) {
      musicSeedRef.current = 1 + Math.floor(Math.random() * 0x7ffffffe);
    }
    const starts = musicSectionStarts(sequence);
    const target = musicTarget(sequence, engineRef.current.getState(), starts);
    audio.loadMusic(
      {
        plan: planFromSequence(sequenceForMusic(sequence)),
        style,
        seed: musicSeedRef.current,
        countdown: false,
      },
      target ? Math.max(0, (Date.now() - target.originMs) / 1000) : 0,
    );
    musicRef.current = { starts, key: '', at: 0 };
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
    setMusic,
    isActive,
  };
}
