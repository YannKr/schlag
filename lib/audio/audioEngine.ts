/**
 * AudioEngine — Orchestrator combining tones and speech for Schlag.
 *
 * Provides a high-level API that the timer loop calls to play interval
 * start beeps, countdown tones, voice announcements, etc.  Internally
 * selects the correct ToneGenerator implementation (native via expo-audio
 * or web via Web Audio API) based on the current platform.
 *
 * Tones come from the cue plan (lib/timer/cuePlan.ts), which gives each
 * tone an absolute time. On web the plan is scheduled on the audio clock
 * ahead of time. On native, where a player cannot be scheduled, each tone
 * is played by the tick on which it comes due.
 *
 * Usage:
 *   const audio = new AudioEngine();
 *   await audio.initialize();
 *   audio.unlockWebAudio();          // call from a user gesture on web
 *   audio.syncCues(engine.getUpcomingCues(...));   // every tick
 */

import { Platform } from 'react-native';
import type { ToneName } from '@/types';
import type { PlannedCue } from '@/lib/timer/cuePlan';
import { useSettingsStore } from '@/stores/settingsStore';
import { ToneGenerator } from './toneGenerator';
import { ToneGeneratorWeb } from './toneGenerator.web';
import { SpeechEngine } from './speechEngine';

// ---------------------------------------------------------------------------
// Type for the union of tone generator interfaces
// ---------------------------------------------------------------------------

interface IToneGenerator {
  initialize(): Promise<void>;
  playTone(name: ToneName, volume?: number): Promise<void>;
  cleanup(): Promise<void>;
}

/** Pre-fire buffer for native tones (ms): players start with some latency. */
const NATIVE_PRE_FIRE_MS = 50;

/** Ids of played cues kept on native, so that no cue plays twice. */
const MAX_PLAYED_IDS = 200;

/**
 * Firefox plays a noise around system speech, which tab mute does not
 * silence, so no workout cue is spoken there.
 */
function isFirefox(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof navigator !== 'undefined' &&
    /Firefox\//.test(navigator.userAgent ?? '')
  );
}

// ---------------------------------------------------------------------------
// AudioEngine
// ---------------------------------------------------------------------------

export class AudioEngine {
  private toneGenerator: IToneGenerator;
  private speechEngine: SpeechEngine;
  private initialized = false;
  private muted = false;

  /** Native only: ids of the planned cues that have been played. */
  private playedCueIds: Set<string> = new Set();

  constructor() {
    // Select the platform-appropriate tone generator.
    if (Platform.OS === 'web') {
      this.toneGenerator = new ToneGeneratorWeb();
    } else {
      this.toneGenerator = new ToneGenerator();
    }

    // Resolve the active voice on every utterance so a Settings change
    // takes effect on the next cue without reconstructing the engine.
    this.speechEngine = new SpeechEngine(() => this.getActiveVoice());
  }

  private getActiveVoice(): string | null | undefined {
    return useSettingsStore.getState().settings.selectedVoiceId;
  }

  /**
   * Master volume for built-in tones, read fresh on every cue so the
   * Settings slider takes effect immediately. Clamped to 0..1; a missing or
   * malformed stored value falls back to full scale.
   */
  private getBeepVolume(): number {
    const volume = useSettingsStore.getState().settings.beepVolume;
    if (typeof volume !== 'number' || !Number.isFinite(volume)) return 1;
    return Math.min(1, Math.max(0, volume));
  }

  // -----------------------------------------------------------------------
  // Lifecycle
  // -----------------------------------------------------------------------

  /**
   * Initialize the audio system.
   * On native: sets AVAudioSession and pre-loads all tone sounds.
   * On web: creates the AudioContext (still suspended until user gesture).
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;

    await this.toneGenerator.initialize();
    this.initialized = true;
  }

  /**
   * Resume the Web AudioContext and pre-warm the TTS engine after a user
   * gesture. No-op on native platforms.
   *
   * Web SpeechSynthesis requires a user gesture before the first speak() will
   * run, so we piggy-back the TTS prewarm on the same gesture that unlocks
   * Web Audio. This cuts first-utterance latency on web the same way the
   * cold-start prewarm does on native.
   * Firefox is excluded, see `isFirefox`.
   */
  unlockWebAudio(): void {
    if (Platform.OS === 'web' && this.toneGenerator instanceof ToneGeneratorWeb) {
      this.toneGenerator.unlockAudioContext();
      if (!isFirefox()) {
        SpeechEngine.prewarm(this.getActiveVoice());
      }
    }
  }

  /**
   * Release all audio resources.
   * Call when navigating away from the workout screen.
   */
  async cleanup(): Promise<void> {
    this.speechEngine.stop();
    await this.toneGenerator.cleanup();
    this.initialized = false;
  }

  // -----------------------------------------------------------------------
  // Mute
  // -----------------------------------------------------------------------

  /**
   * Mute or unmute all audio cues (beeps and voice). Session-transient —
   * not persisted to settings. Muting also cuts any in-progress speech.
   */
  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.speechEngine.stop();
    }
    // Web: also silences tones that are sounding or already scheduled.
    if (this.toneGenerator instanceof ToneGeneratorWeb) {
      this.toneGenerator.setVolume(muted ? 0 : this.getBeepVolume());
    }
  }

  /**
   * Whether audio cues are currently muted.
   */
  isMuted(): boolean {
    return this.muted;
  }

  // -----------------------------------------------------------------------
  // Tone playback
  // -----------------------------------------------------------------------

  /**
   * Play the planned tones. Call on every tick with the current plan, and
   * once more after a pause, skip or stop so that tones which left the plan
   * are cancelled.
   *
   * @returns False when the web audio context is not running yet; nothing
   *          was scheduled, so call again soon. Always true on native.
   */
  syncCues(cues: PlannedCue[]): boolean {
    const now = Date.now();
    const volume = this.muted ? 0 : this.getBeepVolume();

    if (this.toneGenerator instanceof ToneGeneratorWeb) {
      return this.toneGenerator.syncSchedule(cues, now, volume);
    }

    for (const cue of cues) {
      if (cue.atMs > now + NATIVE_PRE_FIRE_MS || this.playedCueIds.has(cue.id)) continue;
      this.playedCueIds.add(cue.id);
      if (!this.muted) {
        this.toneGenerator.playTone(cue.tone, volume).catch(this.logError(cue.tone));
      }
    }

    // A Set keeps insertion order, so the first ids are the oldest.
    if (this.playedCueIds.size > MAX_PLAYED_IDS) {
      const ids = Array.from(this.playedCueIds);
      this.playedCueIds = new Set(ids.slice(ids.length - MAX_PLAYED_IDS / 2));
    }

    return true;
  }

  /**
   * Play the pause/resume click (1kHz, 50ms, -12dB).
   */
  playPauseClick(): void {
    if (this.muted) return;
    this.toneGenerator
      .playTone('pauseClick', this.getBeepVolume())
      .catch(this.logError('pauseClick'));
  }

  // -----------------------------------------------------------------------
  // Voice
  // -----------------------------------------------------------------------

  /**
   * Speak a countdown number via TTS if voice is enabled.
   *
   * @param secondsRemaining  3, 2, or 1.
   * @param voiceEnabled      Whether TTS voice countdown is active.
   */
  speakCountdown(secondsRemaining: 3 | 2 | 1, voiceEnabled: boolean): void {
    if (this.muted || isFirefox()) return;
    if (voiceEnabled) {
      this.speechEngine.speakCountdown(secondsRemaining);
    }
  }

  /**
   * Speak "Halfway" via TTS if voice is enabled.
   */
  speakHalfway(voiceEnabled: boolean): void {
    if (this.muted || isFirefox()) return;
    if (voiceEnabled) {
      this.speechEngine.speakHalfway();
    }
  }

  /**
   * Announce the next interval via TTS if voice is enabled.
   *
   * @param name          Name of the upcoming interval.
   * @param voiceEnabled  Whether TTS voice is active for this sequence.
   */
  speakNextInterval(name: string, voiceEnabled: boolean): void {
    if (this.muted || isFirefox()) return;
    if (voiceEnabled) {
      this.speechEngine.speakNextInterval(name);
    }
  }

  /**
   * Stop any in-progress TTS speech.
   */
  stopSpeech(): void {
    this.speechEngine.stop();
  }

  // -----------------------------------------------------------------------
  // Private
  // -----------------------------------------------------------------------

  /**
   * Create a catch handler that logs errors without crashing.
   * Audio failures should never crash the workout.
   */
  private logError(toneName: string) {
    return (error: unknown) => {
      console.warn(`[AudioEngine] Error playing "${toneName}":`, error);
    };
  }
}
