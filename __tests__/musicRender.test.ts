/** @jest-environment node */

import { createTrack, STYLES } from '@/lib/music';
import { LoudnessMeter } from '@/lib/music/dsp';
import type { ClassPlan, Track, TrackOptions } from '@/lib/music/types';

const RATE = 44100;

// Odd lengths on purpose: the grid has to bend the tempo to fit them.
const PLAN: ClassPlan = {
  title: 'Test class',
  segments: [
    { kind: 'warmup', seconds: 6, label: 'Warm up', intensity: 0.4 },
    { kind: 'work', seconds: 7, label: 'Sprint', intensity: 1 },
    { kind: 'rest', seconds: 7, label: 'Rest', intensity: 0.2 },
    { kind: 'work', seconds: 6.5, label: 'Hill', intensity: 0.7 },
    { kind: 'cooldown', seconds: 4, label: 'Cool down', intensity: 0.2 },
  ],
};

interface Audio {
  left: Float32Array;
  right: Float32Array;
}

function renderAll(track: Track, blockSizes: number[], limit = Infinity): Audio {
  const blocks: Audio[] = [];
  let frames = 0;
  for (let i = 0; frames < limit; i++) {
    const block = track.next(Math.min(blockSizes[i % blockSizes.length], limit - frames));
    if (!block) break;
    blocks.push(block);
    frames += block.left.length;
  }
  const out = { left: new Float32Array(frames), right: new Float32Array(frames) };
  let at = 0;
  for (const block of blocks) {
    out.left.set(block.left, at);
    out.right.set(block.right, at);
    at += block.left.length;
  }
  return out;
}

const make = (options: Partial<TrackOptions> = {}): Track => createTrack(PLAN, { style: 'house', seed: 1, ...options });

/** Seconds of the first sample over `level` from `from` seconds on. */
function onset(audio: Audio, from: number, level = 0.03, rate = RATE): number {
  let i = Math.round(from * rate);
  while (i < audio.left.length && Math.abs(audio.left[i] + audio.right[i]) / 2 < level) i++;
  return i / rate;
}

const peakOf = (audio: Audio): number => {
  let peak = 0;
  for (const side of [audio.left, audio.right]) {
    // A NaN would slip through Math.max comparisons, so it counts as a peak.
    for (const x of side) peak = Number.isFinite(x) ? Math.max(peak, Math.abs(x)) : Infinity;
  }
  return peak;
};

describe('music renderer', () => {
  const track = make();
  const audio = renderAll(track, [4096]);

  it('renders exactly the planned length', () => {
    expect(track.totalFrames).toBe(Math.round(30.5 * RATE));
    expect(audio.left.length).toBe(track.totalFrames);
  });

  it('keeps one grid section per playable segment', () => {
    const withEmpty = { ...PLAN, segments: [...PLAN.segments, { ...PLAN.segments[0], seconds: 0 }] };
    const other = createTrack(withEmpty, { style: 'house', seed: 1 });
    expect(other.grid.sections.length).toBe(other.plan.segments.length);
    expect(other.grid.sections.length).toBe(PLAN.segments.length);
  });

  it('lands every drop within 5 ms, out of silence', () => {
    expect(track.grid.drops).toEqual([6, 20]);
    for (const drop of track.grid.drops) {
      // Nothing in the last 150 ms, then sound.
      const at = onset(audio, drop - 0.15);
      expect(Math.abs(at - drop)).toBeLessThan(0.005);
    }
  });

  it('makes work much louder than the end of the rest before it', () => {
    const meter = new LoudnessMeter(RATE);
    meter.push(audio.left, audio.right);
    for (const drop of track.grid.drops) {
      expect(meter.integrated(drop, drop + 2) - meter.integrated(drop - 2, drop)).toBeGreaterThan(5);
      expect(meter.integrated(drop, drop + 6)).toBeGreaterThan(-15);
      expect(meter.integrated(drop, drop + 6)).toBeLessThan(-11);
    }
  });

  it('never clips and never makes a bad number', () => {
    const peak = peakOf(audio);
    expect(peak).toBeLessThan(10 ** (-1 / 20));
    expect(peak).toBeGreaterThan(0.5);
  });

  it('gives the same samples whatever the block size', () => {
    const odd = renderAll(make(), [1, 777, 128, 5000, 44100], 9 * RATE);
    // Compared as bytes: a matcher walking a million floats takes seconds.
    const same = (a: Float32Array, b: Float32Array): boolean =>
      Buffer.from(a.buffer).equals(Buffer.from(b.buffer, b.byteOffset, a.byteLength));
    expect(odd.left.length).toBe(9 * RATE);
    expect(same(odd.left, audio.left)).toBe(true);
    expect(same(odd.right, audio.right)).toBe(true);
  });

  it('changes with the seed', () => {
    const other = renderAll(make({ seed: 2 }), [4096], 8 * RATE);
    let difference = 0;
    for (let i = 0; i < other.left.length; i++) difference += Math.abs(other.left[i] - audio.left[i]);
    expect(difference / other.left.length).toBeGreaterThan(0.01);
  });

  it('starts anywhere, with notes on the same frames', () => {
    const from = 19.9;
    const late = renderAll(make({ from }), [4096], RATE);
    expect(late.left.length).toBe(RATE);
    expect(Math.abs(onset(late, 0) + from - 20)).toBeLessThan(0.005);
    // The drop itself matches the full render closely: same notes, same gain.
    const offset = Math.round(from * RATE);
    let error = 0;
    let power = 0;
    for (let i = Math.round(0.1 * RATE); i < Math.round(0.4 * RATE); i++) {
      error += (late.left[i] - audio.left[offset + i]) ** 2;
      power += audio.left[offset + i] ** 2;
    }
    expect(error / power).toBeLessThan(0.05);
  });

  it('works at 48000 Hz', () => {
    const other = make({ sampleRate: 48000, from: 5 });
    expect(other.totalFrames).toBe(Math.round(30.5 * 48000));
    const part = renderAll(other, [4096], 2 * 48000);
    expect(Math.abs(onset(part, 0.85, 0.03, 48000) - 1)).toBeLessThan(0.005);
    expect(peakOf(part)).toBeLessThan(10 ** (-1 / 20));
  });

  it('adds countdown beeps before a drop when asked', () => {
    const beeps = renderAll(make({ countdown: true, from: 5.9 }), [4096], RATE / 10);
    const plain = renderAll(make({ from: 5.9 }), [4096], RATE / 10);
    expect(peakOf(plain)).toBeLessThan(0.01);
    expect(peakOf(beeps)).toBeLessThan(10 ** (-1 / 20));
    const second = renderAll(make({ countdown: true, from: 5 }), [4096], RATE / 10);
    expect(peakOf(second)).toBeGreaterThan(0.2);
  });

  it('lists finished styles with a name and a description', () => {
    for (const style of STYLES) {
      expect(style.name.length).toBeGreaterThan(0);
      expect(style.description.length).toBeGreaterThan(0);
    }
  });

  it('renders faster than it plays, with room to spare', () => {
    const long = make({ seed: 3, from: 6 });
    const start = performance.now();
    renderAll(long, [22050], 6 * RATE);
    // Jest's sandbox slows this down many times; plain node does 30x or more.
    expect(performance.now() - start).toBeLessThan(5000);
  });
});
