/**
 * ToneGeneratorWeb — Web Audio API tone synthesis for Schlag.
 *
 * Uses OscillatorNode and GainNode to generate tones in the browser.
 * AudioContext must be "unlocked" by a user gesture (wired to the
 * "Start Workout" button) before any audio can play.
 *
 * Every tone goes through one output bus (gain, then limiter), so tones
 * that overlap cannot clip. Planned tones are scheduled on the audio clock
 * ahead of time: they stay exact when the page is busy, and they still
 * play when the tab is in the background and gets no animation frames.
 *
 * Same public interface as the native ToneGenerator so they can be
 * swapped via Platform.OS detection.
 */

import type { ToneName } from '@/types';
import type { PlannedCue } from '@/lib/timer/cuePlan';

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
 * peaks at -6 dBFS, just under the limiter threshold, so single tones pass
 * through the limiter untouched.
 */
const OUTPUT_GAIN = 0.5;

/** Limiter threshold (dBFS). Only tones that overlap reach it. */
const LIMITER_THRESHOLD_DB = -5.5;

/** The last stage leaves anything up to this level alone (full scale is 1). */
const CEILING_KNEE = 0.9;

/**
 * The last stage before the speakers, shared by beeps and music. A beep on a
 * drop can add up past full scale when the music has had no time to give way;
 * this rounds the top off instead of letting the browser clip it. It has no
 * delay and changes nothing below the knee.
 */
function createCeiling(ctx: AudioContext): { input: AudioNode; output: AudioNode } {
  // The curve covers -1..1, so halve the signal to have it cover -2..2.
  const input = ctx.createGain();
  input.gain.value = 0.5;
  const shaper = ctx.createWaveShaper();
  const room = 0.99 - CEILING_KNEE;
  shaper.curve = Float32Array.from({ length: 4097 }, (_, i) => {
    const x = (i / 4096) * 4 - 2;
    const level = Math.abs(x);
    if (level <= CEILING_KNEE) return x;
    return Math.sign(x) * (CEILING_KNEE + room * Math.tanh((level - CEILING_KNEE) / room));
  });
  input.connect(shaper);
  return { input, output: shaper };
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

  oscillators: OscillatorNode[];
}

// ---------------------------------------------------------------------------
// ToneGeneratorWeb
// ---------------------------------------------------------------------------

export class ToneGeneratorWeb {
  private audioContext: AudioContext | null = null;
  private output: GainNode | null = null;
  private finalStage: AudioNode | null = null;
  private volume = 1;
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

      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = LIMITER_THRESHOLD_DB;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.001;
      limiter.release.value = 0.05;

      output.connect(limiter);
      const ceiling = createCeiling(ctx);
      limiter.connect(ceiling.input);
      ceiling.output.connect(ctx.destination);

      this.audioContext = ctx;
      this.output = output;
      this.finalStage = ceiling.input;
      this.initialized = true;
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

  /** The context, so that the music can share its clock and its output. */
  getContext(): AudioContext | null {
    return this.audioContext;
  }

  /** Where the music joins the beeps, ahead of the shared last stage. */
  getMusicInput(): AudioNode | null {
    return this.finalStage;
  }

  /** The audio time of an epoch time, or null while there is no audio. */
  audioTimeOf(epochMs: number): number | null {
    const ctx = this.audioContext;
    if (!ctx || ctx.state !== 'running') return null;
    const now = Date.now();
    return this.contextTimeAt(ctx, now) + (epochMs - now) / 1000;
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
      // `currentTime` means "now" to the oscillator.

      this.scheduled.set(cue.id, {
        atMs: cue.atMs,
        when,
        oscillators: this.scheduleTone(cue.tone, when),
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
    this.finalStage = null;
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
    for (const oscillator of entry.oscillators) {
      try {
        oscillator.stop();
        oscillator.disconnect();
      } catch {
        // Already stopped.
      }
    }
  }
}
