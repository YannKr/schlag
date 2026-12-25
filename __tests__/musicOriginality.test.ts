/** @jest-environment node */

/**
 * No generated tune may play the hook of a song people know.
 *
 * Every pitched line of every style is searched for a short list of famous
 * riffs, in any key and at any tempo. A note struck again counts as held, so a
 * restruck copy is caught too. The list is a tripwire, not proof: a song that
 * is not on it can still be matched.
 */

import { createRng } from '@/lib/music/dsp';
import { buildGrid } from '@/lib/music/grid';
import { STYLES } from '@/lib/music/index';
import { SectionWriter, type Style } from '@/lib/music/style';
import type { ClassPlan, SegmentKind } from '@/lib/music/types';

/** Semitones from the first note @ time, in any unit. */
const RIFFS: Record<string, string> = {
  'Axel F': '0@0 3@4 0@7 5@10 0@12 -2@14 0@16',
  'Billie Jean (bass)': '0@0 -5@1 -2@2 0@3 -2@4 -5@5 -7@6 -5@7',
  'Blue (Da Ba Dee)': '0@0 -8@1 -3@2 0@3 2@4 -5@5 -1@6 0@7',
  'Get Ready for This': '0@0 0@4 0@7 0@9 -2@10 0@12 3@14 0@16',
  Ghostbusters: '0@0 0@2 3@3 2@6 0@8 0@10 -2@11 2@14 0@16',
  Korobeiniki: '0@0 -5@2 -4@3 -2@4 -4@6 -5@7 -7@8',
  // In the straighter rhythm a house style of ours once gave it.
  'Lay All Your Love on Me': '0@0 0@3 3@6 0@10 -2@13 -4@16 -4@19 -2@22',
  'No Limit': '0@0 0@4 0@8 -2@10 0@12 3@14 0@16',
  Popcorn: '0@0 -2@1 0@2 -5@3 -9@4 -5@5 -12@6',
  'Rhythm Is a Dancer': '0@0 -2@2 0@3 3@5 2@6 0@7',
  'Right Here, Right Now': '0@0 2@1 3@2 2@3 5@4 3@5 2@6 0@7 -2@8',
  'Seven Nation Army': '0@0 3@8 0@11 -2@14 -4@16 -5@24',
  'Smooth Criminal (bass)': '0@0 0@1 -2@2 0@3 2@4 2@6 0@10 2@11 3@12',
  'Sweet Dreams': '0@0 0@1 0@2 0@3 3@4 3@5 0@6 0@7 -4@8',
  'Take On Me': '0@0 0@1 -4@2 -7@3 -7@5 -2@7 -2@9 -2@11 2@12 2@13 3@14 5@15',
  'The Final Countdown': '0@0 -2@1 0@2 -7@6 1@16 0@17 1@18',
};

interface Line { pitches: number[]; times: number[] }

const riffs = Object.entries(RIFFS).map(([name, text]) => {
  const notes = text.split(' ').map((note) => note.split('@').map(Number));
  const pitches = notes.map(([pitch]) => pitch);
  return { name, pitches, times: notes.map(([, time]) => time), repeats: pitches.some((p, i) => i > 0 && p === pitches[i - 1]) };
});

/** The line with notes struck again joined to the first. */
function joined({ pitches, times }: Line): Line {
  const keep = pitches.map((pitch, i) => i === 0 || pitch !== pitches[i - 1]);
  return { pitches: pitches.filter((_, i) => keep[i]), times: times.filter((_, i) => keep[i]) };
}

function plays(line: Line, riff: Line): boolean {
  const last = riff.pitches.length - 1;
  return line.pitches.some((first, i) => {
    if (i + last >= line.pitches.length) return false;
    if (!riff.pitches.every((pitch, k) => line.pitches[i + k] - first === pitch)) return false;
    const unit = (line.times[i + last] - line.times[i]) / riff.times[last];
    return riff.times.every((time, k) => Math.abs(line.times[i + k] - line.times[i] - time * unit) < 0.3);
  });
}

function matches(line: Line): string[] {
  const held = joined(line);
  return riffs.filter((riff) => plays(riff.repeats ? line : held, riff)).map((riff) => riff.name);
}

const segment = (kind: SegmentKind, seconds: number) => ({ kind, seconds, label: '', intensity: kind === 'work' ? 0.9 : 0.3 });
const PLAN: ClassPlan = {
  title: '',
  segments: [
    segment('warmup', 40), segment('work', 60), segment('rest', 30), segment('work', 45),
    segment('rest', 30), segment('work', 90), segment('cooldown', 30),
  ],
};

/** Top notes of each instrument in each section, in 16ths. */
function linesOf(style: Style, seed: number): Line[] {
  const rng = createRng(`${style.id}/${seed}`);
  const grid = buildGrid(PLAN, typeof style.bpm === 'function' ? style.bpm(rng.fork('tempo')) : style.bpm);
  const song = style.song({ rng: rng.fork('song'), grid, workCount: grid.drops.length });
  return grid.sections.flatMap((section) => {
    const writer = new SectionWriter(section, grid, rng.fork(`section ${section.index}`));
    style.compose(writer, song);
    const lines = new Map<string, Map<number, number>>();
    for (const { instrument, args, time } of writer.events) {
      const { note } = args as { note?: number | number[] };
      if (note === undefined) continue;
      const line = lines.get(instrument.id) ?? new Map<number, number>();
      const step = Math.floor((time - section.startSec) / writer.step + 0.35);
      line.set(step, Math.max(line.get(step) ?? 0, ...[note].flat()));
      lines.set(instrument.id, line);
    }
    return [...lines.values()].map((line) => {
      const times = [...line.keys()].sort((a, b) => a - b);
      return { times, pitches: times.map((time) => line.get(time) as number) };
    });
  });
}

/** Songs whose hook a style plays, over a few seeds. */
function found(style: Style): string[] {
  const names = new Set<string>();
  for (let seed = 1; seed <= 8; seed++) for (const line of linesOf(style, seed)) matches(line).forEach((name) => names.add(name));
  return [...names];
}

describe('famous riffs', () => {
  it('are recognised in another key, at half speed and with a note struck again', () => {
    const riff = { pitches: [69, 67, 69, 72, 71, 69], times: [0, 4, 6, 10, 12, 14] };
    expect(matches(riff)).toEqual(['Rhythm Is a Dancer']);
    expect(matches({ pitches: [60, 58, 60, 60, 63, 62, 60], times: [0, 2, 3, 4, 5, 6, 7] })).toEqual(['Rhythm Is a Dancer']);
    expect(matches({ ...riff, times: [0, 2, 4, 6, 8, 10] })).toEqual([]);
  });

  it.each(STYLES.map((style) => [style.id, style] as const))('are not played by %s', (_, style) => {
    expect(found(style)).toEqual([]);
  });
});
