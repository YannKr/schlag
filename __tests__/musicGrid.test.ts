import { buildGrid } from '../lib/music/grid';
import type { ClassPlan, PlanSegment } from '../lib/music/types';

const HOUSE = { min: 120, ideal: 126, max: 132 };
const DNB = { min: 168, ideal: 174, max: 180 };

function seg(kind: PlanSegment['kind'], seconds: number, intensity = 0.8): PlanSegment {
  return { kind, seconds, label: kind, intensity };
}

function planOf(...segments: PlanSegment[]): ClassPlan {
  return { title: 'Test', segments };
}

function rounds(count: number, work: number, rest: number): PlanSegment[] {
  return Array.from({ length: count }, () => [seg('work', work), seg('rest', rest, 0.2)]).flat();
}

describe('buildGrid', () => {
  it('starts every section at its planned second', () => {
    const plan = planOf(seg('warmup', 300, 0.4), ...rounds(8, 40, 20), seg('cooldown', 240, 0.2));
    const grid = buildGrid(plan, HOUSE);
    let at = 0;
    grid.sections.forEach((section, i) => {
      expect(section.startSec).toBe(at);
      at += plan.segments[i].seconds;
      expect(section.endSec).toBe(at);
    });
    expect(grid.seconds).toBe(at);
    expect(grid.drops).toEqual(Array.from({ length: 8 }, (_, i) => 300 + i * 60));
  });

  it('fills each section exactly with whole beats', () => {
    const plan = planOf(...rounds(6, 47.5, 12.25), seg('work', 1), seg('rest', 3), seg('work', 1200));
    for (const range of [HOUSE, DNB]) {
      for (const section of buildGrid(plan, range).sections) {
        expect(Number.isInteger(section.beats)).toBe(true);
        expect(section.beats).toBeGreaterThan(0);
        expect((section.beats * 60) / section.bpm).toBeCloseTo(section.seconds, 9);
        expect(section.pickupBeats).toBe(section.beats % 4);
      }
    }
  });

  it('gives Tabata whole bars at one steady tempo', () => {
    const { sections } = buildGrid(planOf(...rounds(8, 20, 10)), HOUSE);
    for (const section of sections) {
      expect(section.pickupBeats).toBe(0);
      expect(section.bpm).toBeCloseTo(sections[0].bpm, 9);
    }
  });

  it('stays in range whenever a whole number of beats fits', () => {
    for (const range of [HOUSE, DNB]) {
      for (let seconds = 1; seconds <= 200; seconds++) {
        const [section] = buildGrid(planOf(seg('work', seconds)), range).sections;
        const fits =
          Math.floor((range.max * seconds) / 60 + 1e-6) >= Math.ceil((range.min * seconds) / 60 - 1e-6);
        if (fits) {
          expect(section.bpm).toBeGreaterThanOrEqual(range.min - 1e-6);
          expect(section.bpm).toBeLessThanOrEqual(range.max + 1e-6);
        }
      }
    }
  });

  it('keeps long sections near the ideal tempo in whole phrases', () => {
    const [section] = buildGrid(planOf(seg('work', 1200)), HOUSE).sections;
    expect(section.beats % 32).toBe(0);
    expect(Math.abs(section.bpm - 126)).toBeLessThan(2);
  });

  it('numbers work sections and marks the last one', () => {
    const { sections } = buildGrid(planOf(seg('warmup', 60), ...rounds(2, 30, 30)), HOUSE);
    expect(sections.map((s) => s.workNumber)).toEqual([0, 1, 0, 2, 0]);
    expect(sections.map((s) => s.isLastWork)).toEqual([false, false, false, true, false]);
  });

  it('keeps one section per segment, even without a length', () => {
    expect(buildGrid(planOf(), HOUSE)).toEqual({ sections: [], seconds: 0, drops: [] });
    const plan = planOf(seg('work', 0), seg('work', NaN), seg('rest', -5), seg('work', 30));
    const grid = buildGrid(plan, HOUSE);
    expect(grid.sections.map((s) => [s.index, s.startSec, s.endSec])).toEqual([
      [0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 30],
    ]);
    expect(grid.sections.map((s) => s.beats > 0)).toEqual([false, false, false, true]);
    expect(grid.drops).toEqual([0]);
  });

  it('handles three hours of one-second sections quickly', () => {
    const plan = planOf(...Array.from({ length: 10800 }, () => seg('work', 1)));
    expect(buildGrid(plan, HOUSE).seconds).toBe(10800);
  });
});
