/**
 * ToneGeneratorWeb — Web Audio API tone synthesis for Schlag.
 *
 * Uses OscillatorNode and GainNode to generate tones in the browser.
 * AudioContext must be "unlocked" by a user gesture (wired to the
 * "Start Workout" button) before any audio can play.
 *
 * Every tone goes through one output bus (gain, then soft clip), so tones
 * that overlap cannot clip. Planned tones are scheduled on the audio clock
 * ahead of time: they stay exact when the page is busy, and they still
 * play when the tab is in the background and gets no animation frames.
 *
 * Same public interface as the native ToneGenerator so they can be
 * swapped via Platform.OS detection.
 */

import type { ToneName } from '@/types';
import { isVoiceCue, type PlannedCue } from '@/lib/timer/cuePlan';
import { VOICE_CLIPS } from './voiceClips';

// ---------------------------------------------------------------------------
// Tone specifications
// ---------------------------------------------------------------------------

interface ToneSegment {
  frequency: number;
  durationMs: number;
  volume: number; // linear amplitude 0..1
}

/** Volume at -12dB relative to full scale. */
const VOLUME_MINUS_12DB = Math.pow(10, -12 / 20); // ~0.25

/**
 * Tone definitions matching the PRD spec.
 * Single-segment tones are arrays of one entry; compound tones have multiple.
 */
const TONE_SPECS: Record<ToneName, { segments: ToneSegment[]; gapMs: number }> = {
  intervalStart: {
    segments: [{ frequency: 440, durationMs: 80, volume: 1.0 }],
    gapMs: 0,
  },
  countdown3: {
    segments: [{ frequency: 523, durationMs: 80, volume: 1.0 }],
    gapMs: 0,
  },
  countdown2: {
    segments: [{ frequency: 466, durationMs: 80, volume: 1.0 }],
    gapMs: 0,
  },
  countdown1: {
    segments: [{ frequency: 440, durationMs: 80, volume: 1.0 }],
    gapMs: 0,
  },
  intervalEnd: {
    segments: [
      { frequency: 440, durationMs: 80, volume: 1.0 },
      { frequency: 440, durationMs: 80, volume: 1.0 },
    ],
    gapMs: 50,
  },
  workoutComplete: {
    segments: [
      { frequency: 440, durationMs: 120, volume: 1.0 },
      { frequency: 554, durationMs: 120, volume: 1.0 },
      { frequency: 659, durationMs: 120, volume: 1.0 },
    ],
    gapMs: 30,
  },
  pauseClick: {
    segments: [{ frequency: 1000, durationMs: 50, volume: VOLUME_MINUS_12DB }],
    gapMs: 0,
  },
  halfway: {
    segments: [{ frequency: 330, durationMs: 60, volume: 1.0 }],
    gapMs: 0,
  },
};

// ---------------------------------------------------------------------------
// Output bus
// ---------------------------------------------------------------------------

/**
 * Gain of the output bus at full beep volume. A single full-scale tone
 * enters the soft clip at this level, where the curve stops being straight,
 * so single tones pass through it undistorted.
 */
const OUTPUT_GAIN = 0.5;

/** Output peak of a single tone at full volume (about -3 dBFS). */
const SINGLE_TONE_PEAK = 0.717;

/**
 * Transfer curve of the soft clip: straight up to a single tone, then it
 * bends and stays under full scale. Only tones that overlap reach the bend.
 *
 * Do not use a DynamicsCompressorNode here. It delays the signal by 6 ms,
 * and Firefox drops what is left in that delay when its input goes silent:
 * every beep was cut off with a click and the rest played before the next.
 * A curve has no memory, so there is nothing to cut off.
 */
function softClipCurve(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(4097); // odd, so that silence maps to 0
  const slope = SINGLE_TONE_PEAK / OUTPUT_GAIN;
  const headroom = 0.98 - SINGLE_TONE_PEAK;
  for (let i = 0; i < curve.length; i++) {
    const x = (2 * i) / (curve.length - 1) - 1;
    const over = Math.abs(x) - OUTPUT_GAIN;
    curve[i] =
      over <= 0
        ? x * slope
        : Math.sign(x) *
          (SINGLE_TONE_PEAK + headroom * (1 - Math.exp((-over * slope) / headroom)));
  }
  return curve;
}

/**
 * A scheduled tone is moved when its audio-clock time is off by this (s).
 * Larger than the step of `currentTime`, so only real drift moves a tone.
 */
const RESCHEDULE_DRIFT_S = 0.05;

/** A tone this close to its start (ms) is never moved for drift. */
const RESCHEDULE_MIN_LEAD_MS = 500;

/** Readings of the audio clock against the wall clock that are kept. */
const CLOCK_WINDOW = 30;

/** A reading this far (s) behind the best one means a clock jumped. */
const CLOCK_JUMP_S = 0.2;

/** Finished entries are forgotten once this many are held. */
const MAX_SCHEDULE_ENTRIES = 500;

interface ScheduledTone {
  /** Epoch ms the plan gave for this tone. */
  atMs: number;

  /** AudioContext time the tone was scheduled at. */
  when: number;

  sources: AudioScheduledSourceNode[];
}

// ---------------------------------------------------------------------------
// ToneGeneratorWeb
// ---------------------------------------------------------------------------

export class ToneGeneratorWeb {
  private audioContext: AudioContext | null = null;
  private output: GainNode | null = null;
  private volume = 1;
  /** Decoded voice clips, by key. */
  private clips: Map<string, AudioBuffer> = new Map();

  private scheduled: Map<string, ScheduledTone> = new Map();

  /** Recent values of `currentTime` minus the wall clock (s). */
  private clockOffsets: number[] = [];
  private initialized = false;

  /**
   * Create the AudioContext and the output bus.
   *
   * Note: On most browsers the context starts in a "suspended" state and
   * must be resumed via a user gesture (see `unlockAudioContext`).
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;

    try {
      // Use the standard AudioContext or the webkit-prefixed version.
      const AudioCtx =
        typeof AudioContext !== 'undefined'
          ? AudioContext
          : (typeof (window as any).webkitAudioContext !== 'undefined'
              ? (window as any).webkitAudioContext
              : null);

      if (!AudioCtx) {
        console.warn('[ToneGeneratorWeb] Web Audio API is not available in this browser.');
        return;
      }

      const ctx: AudioContext = new AudioCtx();

      const output = ctx.createGain();
      output.gain.value = OUTPUT_GAIN * this.volume;

      const softClip = ctx.createWaveShaper();
      softClip.curve = softClipCurve();

      output.connect(softClip);
      softClip.connect(ctx.destination);

      this.audioContext = ctx;
      this.output = output;
      this.initialized = true;
      // Not awaited: the start tap must go on to unlock the context at once.
      void this.decodeClips(ctx);
    } catch (error) {
      console.warn('[ToneGeneratorWeb] Failed to create AudioContext:', error);
    }
  }

  /**
   * Resume the AudioContext after a user gesture.
   * Must be called from a click/tap handler (e.g. "Start Workout" button).
   */
  unlockAudioContext(): void {
    if (!this.audioContext) return;

    if (this.audioContext.state === 'suspended') {
      this.audioContext.resume().catch((err) => {
        console.warn('[ToneGeneratorWeb] Failed to resume AudioContext:', err);
      });
    }
  }

  /**
   * Whether the AudioContext is active and ready to produce sound.
   */
  isUnlocked(): boolean {
    return this.audioContext !== null && this.audioContext.state === 'running';
  }

  /**
   * Set the volume of everything on the bus (0..1), including tones that
   * are already scheduled or sounding.
   */
  setVolume(volume: number): void {
    this.volume = volume;
    if (this.audioContext && this.output) {
      // A short ramp, so a change in the middle of a tone does not click.
      this.output.gain.setTargetAtTime(
        OUTPUT_GAIN * volume,
        this.audioContext.currentTime,
        0.005,
      );
    }
  }

  /**
   * Play a named tone now.
   *
   * @param name   The tone to play.
   * @param volume Optional bus volume (0..1), see `setVolume`.
   */
  async playTone(name: ToneName, volume?: number): Promise<void> {
    if (!this.audioContext || this.audioContext.state !== 'running') {
      // Silently skip if not unlocked — the UI should call unlockAudioContext first.
      return;
    }

    if (!TONE_SPECS[name]) {
      console.warn(`[ToneGeneratorWeb] Unknown tone "${name}".`);
      return;
    }

    if (volume !== undefined) this.setVolume(volume);
    this.scheduleTone(name, this.audioContext.currentTime);
  }

  /**
   * Make the scheduled tones match the plan.
   *
   * New cues are scheduled on the audio clock at their planned time. A cue
   * whose time changed (pause, resume) is moved. A cue that left the plan
   * before it started (pause, skip, stop) is cancelled. A cue that has
   * started is never touched again, so no cue can play twice.
   *
   * @param cues   The plan, see `computeUpcomingCues`.
   * @param nowMs  The time the plan was made for, epoch ms.
   * @param volume Bus volume (0..1), see `setVolume`.
   * @returns False when the context is not running yet. Nothing was
   *          scheduled; call again soon.
   */
  syncSchedule(cues: PlannedCue[], nowMs: number, volume: number): boolean {
    const ctx = this.audioContext;
    if (!ctx || ctx.state !== 'running') return false;

    this.setVolume(volume);

    const contextNow = this.contextTimeAt(ctx, nowMs);
    const planned = new Set<string>();

    for (const cue of cues) {
      planned.add(cue.id);

      const when = contextNow + Math.max(0, cue.atMs - nowMs) / 1000;

      const existing = this.scheduled.get(cue.id);
      if (existing) {
        if (existing.atMs <= nowMs) continue; // started
        if (
          existing.atMs === cue.atMs &&
          (cue.atMs - nowMs < RESCHEDULE_MIN_LEAD_MS ||
            Math.abs(existing.when - when) <= RESCHEDULE_DRIFT_S)
        ) {
          continue; // already in the right place
        }
        this.cancel(existing);
      }

      // A cue slightly in the past plays at once: a start time before
      // `currentTime` means "now" to the source.
      const sources = isVoiceCue(cue.tone)
        ? this.scheduleClip(cue.tone.slice('say:'.length), when)
        : this.scheduleTone(cue.tone, when);
      if (!sources) continue; // clip not decoded yet, the next sync tries again

      this.scheduled.set(cue.id, {
        atMs: cue.atMs,
        when,
        sources,
      });
    }

    const forget = this.scheduled.size > MAX_SCHEDULE_ENTRIES;
    for (const [id, entry] of this.scheduled) {
      if (planned.has(id)) continue;
      if (entry.atMs > nowMs) {
        this.cancel(entry);
        this.scheduled.delete(id);
      } else if (forget) {
        this.scheduled.delete(id);
      }
    }

    return true;
  }

  /**
   * Close the AudioContext and release resources.
   */
  async cleanup(): Promise<void> {
    this.scheduled.clear();
    this.clockOffsets = [];
    this.output = null;
    if (this.audioContext) {
      try {
        await this.audioContext.close();
      } catch (error) {
        console.warn('[ToneGeneratorWeb] Error closing AudioContext:', error);
      }
      this.audioContext = null;
    }
    this.initialized = false;
  }

  // -----------------------------------------------------------------------
  // Private
  // -----------------------------------------------------------------------

  /**
   * Schedule the oscillators of one tone, with its first segment starting
   * at `when` (AudioContext time). Each segment gets its own oscillator
   * and gain envelope; the nodes are garbage collected after they stop.
   */
  private scheduleTone(name: ToneName, when: number): OscillatorNode[] {
    const ctx = this.audioContext;
    const output = this.output;
    const spec = TONE_SPECS[name];
    if (!ctx || !output || !spec) return [];

    const oscillators: OscillatorNode[] = [];
    let timeOffset = 0;

    for (let i = 0; i < spec.segments.length; i++) {
      const seg = spec.segments[i];
      const startTime = when + timeOffset / 1000;
      const durationSec = seg.durationMs / 1000;
      const fadeTime = 0.005; // 5ms fade to avoid clicks

      // Create oscillator.
      const oscillator = ctx.createOscillator();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(seg.frequency, startTime);

      // Create gain node with fade envelope.
      const gainNode = ctx.createGain();

      // Start silent, fade in.
      gainNode.gain.setValueAtTime(0, startTime);
      gainNode.gain.linearRampToValueAtTime(seg.volume, startTime + fadeTime);

      // Sustain at full volume.
      gainNode.gain.setValueAtTime(seg.volume, startTime + durationSec - fadeTime);

      // Fade out to avoid click.
      gainNode.gain.linearRampToValueAtTime(0, startTime + durationSec);

      // Connect: oscillator -> gain -> output bus.
      oscillator.connect(gainNode);
      gainNode.connect(output);

      // Schedule start and stop.
      oscillator.start(startTime);
      oscillator.stop(startTime + durationSec + 0.01); // small buffer to complete fade

      oscillators.push(oscillator);

      // Advance time offset for the next segment.
      timeOffset += seg.durationMs;

      // Add gap between segments.
      if (i < spec.segments.length - 1) {
        timeOffset += spec.gapMs;
      }
    }

    return oscillators;
  }

  private async decodeClips(ctx: AudioContext): Promise<void> {
    await Promise.all(
      Object.entries(VOICE_CLIPS).map(async ([key, base64]) => {
        try {
          const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
          this.clips.set(key, await ctx.decodeAudioData(bytes.buffer));
        } catch (error) {
          console.warn(`[ToneGeneratorWeb] Voice clip "${key}" did not decode:`, error);
        }
      }),
    );
  }

  /**
   * Schedule a voice clip. Null when it is not decoded yet. A name that was
   * not recorded gets the plain "Next up".
   */
  private scheduleClip(text: string, when: number): AudioScheduledSourceNode[] | null {
    const recorded = text.trim().toLowerCase();
    const key = recorded in VOICE_CLIPS ? recorded : 'next';
    const buffer = this.clips.get(key);
    if (!buffer || !this.audioContext || !this.output) return null;

    const source = this.audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(this.output);
    source.start(when);
    return [source];
  }

  /**
   * The AudioContext time of the instant `nowMs`.
   *
   * `currentTime` moves in steps of one output buffer (tens of ms on some
   * devices), so one reading can be that much behind. A reading is never
   * ahead, so the largest recent difference between the audio clock and
   * the wall clock is the best one. Using it for every cue keeps the cues
   * exact relative to each other, and it follows slow drift between the
   * two clocks.
   */
  private contextTimeAt(ctx: AudioContext, nowMs: number): number {
    const offset = ctx.currentTime - nowMs / 1000;
    const best = Math.max(...this.clockOffsets, offset);

    if (best - offset > CLOCK_JUMP_S) {
      // The audio clock stood still (the browser suspended the context) or
      // the wall clock jumped. Older readings no longer apply.
      this.clockOffsets = [offset];
      return ctx.currentTime;
    }

    this.clockOffsets.push(offset);
    if (this.clockOffsets.length > CLOCK_WINDOW) this.clockOffsets.shift();
    return nowMs / 1000 + best;
  }

  /** Stop a tone that has not started yet. */
  private cancel(entry: ScheduledTone): void {
    for (const source of entry.sources) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Already stopped.
      }
    }
  }
}
