/**
 * Cue plan — the one place that decides which tone plays at which moment.
 *
 * Pure function of the sequence and the engine state. It walks forward from
 * the current interval and gives every tone an absolute time, so the web
 * build can schedule tones on the audio clock ahead of time and the native
 * build can fire them from its tick loop. Both read the same plan.
 *
 * On web the plan also holds the voice: recorded clips that start just after
 * the beep of their moment. Native speaks from its tick loop instead.
 *
 * RULE: one tone per moment. Two tones of the same pitch at full scale sum
 * past full scale and clip.
 *   - A work interval that ends with more to come plays the end double-beep.
 *     The interval that follows gets no start beep; the double-beep already
 *     marks the boundary.
 *   - A rest plays no end beep. The work interval after it plays its start
 *     beep.
 *   - The last interval ends with the completion flourish, which cannot be
 *     turned off.
 *   - A countdown beep that would land on or before the start of its own
 *     interval is left out.
 */

import type { Sequence, TimerState, ToneName } from '@/types';
import { nextPosition, type TimelinePosition } from './timerCalculations';

/** A tone with the absolute time at which it must sound. */
export interface PlannedCue {
  /** Stable for one occurrence of one cue; never reused in a workout run. */
  id: string;

  /** Epoch ms at which the tone starts. */
  atMs: number;

  tone: ToneName | VoiceCue;
}

/** A recorded voice cue: "say:" and what to say ("3", "halfway", "next <name>"). */
export type VoiceCue = `say:${string}`;

export function isVoiceCue(tone: ToneName | VoiceCue): tone is VoiceCue {
  return tone.startsWith('say:');
}

export interface CuePlanOptions {
  /** Current time, epoch ms. */
  now: number;

  /** Plan this far ahead of `now` (ms). */
  horizonMs: number;

  /** Interval beeps are on (global setting AND sequence setting). */
  beeps: boolean;

  /** The halfway beep is on for this sequence. */
  halfway: boolean;

  /** Plan the voice cues too (web only, global AND sequence setting). */
  voice?: boolean;

  /** Also name an interval that no boundary announced (first, skipped to). */
  announceNames?: boolean;

  /** The current interval was reached by auto-advance, which names it. */
  announceCurrent?: boolean;

  /**
   * The current interval plays a start beep: it is the first interval, the
   * user skipped to it, or it follows a rest. False when it was reached by
   * auto-advance from a work interval, whose end double-beep stands in.
   */
  startCueForCurrent: boolean;

  /** Prefix for cue ids; unique for each workout run. */
  idPrefix: string;

  /**
   * The end double-beep of the interval the engine has just left, if it
   * played one. The plan starts at the current interval, so without this
   * the beep would vanish from the plan at the moment it is due.
   */
  justEnded?: PlannedCue | null;
}

/**
 * A cue this far in the past (ms) is dropped. Covers one slow tick; after a
 * longer gap (app in the background, tab asleep) the moment has gone and a
 * burst of late beeps would be noise.
 */
export const CUE_STALE_MS = 500;

/** The id of one cue of the interval at `pos`. */
export function cueId(idPrefix: string, pos: TimelinePosition, kind: string): string {
  return `${idPrefix}r${pos.round}-i${pos.intervalIndex}-${pos.isRestBetweenSets ? 'rest' : 'work'}-${kind}`;
}

const COUNTDOWN_TONES: ReadonlyArray<readonly [number, ToneName]> = [
  [3, 'countdown3'],
  [2, 'countdown2'],
  [1, 'countdown1'],
];

/** A voice cue starts this long after its moment (ms), when the beep is over. */
export const VOICE_AFTER_BEEP_MS = 100;
export const VOICE_AFTER_DOUBLE_BEEP_MS = 230;

/** Intervals shorter than this are not named: the countdown would talk over it. */
const NAME_MIN_SECONDS = 5;

/** Intervals shorter than this get no halfway beep (seconds). */
const HALFWAY_MIN_SECONDS = 10;

/**
 * Compute the tones from `now - CUE_STALE_MS` to `now + horizonMs`.
 *
 * Returns [] while paused or idle. When the workout has run to its end it
 * returns the completion flourish alone, however long ago that was, so a
 * workout that finished while the app was away still gets its flourish.
 */
export function computeUpcomingCues(
  sequence: Sequence,
  state: TimerState,
  options: CuePlanOptions,
): PlannedCue[] {
  if (sequence.intervals.length === 0) return [];
  if (state.status !== 'running' && state.status !== 'completed') return [];

  const { now, horizonMs, beeps, halfway, idPrefix } = options;

  const durationMsAt = (pos: TimelinePosition): number =>
    (pos.isRestBetweenSets
      ? sequence.rest_between_sets_seconds
      : sequence.intervals[pos.intervalIndex].duration_seconds) * 1000;

  const idAt = (pos: TimelinePosition, kind: string): string => cueId(idPrefix, pos, kind);

  let pos: TimelinePosition = {
    intervalIndex: state.currentIntervalIndex,
    round: state.currentRound,
    isRestBetweenSets: state.isRestBetweenSets,
  };

  // Start of the current interval, shifted by the time spent paused.
  let startMs = state.absoluteStartTime + state.pausedElapsed;

  if (state.status === 'completed') {
    const endMs = startMs + durationMsAt(pos);
    // Still ahead: the user skipped out of the last interval. It did not
    // run to its end, so it gets no flourish.
    if (endMs > now) return [];
    return [{ id: idAt(pos, 'end'), atMs: endMs, tone: 'workoutComplete' }];
  }

  const cues: PlannedCue[] = [];
  const add = (kind: string, atMs: number, tone: ToneName | VoiceCue): void => {
    if (atMs < now - CUE_STALE_MS || atMs > now + horizonMs) return;
    cues.push({ id: idAt(pos, kind), atMs, tone });
  };

  const { voice = false } = options;
  // The same id from the boundary before and from the start of the interval,
  // so an interval is named once.
  const addName = (at: TimelinePosition, atMs: number): void => {
    if (!voice || durationMsAt(at) < NAME_MIN_SECONDS * 1000) return;
    const name = at.isRestBetweenSets ? 'Rest' : sequence.intervals[at.intervalIndex].name;
    const sayMs = atMs + VOICE_AFTER_DOUBLE_BEEP_MS;
    if (sayMs < now - CUE_STALE_MS || sayMs > now + horizonMs) return;
    cues.push({ id: idAt(at, 'name'), atMs: sayMs, tone: `say:next ${name}` });
  };
  if (options.announceCurrent || options.announceNames) addName(pos, startMs);

  const { justEnded } = options;
  if (beeps && justEnded && justEnded.atMs >= now - CUE_STALE_MS) {
    cues.push(justEnded);
  }

  let startCue = options.startCueForCurrent;

  // Safety bound mirrors TimerEngine's advance loop.
  for (let i = 0; i < 10000; i++) {
    const durationMs = durationMsAt(pos);
    const endMs = startMs + durationMs;
    const next = nextPosition(sequence, pos, state.finishAfterRound);

    if (beeps) {
      if (startCue && !pos.isRestBetweenSets) {
        add('start', startMs, 'intervalStart');
      }

      // Countdown beeps sound in work and rest. In a rest they warn that
      // the next work interval is about to start.
      for (const [seconds, tone] of COUNTDOWN_TONES) {
        if (seconds * 1000 < durationMs) {
          add(`cd${seconds}`, endMs - seconds * 1000, tone);
        }
      }

      if (
        halfway &&
        !pos.isRestBetweenSets &&
        durationMs >= HALFWAY_MIN_SECONDS * 1000
      ) {
        add('halfway', startMs + durationMs / 2, 'halfway');
      }
    }

    if (voice) {
      for (const [seconds] of COUNTDOWN_TONES) {
        if (seconds * 1000 < durationMs) {
          add(`say${seconds}`, endMs - seconds * 1000 + VOICE_AFTER_BEEP_MS, `say:${seconds}`);
        }
      }
      if (halfway && !pos.isRestBetweenSets && durationMs >= HALFWAY_MIN_SECONDS * 1000) {
        add('say-halfway', startMs + durationMs / 2 + VOICE_AFTER_BEEP_MS, 'say:halfway');
      }
    }

    if (next === null) {
      add('end', endMs, 'workoutComplete');
      break;
    }
    if (beeps && !pos.isRestBetweenSets) {
      add('end', endMs, 'intervalEnd');
    }
    addName(next, endMs);

    // Auto-advance OFF: the timer stops at the boundary until the user
    // taps, so later cues have no time yet.
    if (!sequence.auto_advance) break;
    if (endMs > now + horizonMs) break;

    startCue = pos.isRestBetweenSets;
    pos = next;
    startMs = endMs;
  }

  return cues;
}
