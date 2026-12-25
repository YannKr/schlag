/**
 * Where the music must be for the state the timer is in.
 *
 * The timer is the clock. The music never counts time itself: it is told at
 * which instant its second zero was, and that instant only moves when the
 * timer is paused, resumed or skipped.
 */

import type { Sequence, TimerState } from '@/types';
import { flattenSequenceToTimeline } from '@/lib/timer/timerCalculations';

/** An open-ended workout gets music for about this long, then it repeats. */
const OPEN_ENDED_SECONDS = 45 * 60;

const MAX_ROUNDS = 99;

export interface MusicTarget {
  /** Epoch ms at which second 0 of the track is, or was. */
  originMs: number;

  /** Second of the track after which nothing may sound, if there is one. */
  untilSec: number | null;
}

/**
 * The sequence the music is written for. A track has an end, so an
 * open-ended workout is written out as enough rounds to fill 45 minutes.
 */
export function sequenceForMusic(sequence: Sequence): Sequence {
  if (sequence.repeat_count !== 0) return sequence;
  const round =
    sequence.intervals.reduce((sum, interval) => sum + interval.duration_seconds, 0) +
    sequence.rest_between_sets_seconds;
  const rounds = Math.ceil(OPEN_ENDED_SECONDS / Math.max(1, round));
  return { ...sequence, repeat_count: Math.min(MAX_ROUNDS, Math.max(2, rounds)) };
}

/** Start second of every timeline entry of the music, plus the total. */
export function musicSectionStarts(sequence: Sequence): number[] {
  const starts = [0];
  for (const entry of flattenSequenceToTimeline(sequenceForMusic(sequence))) {
    starts.push(starts[starts.length - 1] + entry.interval.duration_seconds);
  }
  return starts;
}

/**
 * The place in the track that belongs to a running timer. Null when there
 * must be no music: paused, stopped or finished.
 *
 * @param starts See `musicSectionStarts`; passed in because this runs on
 *               every frame.
 */
export function musicTarget(
  sequence: Sequence,
  state: TimerState | null,
  starts: number[],
): MusicTarget | null {
  if (!state || state.status !== 'running') return null;

  const intervals = sequence.intervals.length;
  const rounds = sequenceForMusic(sequence).repeat_count;
  const perRound = intervals + (sequence.rest_between_sets_seconds > 0 && rounds > 1 ? 1 : 0);

  let round = state.currentRound - 1;
  if (sequence.repeat_count === 0) {
    // After the written rounds the track starts over. The last written round
    // has no rest after it, so it is never used for an open-ended workout.
    round %= rounds - 1;
  }

  const index = round * perRound + (state.isRestBetweenSets ? intervals : state.currentIntervalIndex);
  if (index < 0 || index + 1 >= starts.length) return null;

  const originMs = state.absoluteStartTime + state.pausedElapsed - starts[index] * 1000;

  let untilSec: number | null = null;
  if (!sequence.auto_advance) {
    // The timer waits at the end of the interval, so the next drop must not
    // sound until the user taps.
    untilSec = starts[index + 1];
  } else if (sequence.repeat_count === 0 && (state.finishAfterRound || round === rounds - 2)) {
    // The end of this round: the workout ends, or the track starts over.
    const last = round * perRound + (state.finishAfterRound ? intervals : perRound);
    untilSec = starts[Math.max(last, index + 1)];
  }

  return { originMs, untilSec };
}
