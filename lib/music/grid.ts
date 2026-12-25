/**
 * Turns a class plan into a musical grid.
 *
 * Section starts are fixed by the plan, so the tempo has to give: every
 * section gets a whole number of beats and the exact tempo that makes those
 * beats fill it. A short work interval rarely fits whole bars at the ideal
 * tempo, so a small dynamic programme weighs four compromises against each
 * other over the whole class: a short last bar, an odd number of bars, a
 * tempo jump between neighbours, and a tempo away from the ideal.
 */

import type { ClassPlan, Grid, GridSection, PlanSegment } from './types';

export interface TempoRange {
  min: number;
  ideal: number;
  max: number;
}

/** Above this many beat counts for one section, only rounder ones are kept. */
const MAX_CANDIDATES = 40;

/** Full intensity plays this much faster than none, before the fit. */
const INTENSITY_LIFT = 0.02;

/** Larger than any mix of musical compromises, so range always wins. */
const OUT_OF_RANGE = 1e4;

interface Candidate {
  beats: number;
  bpm: number;
  cost: number;
}

/** What a section costs on its own, before its neighbours are considered. */
function ownCost(segment: PlanSegment, beats: number, range: TempoRange): number {
  const bpm = (beats * 60) / segment.seconds;
  const isWork = segment.kind === 'work';
  let cost = 0;

  const pickup = beats % 4;
  // Half a bar turns around naturally; one or three beats sound cut or rushed.
  // Rests are thin and can hide it, a groove at full weight can't.
  if (pickup !== 0) cost += (isWork ? 10 : 3) * (pickup === 2 ? 0.7 : 1);
  else if (beats % 16 !== 0) cost += isWork ? 1.5 : 0.4;
  else if (beats % 32 !== 0) cost += isWork ? 0.5 : 0;

  const intensity = Number.isFinite(segment.intensity)
    ? Math.min(1, Math.max(0, segment.intensity))
    : 0.5;
  const target = range.ideal * (1 + INTENSITY_LIFT * (intensity - 0.5));
  const room = Math.max(1, bpm < target ? target - range.min : range.max - target);
  cost += 3 * ((bpm - target) / room) ** 2;

  // The tolerance keeps 120.00000000000001 inside a range that ends at 120.
  const over = Math.max(range.min - bpm, bpm - range.max, 0);
  if (over > 1e-6) cost += OUT_OF_RANGE * (1 + over / range.ideal);
  return cost;
}

/** Cost of changing tempo: free when equal, steep once people notice (4%). */
function jumpCost(from: number, to: number): number {
  const percent = 100 * Math.abs(Math.log(to / from));
  return percent <= 2 ? percent * 0.75 : 1.5 + (percent - 2) * 3;
}

function candidatesFor(segment: PlanSegment, range: TempoRange): Candidate[] {
  const perBpm = segment.seconds / 60;
  const low = Math.max(1, Math.ceil(range.min * perBpm - 1e-6));
  const high = Math.floor(range.max * perBpm + 1e-6);
  const counts: number[] = [];

  if (high >= low) {
    let step = 1;
    // A long section has hundreds of fits; the rounder ones are all we need.
    while ((high - low) / step > MAX_CANDIDATES) step *= step === 1 ? 4 : 2;
    for (let beats = Math.ceil(low / step) * step; beats <= high; beats += step) {
      counts.push(beats);
    }
  } else {
    // Too short for a whole number of beats in range: the nearest either side.
    counts.push(Math.max(1, high));
    if (low !== counts[0]) counts.push(low);
  }

  return counts.map((beats) => ({
    beats,
    bpm: beats / perBpm,
    cost: ownCost(segment, beats, range),
  }));
}

/** Cheapest chain of candidates, one per segment. */
function chooseBeats(segments: PlanSegment[], range: TempoRange): Candidate[] {
  const layers = segments.map((segment) => candidatesFor(segment, range));
  const back: number[][] = [];
  let totals = layers.length > 0 ? layers[0].map((candidate) => candidate.cost) : [];

  for (let i = 1; i < layers.length; i++) {
    const links: number[] = [];
    const next: number[] = [];
    for (const candidate of layers[i]) {
      let best = Infinity;
      let link = 0;
      for (let k = 0; k < totals.length; k++) {
        const cost = totals[k] + jumpCost(layers[i - 1][k].bpm, candidate.bpm);
        if (cost < best) {
          best = cost;
          link = k;
        }
      }
      links.push(link);
      next.push(best + candidate.cost);
    }
    back.push(links);
    totals = next;
  }

  const chosen: Candidate[] = [];
  let at = totals.indexOf(Math.min(...totals));
  for (let i = layers.length - 1; i >= 0; i--) {
    chosen.push(layers[i][at]);
    if (i > 0) at = back[i - 1][at];
  }
  return chosen.reverse();
}

function normalizeRange(bpm: TempoRange): TempoRange {
  const min = Math.max(1, Math.min(bpm.min, bpm.max));
  const max = Math.max(min, bpm.min, bpm.max);
  return { min, max, ideal: Math.min(max, Math.max(min, bpm.ideal)) };
}

/**
 * Lay the plan on beats. Every section starts on beat one at its planned
 * second. Sections match `plan.segments` one to one, because the player finds
 * its place by index: a segment without a length becomes an empty section.
 */
export function buildGrid(plan: ClassPlan, bpm: TempoRange): Grid {
  const range = normalizeRange(bpm);
  const hasLength = (segment: PlanSegment): boolean =>
    Number.isFinite(segment.seconds) && segment.seconds > 0;
  const chosen = chooseBeats(plan.segments.filter(hasLength), range);

  const workCount = plan.segments.filter((segment) => segment.kind === 'work').length;
  const sections: GridSection[] = [];
  let startSec = 0;
  let workNumber = 0;
  let tempo = chosen.length > 0 ? chosen[0].bpm : range.ideal;
  let used = 0;

  plan.segments.forEach((segment, index) => {
    const isWork = segment.kind === 'work';
    if (isWork) workNumber++;
    const seconds = hasLength(segment) ? segment.seconds : 0;
    let beats = 0;
    if (seconds > 0) ({ beats, bpm: tempo } = chosen[used++]);
    const endSec = startSec + seconds;
    sections.push({
      ...segment,
      seconds,
      index,
      startSec,
      endSec,
      bpm: tempo,
      beats,
      pickupBeats: beats % 4,
      workNumber: isWork ? workNumber : 0,
      isLastWork: isWork && workNumber === workCount,
    });
    startSec = endSec;
  });

  return {
    sections,
    seconds: startSec,
    drops: sections.filter((s) => s.kind === 'work' && s.beats > 0).map((s) => s.startSec),
  };
}
