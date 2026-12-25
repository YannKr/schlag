/**
 * Building blocks for sound: random numbers, oscillators, filters, envelopes,
 * and the streaming effects the mixer runs.
 *
 * Two kinds of code live here. Functions that take a `Stereo` work on a whole
 * one-shot in place and may be slow, because each result is cached. Classes
 * with a `process` method run on the live mix and have to be quick.
 */

import type { AudioBlock } from './types';

/** A finished one-shot. Mono sounds use the same array for both sides. */
export type Stereo = AudioBlock;

export const TAU = Math.PI * 2;

/** Decibels to amplitude. */
export const db = (decibels: number): number => 10 ** (decibels / 20);

/** MIDI note number to Hz (69 = A4 = 440). */
export const hz = (note: number): number => 440 * 2 ** ((note - 69) / 12);

export const clamp = (x: number, low: number, high: number): number =>
  x < low ? low : x > high ? high : x;

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

// ---------------------------------------------------------------- random

/** Seeded random numbers. Call it for 0..1, or use the helpers. */
export interface Rng {
  (): number;
  range(low: number, high: number): number;
  /** Whole number, both ends included. */
  int(low: number, high: number): number;
  chance(probability: number): boolean;
  pick<T>(list: readonly T[]): T;
  /** A new array in random order. */
  shuffle<T>(list: readonly T[]): T[];
  /** An independent stream: the same label always gives the same stream. */
  fork(label: string | number): Rng;
}

/** 32-bit hash of a string (FNV-1a). */
export function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function createRng(seed: number | string): Rng {
  const origin = typeof seed === 'string' ? hash(seed) : hash(`seed:${seed}`);
  let state = origin;
  const next = (): number => {
    // mulberry32
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = next as Rng;
  rng.range = (low, high) => low + (high - low) * next();
  rng.int = (low, high) => low + Math.floor(next() * (high - low + 1));
  rng.chance = (probability) => next() < probability;
  rng.pick = (list) => list[Math.floor(next() * list.length)];
  rng.shuffle = (list) => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const k = Math.floor(next() * (i + 1));
      [out[i], out[k]] = [out[k], out[i]];
    }
    return out;
  };
  rng.fork = (label) => createRng(`${origin}/${label}`);
  return rng;
}

// ---------------------------------------------------------------- buffers

/** Silence of the given length. */
export function stereo(seconds: number, sampleRate: number): Stereo {
  const frames = Math.max(1, Math.round(seconds * sampleRate));
  return { left: new Float32Array(frames), right: new Float32Array(frames) };
}

const sides = (sound: Stereo): Float32Array[] =>
  sound.left === sound.right ? [sound.left] : [sound.left, sound.right];

/** Add `source` into `target`, starting `at` seconds in. */
export function mixInto(target: Stereo, source: Stereo, gain = 1, at = 0, sampleRate = 1): void {
  const start = Math.round(at * sampleRate);
  const n = Math.min(source.left.length, target.left.length - start);
  if (target.left === target.right) {
    for (let i = 0; i < n; i++) target.left[start + i] += (source.left[i] + source.right[i]) * 0.5 * gain;
    return;
  }
  for (let i = 0; i < n; i++) {
    target.left[start + i] += source.left[i] * gain;
    target.right[start + i] += source.right[i] * gain;
  }
}

/** Multiply by a gain curve of time in seconds. */
export function shape(sound: Stereo, sampleRate: number, curve: (t: number) => number): void {
  const { left, right } = sound;
  for (let i = 0; i < left.length; i++) {
    const g = curve(i / sampleRate);
    left[i] *= g;
    if (right !== left) right[i] *= g;
  }
}

/** Short fades at both ends so a one-shot never clicks. */
export function fadeEnds(sound: Stereo, sampleRate: number, attack = 0.001, release = 0.01): void {
  const n = sound.left.length;
  const a = Math.min(n, Math.round(attack * sampleRate));
  const r = Math.min(n - a, Math.round(release * sampleRate));
  for (const x of sides(sound)) {
    for (let i = 0; i < a; i++) x[i] *= i / a;
    for (let i = 0; i < r; i++) x[n - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / r);
  }
}

/** Scale so the loudest sample is `peak`. */
export function normalize(sound: Stereo, peak = 1): Stereo {
  let top = 1e-9;
  for (const x of sides(sound)) for (let i = 0; i < x.length; i++) top = Math.max(top, Math.abs(x[i]));
  const g = peak / top;
  for (const x of sides(sound)) for (let i = 0; i < x.length; i++) x[i] *= g;
  return sound;
}

/** 1 at `t` = 0, falling by 63% every `tau` seconds; 0 before that. */
export const decay = (t: number, tau: number): number => (t < 0 ? 0 : Math.exp(-t / tau));

/** Attack, decay to sustain, then release from `duration`. */
export function adsr(
  t: number,
  duration: number,
  attack: number,
  decayTau: number,
  sustain: number,
  release: number,
): number {
  const held = Math.min(t, duration);
  const body = held < attack ? held / attack : sustain + (1 - sustain) * Math.exp(-(held - attack) / decayTau);
  if (t <= duration) return body;
  const left = 1 - (t - duration) / release;
  return left <= 0 ? 0 : body * left * left;
}

// ---------------------------------------------------------------- sources

export type Wave = 'saw' | 'square' | 'triangle' | 'sine';

export interface OscOptions {
  wave?: Wave;
  /** 0..1. */
  phase?: number;
  gainLeft?: number;
  gainRight?: number;
  /** Pulse width of a square, 0..1. */
  width?: number;
  /** Frequency multiplier over time in seconds: glide, vibrato, sweeps. */
  bend?: (t: number) => number;
}

/** Add one oscillator. Saw and square are band-limited with polyBLEP. */
export function osc(sound: Stereo, sampleRate: number, frequency: number, options: OscOptions = {}): void {
  const { wave = 'saw', gainLeft = 1, gainRight = 1, width = 0.5, bend } = options;
  const { left, right } = sound;
  const n = left.length;
  const mono = left === right;
  let phase = (((options.phase ?? 0) % 1) + 1) % 1;
  let step = Math.min(0.45, frequency / sampleRate);
  let y = 0;
  let tri = 0;
  for (let i = 0; i < n; i++) {
    if (bend && (i & 15) === 0) step = Math.min(0.45, (frequency * bend(i / sampleRate)) / sampleRate);
    if (wave === 'sine') {
      y = Math.sin(TAU * phase);
    } else if (wave === 'saw') {
      y = 2 * phase - 1;
      if (phase < step) {
        const u = phase / step;
        y -= u + u - u * u - 1;
      } else if (phase > 1 - step) {
        const u = (phase - 1) / step;
        y -= u * u + u + u + 1;
      }
    } else {
      const w = wave === 'square' ? width : 0.5;
      y = phase < w ? 1 : -1;
      if (phase < step) {
        const u = phase / step;
        y += u + u - u * u - 1;
      } else if (phase > 1 - step) {
        const u = (phase - 1) / step;
        y += u * u + u + u + 1;
      }
      let q = phase - w;
      if (q < 0) q += 1;
      if (q < step) {
        const u = q / step;
        y -= u + u - u * u - 1;
      } else if (q > 1 - step) {
        const u = (q - 1) / step;
        y -= u * u + u + u + 1;
      }
      if (wave === 'triangle') {
        // A leaky integral of the band-limited square.
        tri = tri * 0.9995 + 4 * step * y;
        y = tri;
      } else {
        // Uneven pulses carry DC, which would eat headroom.
        y -= 2 * w - 1;
      }
    }
    left[i] += y * gainLeft;
    if (!mono) right[i] += y * gainRight;
    phase += step;
    if (phase >= 1) phase -= 1;
  }
}

export interface StackOptions {
  wave?: Wave;
  voices?: number;
  /** Outermost voice, in cents. */
  detune?: number;
  /** 0 mono .. 1 wide. */
  width?: number;
  gain?: number;
  bend?: (t: number) => number;
}

/** Detuned voices spread left to right, at equal power whatever the count. */
export function stack(
  sound: Stereo,
  sampleRate: number,
  frequency: number,
  rng: Rng,
  options: StackOptions = {},
): void {
  const { wave = 'saw', voices = 7, detune = 14, width = 0.8, gain = 1, bend } = options;
  for (let v = 0; v < voices; v++) {
    const k = voices === 1 ? 0 : (2 * v) / (voices - 1) - 1;
    // Neighbours in pitch sit on opposite sides, so neither side sounds sharp.
    const pan = width * (v % 2 === 0 ? k : -k);
    const level = gain / Math.sqrt(voices);
    osc(sound, sampleRate, frequency * 2 ** ((k * detune) / 1200), {
      wave,
      phase: rng(),
      gainLeft: level * Math.sqrt(1 - pan),
      gainRight: level * Math.sqrt(1 + pan),
      bend,
    });
  }
}

/** Add white noise, different on each side. */
export function noise(sound: Stereo, rng: Rng, gain = 1): void {
  for (const x of sides(sound)) for (let i = 0; i < x.length; i++) x[i] += (rng() * 2 - 1) * gain;
}

// ---------------------------------------------------------------- filters

/** State-variable filter, stable under fast cutoff changes. One channel. */
export class Svf {
  private s1 = 0;
  private s2 = 0;
  private k = 1;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  low = 0;
  band = 0;
  high = 0;

  set(cutoff: number, q: number, sampleRate: number): void {
    const g = Math.tan(Math.PI * clamp(cutoff / sampleRate, 0.0002, 0.47));
    this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  tick(x: number): void {
    const v3 = x - this.s2;
    const v1 = this.a1 * this.s1 + this.a2 * v3;
    const v2 = this.s2 + this.a2 * this.s1 + this.a3 * v3;
    this.s1 = 2 * v1 - this.s1;
    this.s2 = 2 * v2 - this.s2;
    this.low = v2;
    this.band = v1;
    this.high = x - this.k * v1 - v2;
  }

  reset(): void {
    this.s1 = this.s2 = 0;
  }
}

export type FilterType = 'lowpass' | 'highpass' | 'bandpass';

/**
 * Filter a one-shot in place. `cutoff` is Hz, or a function of seconds.
 * `poles` 2 is 12 dB per octave, 4 is 24.
 */
export function filter(
  sound: Stereo,
  sampleRate: number,
  type: FilterType,
  cutoff: number | ((t: number) => number),
  q = 0.707,
  poles: 2 | 4 = 2,
): void {
  for (const x of sides(sound)) {
    for (let pass = 0; pass < poles / 2; pass++) {
      const f = new Svf();
      // Only one of two stages rings, or the peak would be squared.
      const stageQ = pass === 0 ? q : 0.62;
      if (typeof cutoff === 'number') f.set(cutoff, stageQ, sampleRate);
      for (let i = 0; i < x.length; i++) {
        if (typeof cutoff !== 'number' && (i & 15) === 0) f.set(cutoff(i / sampleRate), stageQ, sampleRate);
        f.tick(x[i]);
        // Band output is scaled to unity at the centre.
        x[i] = type === 'lowpass' ? f.low : type === 'highpass' ? f.high : f.band / stageQ;
      }
    }
  }
}

export type EqType = 'peak' | 'lowshelf' | 'highshelf' | 'lowpass' | 'highpass';

export interface EqBand {
  type: EqType;
  frequency: number;
  /** For peak and shelves. */
  gainDb?: number;
  q?: number;
}

/** A fixed EQ band on a stereo stream (RBJ biquad). */
export class Eq {
  private readonly c: Float64Array;
  private readonly s = new Float64Array(4);

  constructor(band: EqBand, sampleRate: number) {
    const { type, frequency, gainDb = 0, q = 0.707 } = band;
    const w = TAU * Math.min(frequency / sampleRate, 0.49);
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    const a = 10 ** (gainDb / 40);
    const root = 2 * Math.sqrt(a) * alpha;
    let b: [number, number, number, number, number, number];
    if (type === 'peak') b = [1 + alpha * a, -2 * cos, 1 - alpha * a, 1 + alpha / a, -2 * cos, 1 - alpha / a];
    else if (type === 'lowpass') b = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
    else if (type === 'highpass') b = [(1 + cos) / 2, -1 - cos, (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
    else {
      const d = type === 'lowshelf' ? 1 : -1;
      b = [
        a * (a + 1 - d * (a - 1) * cos + root),
        d * 2 * a * (a - 1 - d * (a + 1) * cos),
        a * (a + 1 - d * (a - 1) * cos - root),
        a + 1 + d * (a - 1) * cos + root,
        d * -2 * (a - 1 + d * (a + 1) * cos),
        a + 1 + d * (a - 1) * cos - root,
      ];
    }
    this.c = Float64Array.of(b[0] / b[3], b[1] / b[3], b[2] / b[3], b[4] / b[3], b[5] / b[3]);
  }

  process(left: Float32Array, right: Float32Array, frames: number): void {
    const { c, s } = this;
    const b0 = c[0], b1 = c[1], b2 = c[2], a1 = c[3], a2 = c[4];
    let l1 = s[0], l2 = s[1], r1 = s[2], r2 = s[3];
    if (left === right) {
      for (let i = 0; i < frames; i++) {
        const x = left[i];
        const y = b0 * x + l1;
        l1 = b1 * x - a1 * y + l2;
        l2 = b2 * x - a2 * y;
        left[i] = y;
      }
    } else {
      for (let i = 0; i < frames; i++) {
        const x = left[i];
        const y = b0 * x + l1;
        l1 = b1 * x - a1 * y + l2;
        l2 = b2 * x - a2 * y;
        left[i] = y;
        const u = right[i];
        const v = b0 * u + r1;
        r1 = b1 * u - a1 * v + r2;
        r2 = b2 * u - a2 * v;
        right[i] = v;
      }
    }
    // Clear what is far below hearing: denormal numbers are slow to compute.
    s[0] = Math.abs(l1) < 1e-15 ? 0 : l1;
    s[1] = Math.abs(l2) < 1e-15 ? 0 : l2;
    s[2] = Math.abs(r1) < 1e-15 ? 0 : r1;
    s[3] = Math.abs(r2) < 1e-15 ? 0 : r2;
  }
}

/** Apply EQ bands to a one-shot. */
export function eq(sound: Stereo, sampleRate: number, ...bands: EqBand[]): void {
  for (const band of bands) new Eq(band, sampleRate).process(sound.left, sound.right, sound.left.length);
}

const logCosh = (x: number): number => {
  const a = Math.abs(x);
  return a + Math.log1p(Math.exp(-2 * a)) - Math.LN2;
};

/**
 * Tanh drive. Uses the integral form, which adds far less aliasing than
 * shaping each sample on its own. `bias` adds even harmonics.
 */
export function drive(sound: Stereo, amount: number, bias = 0): void {
  const rest = Math.tanh(bias);
  for (const x of sides(sound)) {
    let last = bias;
    let lastF = logCosh(bias);
    for (let i = 0; i < x.length; i++) {
      const v = x[i] * amount + bias;
      const f = logCosh(v);
      const d = v - last;
      x[i] = (Math.abs(d) > 1e-4 ? (f - lastF) / d : Math.tanh((v + last) / 2)) - rest;
      last = v;
      lastF = f;
    }
  }
}

// ---------------------------------------------------------------- live effects

export interface ReverbSettings {
  /** Time to fall by 60 dB. */
  seconds: number;
  /** Hz above which the tail dies faster. */
  damp: number;
  /** 0.5 small room .. 1.5 hall. */
  size: number;
  predelay: number;
  /** Low cut on the way in, so the tail never muddies the bass. */
  lowCut: number;
}

const FDN_LENGTHS = [1123, 1381, 1613, 1861, 2153, 2467, 2789, 3181];
const DIFFUSER_LENGTHS = [211, 158, 561, 410];

/**
 * Stereo reverb: diffusers into an eight-line feedback delay network with a
 * Hadamard mix, damping in every line, and slow drift on two lines so the
 * tail doesn't ring.
 */
export class Reverb {
  private readonly lines: Float32Array[];
  private readonly at = new Int32Array(8);
  private readonly gains: Float64Array;
  private readonly damped = new Float64Array(8);
  private readonly diffusers: Float32Array[];
  private readonly diffuserAt = new Int32Array(8);
  private readonly pre: Float32Array[];
  private preAt = 0;
  private readonly dampCoef: number;
  private readonly cut: Eq;
  private readonly drift: number;
  private time = 0;
  private readonly rate: number;
  private readonly v = new Float64Array(8);

  constructor(settings: ReverbSettings, sampleRate: number) {
    const scale = (sampleRate / 44100) * settings.size;
    this.lines = FDN_LENGTHS.map((n) => new Float32Array(Math.round(n * scale)));
    this.gains = Float64Array.from(this.lines, (line) => 10 ** ((-3 * line.length) / (settings.seconds * sampleRate)));
    this.diffusers = [0, 1].flatMap((side) =>
      DIFFUSER_LENGTHS.map((n) => new Float32Array(Math.round((n + side * 23) * (sampleRate / 44100)))),
    );
    this.pre = [0, 1].map(() => new Float32Array(Math.max(1, Math.round(settings.predelay * sampleRate))));
    this.dampCoef = 1 - Math.exp((-TAU * settings.damp) / sampleRate);
    this.cut = new Eq({ type: 'highpass', frequency: settings.lowCut }, sampleRate);
    this.drift = 6 * (sampleRate / 44100);
    this.rate = (TAU * 0.6) / sampleRate;
  }

  clear(): void {
    for (const line of [...this.lines, ...this.diffusers, ...this.pre]) line.fill(0);
    this.damped.fill(0);
  }

  /** Replaces the input with the wet signal. */
  process(left: Float32Array, right: Float32Array, frames: number): void {
    this.cut.process(left, right, frames);
    const { lines, at, gains, damped, diffusers, diffuserAt, pre, dampCoef, v } = this;
    const preLength = pre[0].length;
    for (let i = 0; i < frames; i++) {
      let l = pre[0][this.preAt];
      let r = pre[1][this.preAt];
      pre[0][this.preAt] = left[i];
      pre[1][this.preAt] = right[i];
      if (++this.preAt === preLength) this.preAt = 0;

      for (let d = 0; d < 8; d++) {
        const line = diffusers[d];
        const p = diffuserAt[d];
        const x = d < 4 ? l : r;
        const held = line[p];
        const y = held - 0.62 * x;
        line[p] = x + 0.62 * y;
        diffuserAt[d] = p + 1 === line.length ? 0 : p + 1;
        if (d < 4) l = y;
        else r = y;
      }

      const wobble = (this.drift + 1) * (1 + Math.sin(this.time));
      this.time += this.rate;
      for (let k = 0; k < 8; k++) {
        const line = lines[k];
        let y: number;
        if (k === 2 || k === 5) {
          // Read a little ahead of the write point, between samples.
          const pos = at[k] + (k === 2 ? wobble : 2 * (this.drift + 1) - wobble);
          const whole = Math.floor(pos);
          const a = line[whole % line.length];
          y = a + (line[(whole + 1) % line.length] - a) * (pos - whole);
        } else y = line[at[k]];
        damped[k] += dampCoef * (y - damped[k]);
        v[k] = damped[k] * gains[k];
      }
      left[i] = (v[0] - v[2] + v[4] - v[6]) * 0.6;
      right[i] = (v[1] - v[3] + v[5] - v[7]) * 0.6;

      for (let span = 1; span < 8; span <<= 1) {
        for (let k = 0; k < 8; k++) {
          if (k & span) continue;
          const a = v[k];
          const b = v[k + span];
          v[k] = a + b;
          v[k + span] = a - b;
        }
      }
      for (let k = 0; k < 8; k++) {
        const line = lines[k];
        line[at[k]] = v[k] * 0.35355339 + (k & 1 ? r : l) * 0.5 + 1e-18;
        at[k] = at[k] + 1 === line.length ? 0 : at[k] + 1;
      }
    }
  }
}

export interface EchoSettings {
  /** Delay in beats: 0.75 is a dotted eighth. */
  beats: number;
  feedback: number;
  lowCut: number;
  highCut: number;
}

/** Ping-pong echo. Changing the delay crossfades instead of bending pitch. */
export class Echo {
  private readonly line: Float32Array[];
  private at = 0;
  private delay = 1;
  private oldDelay = 1;
  private fade = 1;
  private feedback = 0.4;
  private low: Eq;
  private high: Eq;

  constructor(private readonly sampleRate: number) {
    const frames = Math.ceil(sampleRate * 2.5);
    this.line = [new Float32Array(frames), new Float32Array(frames)];
    this.low = new Eq({ type: 'highpass', frequency: 400 }, sampleRate);
    this.high = new Eq({ type: 'lowpass', frequency: 5000 }, sampleRate);
  }

  set(settings: EchoSettings, bpm: number): void {
    const frames = Math.round(clamp((settings.beats * 60) / bpm, 0.01, 2.4) * this.sampleRate);
    if (frames !== this.delay) {
      this.oldDelay = this.delay;
      this.delay = frames;
      this.fade = 0;
    }
    this.feedback = settings.feedback;
    this.low = new Eq({ type: 'highpass', frequency: settings.lowCut }, this.sampleRate);
    this.high = new Eq({ type: 'lowpass', frequency: settings.highCut }, this.sampleRate);
  }

  clear(): void {
    this.line[0].fill(0);
    this.line[1].fill(0);
  }

  /** Replaces the input with the wet signal. */
  process(left: Float32Array, right: Float32Array, frames: number): void {
    // Filtering on the way in keeps the loop itself cheap.
    this.low.process(left, right, frames);
    this.high.process(left, right, frames);
    const [a, b] = this.line;
    const n = a.length;
    const step = 1 / (0.05 * this.sampleRate);
    for (let i = 0; i < frames; i++) {
      let p = this.at - this.delay;
      if (p < 0) p += n;
      let l = a[p];
      let r = b[p];
      if (this.fade < 1) {
        let o = this.at - this.oldDelay;
        if (o < 0) o += n;
        l = lerp(a[o], l, this.fade);
        r = lerp(b[o], r, this.fade);
        this.fade = Math.min(1, this.fade + step);
      }
      // First repeat on the left, then across and back.
      a[this.at] = left[i] * 0.75 + right[i] * 0.45 + r * this.feedback;
      b[this.at] = right[i] * 0.25 + l * (this.feedback + 0.18);
      if (++this.at === n) this.at = 0;
      left[i] = l;
      right[i] = r;
    }
  }
}

// ---------------------------------------------------------------- loudness

/** Loudness after ITU-R BS.1770: K-weighted, 400 ms blocks, gated. */
export class LoudnessMeter {
  private readonly shelf: Eq;
  private readonly cut: Eq;
  private readonly hop: number;
  private count = 0;
  private sum = 0;
  /** Mean square of each 100 ms. */
  readonly hops: number[] = [];

  constructor(sampleRate: number) {
    this.shelf = new Eq({ type: 'highshelf', frequency: 1500, gainDb: 4, q: 0.707 }, sampleRate);
    this.cut = new Eq({ type: 'highpass', frequency: 38, q: 0.5 }, sampleRate);
    this.hop = Math.round(sampleRate / 10);
  }

  push(left: Float32Array, right: Float32Array, frames = left.length): void {
    const l = left.slice(0, frames);
    const r = right.slice(0, frames);
    this.shelf.process(l, r, frames);
    this.cut.process(l, r, frames);
    for (let i = 0; i < frames; i++) {
      this.sum += l[i] * l[i] + r[i] * r[i];
      if (++this.count === this.hop) {
        this.hops.push(this.sum / this.hop);
        this.count = this.sum = 0;
      }
    }
  }

  /** Gated loudness in LUFS of everything pushed, or of a range in seconds. */
  integrated(from = 0, to = Infinity): number {
    const hops = this.hops.slice(Math.round(from * 10), to === Infinity ? undefined : Math.round(to * 10));
    const blocks: number[] = [];
    for (let i = 0; i + 4 <= hops.length; i++) blocks.push((hops[i] + hops[i + 1] + hops[i + 2] + hops[i + 3]) / 4);
    const level = (power: number): number => -0.691 + 10 * Math.log10(power + 1e-12);
    const mean = (list: number[]): number => list.reduce((a, b) => a + b, 0) / Math.max(1, list.length);
    const audible = blocks.filter((block) => level(block) > -70);
    if (audible.length === 0) return -70;
    const gate = level(mean(audible)) - 10;
    return level(mean(audible.filter((block) => level(block) > gate)));
  }
}

// ---------------------------------------------------------------- master

const TAPS = 12;
/** Quarter-sample interpolators, for peaks that fall between samples. */
const PEAK_FIR = [0.25, 0.5, 0.75].map((offset) =>
  Float64Array.from({ length: TAPS }, (_, k) => {
    const x = k - (TAPS / 2 - 1) - offset;
    const window = 0.5 + 0.5 * Math.cos((Math.PI * x) / (TAPS / 2));
    return (Math.sin(Math.PI * x) / (Math.PI * x)) * window;
  }),
);

/** Look-ahead limiter that also catches peaks between samples. */
export class Limiter {
  /** Frames by which the output lags the input. */
  readonly latency: number;
  private readonly look: number;
  private readonly delay: Float32Array[];
  private readonly held: Float64Array;
  private readonly box: Float64Array;
  private readonly queue: Int32Array;
  private head = 0;
  private tail = 0;
  private n = 0;
  private release = 1;
  private boxSum: number;
  private readonly releaseCoef: number;

  constructor(private readonly ceiling: number, sampleRate: number, releaseSeconds = 0.06) {
    this.look = Math.round(0.002 * sampleRate);
    this.latency = this.look + TAPS / 2;
    // Sizes are powers of two so an index can wrap with a mask.
    const size = 2 ** Math.ceil(Math.log2(this.latency + TAPS + 1));
    this.delay = [new Float32Array(size), new Float32Array(size)];
    this.held = new Float64Array(size).fill(1);
    this.queue = new Int32Array(size);
    this.box = new Float64Array(this.look).fill(1);
    this.boxSum = this.look;
    this.releaseCoef = 1 - Math.exp(-1 / (releaseSeconds * sampleRate));
  }

  process(left: Float32Array, right: Float32Array, frames: number): void {
    const { delay, held, queue, box, look, ceiling } = this;
    const [dl, dr] = delay;
    const mask = dl.length - 1;
    const near = ceiling * 0.6;
    for (let i = 0; i < frames; i++) {
      const n = this.n++;
      dl[n & mask] = left[i];
      dr[n & mask] = right[i];

      // Peak around the sample TAPS / 2 back, where the FIR is centred.
      const c = n - TAPS / 2;
      let peak = Math.max(Math.abs(dl[c & mask]), Math.abs(dr[c & mask]));
      if (peak > near) {
        for (let f = 0; f < 3; f++) {
          const fir = PEAK_FIR[f];
          let a = 0;
          let b = 0;
          for (let k = 0; k < TAPS; k++) {
            const at = (c - (TAPS / 2 - 1) + k) & mask;
            a += dl[at] * fir[k];
            b += dr[at] * fir[k];
          }
          peak = Math.max(peak, Math.abs(a), Math.abs(b));
        }
      }
      const want = peak > ceiling ? ceiling / peak : 1;

      // Lowest gain wanted over the look-ahead, kept in a sorted queue.
      held[n & mask] = want;
      while (this.tail > this.head && held[queue[(this.tail - 1) & mask] & mask] >= want) this.tail--;
      queue[this.tail++ & mask] = n;
      while (queue[this.head & mask] < n - look) this.head++;
      const low = held[queue[this.head & mask] & mask];

      const eased = this.release + (1 - this.release) * this.releaseCoef;
      this.release = low < eased ? low : eased;
      const slot = n % look;
      this.boxSum += this.release - box[slot];
      box[slot] = this.release;
      const gain = this.boxSum / look;

      const out = (n - this.latency) & mask;
      left[i] = n < this.latency ? 0 : dl[out] * gain;
      right[i] = n < this.latency ? 0 : dr[out] * gain;
    }
  }
}
