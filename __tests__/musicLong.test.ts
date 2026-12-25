/** @jest-environment node */

/** Whole classes: 45 minutes in every style, and plans nobody would teach. */

import { createRng } from '@/lib/music/dsp';
import { buildGrid } from '@/lib/music/grid';
import { STYLES, createTrack } from '@/lib/music/index';
import { SectionWriter, type Style } from '@/lib/music/style';
import type { ClassPlan, PlanSegment, SegmentKind, StyleId } from '@/lib/music/types';

// Low, for speed: timing and level don't depend on it.
const RATE = 16000;
const segment = (kind: SegmentKind, seconds: number): PlanSegment => ({ kind, seconds, label: '', intensity: kind === 'work' ? 0.9 : 0.2 });
const rounds = (count: number, work: number, rest: number): PlanSegment[] =>
  Array.from({ length: count }, () => [segment('work', work), segment('rest', rest)]).flat();
const plan = (segments: PlanSegment[]): ClassPlan => ({ title: '', segments });

const CLASS = plan([segment('warmup', 240), ...rounds(18, 40, 20), ...rounds(3, 180, 60), ...rounds(9, 40, 20), segment('cooldown', 120)]);

/** Renders [from, to): the peak of any part of it, and whether all of it is numbers. */
function listen(style: StyleId, source: ClassPlan, from: number, to: number, seed = 1) {
  const track = createTrack(source, { style, seed, sampleRate: RATE, from });
  const frames = Math.min(Math.round(to * RATE), track.totalFrames) - Math.round(from * RATE);
  const levels = new Float32Array(frames);
  let done = 0;
  while (done < frames) {
    const block = track.next(Math.min(8192, frames - done));
    if (!block) break;
    for (let i = 0; i < block.left.length; i++) levels[done + i] = Math.max(Math.abs(block.left[i]), Math.abs(block.right[i]));
    done += block.left.length;
  }
  const peak = (a = from, b = to): number =>
    levels.subarray(Math.round((a - from) * RATE), Math.round((b - from) * RATE)).reduce((max, x) => (x <= max ? max : x), 0);
  return { track, done, frames, peak, finite: levels.every(Number.isFinite) };
}

/** Notes and sounds of every work section of the class. Levels differ by chance alone, so they are left out. */
function writeWorks(style: Style): string[] {
  const rng = createRng(`${style.id}/1`);
  const grid = buildGrid(CLASS, typeof style.bpm === 'function' ? style.bpm(rng.fork('tempo')) : style.bpm);
  expect(grid.seconds).toBe(45 * 60);
  const song = style.song({ rng: rng.fork('song'), grid, workCount: grid.drops.length });
  return grid.sections.filter((section) => section.kind === 'work').map((section) => {
    const writer = new SectionWriter(section, grid, rng.fork(`section ${section.index}`));
    style.compose(writer, song);
    return writer.events.map((e) => `${Math.round((e.time - section.startSec) * 1000)} ${e.instrument.id} ${JSON.stringify(e.args)}`).join('\n');
  });
}

describe('a 45-minute class', () => {
  it.each(STYLES.map((style) => [style.id, style] as const))('%s never plays the same work section twice', (_, style) => {
    const works = writeWorks(style);
    expect(new Set(works).size).toBe(works.length);
  });

  it.each(STYLES.map((style) => style.id))('%s still drops on the second near the end', (style) => {
    const drop = 240 + 18 * 60 + 3 * 240 + 8 * 60;
    const { finite, peak } = listen(style, CLASS, drop - 0.1, drop + 0.2);
    expect(finite).toBe(true);
    expect(peak(drop, drop + 0.02)).toBeGreaterThan(0.3);
    expect(peak(drop - 0.05, drop - 0.002)).toBeLessThan(0.25 * peak(drop, drop + 0.1));
    expect(peak()).toBeLessThan(0.892);
  });
});

describe('odd plans', () => {
  it.each<[string, PlanSegment[], number]>([
    ['nothing but rest', [segment('rest', 2), segment('rest', 3)], 5],
    ['3-second intervals and empty segments', [segment('work', 0), segment('work', 3), segment('rest', 0), segment('rest', 3), segment('work', 3), segment('cooldown', 0)], 9],
    ['no segments', [], 0],
  ])('%s: full length, clean, never silent', (_, segments, seconds) => {
    const { track, done, finite, peak } = listen('house', plan(segments), 0, seconds);
    expect(done).toBe(seconds * RATE);
    expect(track.next(10)).toBeNull();
    expect(finite).toBe(true);
    for (const section of track.grid.sections) expect(peak(section.startSec, section.endSec)).toBeGreaterThan(0.01);
  });

  it('starts in the middle of an hour without a break', () => {
    const { finite, peak } = listen('techno', plan([segment('work', 3600)]), 1500, 1500.5);
    expect(finite).toBe(true);
    expect(peak()).toBeGreaterThan(0.3);
  });

  it('keeps the first hit when a work section starts between two frames', () => {
    const { peak } = listen('house', plan([segment('rest', 2.3333), segment('work', 1)]), 2, 3);
    expect(peak(2.3333, 2.3533)).toBeGreaterThan(0.3);
  });
});
