import {
  formatClock,
  playLog,
  trackFileName,
  wavHeader,
  wavSamples,
} from '@/lib/music/export';
import type { ClassPlan } from '@/lib/music/types';

function planOf(rounds: number): ClassPlan {
  return {
    title: 'Spin & Hill',
    segments: Array.from({ length: rounds * 2 }, (_, i) =>
      i % 2 === 0
        ? { kind: 'work', seconds: 40, label: 'Work', intensity: 0.9 }
        : { kind: 'rest', seconds: 20, label: 'Rest', intensity: 0.2 },
    ),
  };
}

const log = (rounds: number): string =>
  playLog({
    plan: planOf(rounds),
    styleName: 'Drum & bass',
    seed: 4821,
    date: new Date('2026-12-25T10:00:00Z'),
  });

describe('play log', () => {
  it('names the class, the version and every part at its time', () => {
    const text = log(2);
    expect(text).toContain('Spin & Hill');
    expect(text).toContain('Drum & bass, version 4821');
    expect(text).toContain('2026-12-25');
    expect(text).toMatch(/1:00 {2}Work +0:40/);
    expect(text).toMatch(/1:40 {2}Rest +0:20/);
    expect(text).toContain('not legal advice');
  });

  it('stays on one page for a long class', () => {
    const lines = log(45).split('\n');
    expect(lines.length).toBeLessThanOrEqual(72);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(90);
    expect(log(45)).toMatch(/44:40 {2}Rest/);
  });
});

it('formats times and file names', () => {
  expect([0, 65, 3600, 3725].map(formatClock)).toEqual(['0:00', '1:05', '1:00:00', '1:02:05']);
  expect(trackFileName(planOf(1), 'Drum & bass', 7)).toBe('class-music-spin-hill-drum-bass-7');
});

it('writes a WAV header and samples', () => {
  const header = wavHeader(100, 44100);
  const view = new DataView(header.buffer);
  expect(String.fromCharCode(...header.slice(0, 4))).toBe('RIFF');
  expect(view.getUint32(24, true)).toBe(44100);
  expect(view.getUint32(40, true)).toBe(400);
  const samples = new DataView(
    wavSamples({ left: new Float32Array([1, 0]), right: new Float32Array([-1, 0.5]) }).buffer,
  );
  expect([0, 2, 4, 6].map((i) => samples.getInt16(i, true))).toEqual([32767, -32767, 0, 16384]);
});
