/**
 * Jungle: chopped breaks, dub bass, rave stabs and sirens.
 *
 * The drums work the way the records did. A synthesised drummer plays a
 * two-bar break into a small room, a sampler squashes it, and every bar of
 * the track is a chop script that plays slices of that recording in a new
 * order. Slices keep the bleed and the room of the hits around them, and each
 * cuts off the one before, which is most of what separates a break from a
 * drum machine.
 */

import {
  Reverb, TAU, adsr, clamp, decay, drive, eq, fadeEnds, filter, hz, lerp, mixInto, noise, normalize, osc, shape, stack, stereo,
  type Rng, type Stereo,
} from '../dsp';
import { cymbal, fm, kick, organ, pad, perc, piano, reese, riser, snare, stab } from '../instruments';
import { defineInstrument } from '../render';
import {
  chord, degreeNote, dropHit, fold, melodyBar, noteOver, transpose, voiceLead,
  type Chord, type ChordShape, type Key, type Melody, type Phrase, type SectionWriter, type SongContext, type Style,
} from '../style';

const of = <T,>(list: readonly T[], index: number): T => list[((index % list.length) + list.length) % list.length];

// ---------------------------------------------------------------- the drummer

/** A two-bar break. Digits are how hard each 16th is hit, 1 to 9. */
interface Break {
  kick: string;
  snare: string;
  hat: string;
  open: string;
  ride: string;
  /** Hand drums at two pitches: digits are high, letters a..d low. */
  hand: string;
  /** Hz of the kick and the snare as recorded, before the sampler speeds them up. */
  kickTone: number;
  snareTone: number;
  /** Seconds the snare wires buzz. */
  wires: number;
  /** Seconds and level of the room it was recorded in. */
  room: number;
  wet: number;
  /** How hard the sampler and the tape were driven. */
  crunch: number;
  /** Share of a 16th by which the drummer's off notes drag. */
  drag: number;
}

const BREAKS = {
  // Loose and splashy, the ride carries it.
  rattle: {
    kick: '9.5.....8.6.....|9.4...7...8.....', snare: '....9..3.4..9..5|....9.23.4.3..9.',
    hat: '................|................', open: '................|..........6.....', ride: '8.5.8.5.8.5.8.5.|8.5.8.5.8.3.8.5.',
    hand: '................|................', kickTone: 60, snareTone: 205, wires: 0.085, room: 0.5, wet: 0.4, crunch: 1.9, drag: 0.1,
  },
  // Tight sixteenths on the hat, busy left hand.
  shuffle: {
    kick: '9.....6...8.....|9..5....7.6.....', snare: '....9..4.3..9.33|....9..4..3.9.46',
    hat: '8364836483648364|8364836483648362', open: '................|..............7.', ride: '................|................',
    hand: '................|................', kickTone: 56, snareTone: 232, wires: 0.06, room: 0.32, wet: 0.3, crunch: 1.7, drag: 0.2,
  },
  // Hand drums talk between the backbeats.
  tribal: {
    kick: '9..6..5...9.....|9..6......8..5..', snare: '....9.......9..3|....9..3....9...',
    hat: '7.4.7.4.7.4.7.4.|7.4.7.4.7.4.7.4.', open: '......5.........|......5.........', ride: '................|................',
    hand: '6.4b.46b5.6b.b64|6.4b.46b.6b65ba4', kickTone: 58, snareTone: 190, wires: 0.07, room: 0.42, wet: 0.36, crunch: 1.6, drag: 0.14,
  },
  // Heavy foot, open hats that choke, a snare like a door.
  stomp: {
    kick: '9.8.......9..5..|9.8....5..9.....', snare: '....9..2....9.2.|....9..2.3..9..6',
    hat: '8.6.7.6.8.6.7.5.|8.6.7.6.8.6.7...', open: '........7.......|..............8.', ride: '................|................',
    hand: '................|................', kickTone: 52, snareTone: 175, wires: 0.1, room: 0.6, wet: 0.4, crunch: 2.1, drag: 0.08,
  },
  // Rolling ghosts, dry and quick.
  roller: {
    kick: '9......5..8.....|9.5.......8..6..', snare: '....9.34.34.9.34|....9.34.34.9.43',
    hat: '7.5.7.5.7.5.7.5.|7.5.7.5.7.5.7.5.', open: '..6.............|..6.............', ride: '................|................',
    hand: '................|................', kickTone: 64, snareTone: 250, wires: 0.05, room: 0.25, wet: 0.28, crunch: 1.8, drag: 0.16,
  },
} as const satisfies Record<string, Break>;

export type BreakId = keyof typeof BREAKS;
export const BREAK_IDS = Object.keys(BREAKS) as BreakId[];

const LOOP_BPM = 140;
const LOOP_STEP = 60 / LOOP_BPM / 4;
const LOOP_STEPS = 32;

const steps = (pattern: string): string => pattern.replace(/[|\s]/g, '');

/** One stroke of an acoustic drum. `v` changes the tone, not just the level. */
function stroke(kind: 'kick' | 'snare' | 'hat' | 'open' | 'ride' | 'high' | 'low', v: number, b: Break, sampleRate: number, rng: Rng): Stereo {
  const off = 1 + 0.03 * (rng() - 0.5);
  if (kind === 'kick') {
    const sound = stereo(0.36, sampleRate);
    const tone = b.kickTone * off;
    let phase = 0;
    let shell = 0;
    for (let i = 0; i < sound.left.length; i++) {
      const t = i / sampleRate;
      phase += (tone * (1 + 0.9 * decay(t, 0.008) + 0.2 * decay(t, 0.05))) / sampleRate;
      shell += (tone * 2.35) / sampleRate;
      const y = Math.sin(TAU * phase) * decay(t, 0.075) * 1.2 + (t < 0.2 ? 0.3 * Math.sin(TAU * shell) * decay(t, 0.03) : 0);
      sound.left[i] = y;
      sound.right[i] = y;
    }
    const beater = stereo(0.06, sampleRate);
    noise(beater, rng);
    filter(beater, sampleRate, 'bandpass', 1500 + 1800 * v, 0.6);
    shape(beater, sampleRate, (t) => decay(t, 0.006) * (0.3 + v * 0.8));
    mixInto(sound, beater);
    // The batter head: a papery thud that a sine alone never has.
    const thud = stereo(0.12, sampleRate);
    noise(thud, rng);
    filter(thud, sampleRate, 'bandpass', 330, 0.7);
    shape(thud, sampleRate, (t) => decay(t, 0.022) * 0.9);
    mixInto(sound, thud);
    return sound;
  }
  if (kind === 'snare') {
    const tail = b.wires * (0.45 + 0.65 * v) * (0.92 + rng() * 0.16);
    const sound = stereo(Math.min(0.5, tail * 5 + 0.05), sampleRate);
    noise(sound, rng);
    filter(sound, sampleRate, 'highpass', 900 + 500 * (1 - v));
    filter(sound, sampleRate, 'lowpass', 3500 + 8500 * v);
    eq(sound, sampleRate, { type: 'peak', frequency: b.snareTone * 11, gainDb: 5, q: 0.9 });
    // Wires rattle a moment after the stick lands.
    shape(sound, sampleRate, (t) => 0.75 * decay(t, tail) * Math.min(1, 0.4 + t / 0.004) + v * 1.1 * decay(t, 0.007));
    const tone = b.snareTone * off;
    const skin = stereo(0.25, sampleRate);
    for (const [ratio, level, tau] of [[1, 1, 0.055], [1.59, 0.55, 0.035], [2.14, 0.4, 0.028], [2.92, 0.25, 0.018]]) {
      const start = rng() * 0.4;
      const end = Math.min(skin.left.length, Math.round(tau * 7 * sampleRate));
      for (let i = 0; i < end; i++) {
        const t = i / sampleRate;
        const y = Math.sin(TAU * (tone * ratio * (t + 0.004 * (1 - decay(t, 0.01))) + start)) * level * decay(t, tau);
        skin.left[i] += y;
        skin.right[i] += y;
      }
    }
    mixInto(sound, skin, 0.42 + 0.35 * v);
    return sound;
  }
  if (kind === 'high' || kind === 'low') {
    const tone = (kind === 'high' ? 345 : 232) * off;
    const sound = stereo(0.22, sampleRate);
    for (const [ratio, level, tau] of [[1, 1, 0.06], [1.5, 0.35, 0.03], [2.3, 0.2, 0.015]]) {
      osc(sound, sampleRate, tone * ratio, { wave: 'sine', gainLeft: level * 0.8, gainRight: level * 0.5, bend: (t) => 1 + 0.12 * decay(t, 0.01) });
      if (ratio === 1) shape(sound, sampleRate, (t) => decay(t, tau * 0.6));
    }
    const slap = stereo(0.04, sampleRate);
    noise(slap, rng, 0.9 * v);
    filter(slap, sampleRate, 'bandpass', 2400, 0.7);
    shape(slap, sampleRate, (t) => decay(t, 0.005));
    mixInto(sound, slap);
    shape(sound, sampleRate, (t) => decay(t, 0.05));
    return sound;
  }
  const tail = kind === 'hat' ? 0.022 + 0.026 * v : kind === 'open' ? 0.09 : 0.2;
  const sound = stereo(Math.min(0.7, tail * 4), sampleRate);
  noise(sound, rng, kind === 'ride' ? 0.55 : 0.9);
  const base = (kind === 'ride' ? 1330 : 2100) * off;
  for (const ratio of [1, 1.483, 1.932, 2.546, 3.21]) {
    osc(sound, sampleRate, base * ratio, { wave: 'square', gainLeft: 0.17, gainRight: 0.12, phase: rng() });
  }
  filter(sound, sampleRate, 'highpass', kind === 'ride' ? 4300 : 6200, 0.7, 4);
  filter(sound, sampleRate, 'lowpass', 8000 + 5000 * v);
  shape(sound, sampleRate, (t) => 0.55 * decay(t, tail) + (0.4 + 0.5 * v) * decay(t, 0.008));
  return sound;
}

/** Levels and side of each part of the kit, as one pair of microphones hears it. */
const MIC = { kick: 0.72, snare: 1.12, hat: 0.85, open: 0.65, ride: 0.6, high: 0.5, low: 0.6 };

/** The whole break as recorded: played, roomed, squashed and sampled. */
function recordBreak(id: BreakId, sampleRate: number): Stereo {
  const b: Break = BREAKS[id];
  const rng = createDrummer(id);
  const frames = Math.round(LOOP_STEP * LOOP_STEPS * sampleRate);
  const dry: Stereo = { left: new Float32Array(frames), right: new Float32Array(frames) };
  const put = (sound: Stereo, at: number, gain: number, pan: number): void => {
    const start = Math.round(at * sampleRate);
    // Tails run round the end of the loop, so slice one has bleed too.
    for (let i = 0; i < sound.left.length; i++) {
      const k = (start + i) % frames;
      dry.left[k] += sound.left[i] * gain * (1 - pan);
      dry.right[k] += sound.right[i] * gain * (1 + pan);
    }
  };
  for (const kind of ['kick', 'snare', 'hat', 'open', 'ride', 'hand'] as const) {
    [...steps(b[kind])].forEach((mark, step) => {
      if (mark === '.') return;
      const low = mark >= 'a';
      const written = low ? 0.4 + 0.15 * (mark.charCodeAt(0) - 97) : Number(mark) / 9;
      const v = clamp(written * (0.93 + rng() * 0.12), 0, 1);
      // Backbeats sit where they are; everything between them leans back.
      const late = step % 4 === 0 ? rng() * 0.002 : (step % 2 ? b.drag * LOOP_STEP : 0) + rng() * 0.006;
      const part = kind === 'hand' ? (low ? 'low' : 'high') : kind;
      const pan = { kick: 0, snare: 0.04, hat: 0.16, open: 0.16, ride: -0.18, high: -0.25, low: 0.2 }[part];
      put(stroke(part, v, b, sampleRate, rng), step * LOOP_STEP + late, MIC[part] * v ** 1.35, pan);
    });
  }
  // The end of the loop goes through the room first, so the lap that counts
  // starts with its tail.
  const room = new Reverb({ seconds: b.room, damp: 6500, size: 0.45, predelay: 0.003, lowCut: 160 }, sampleRate);
  let wet: Stereo = dry;
  for (const from of [Math.max(0, frames - Math.round(b.room * sampleRate)), 0]) {
    wet = { left: dry.left.slice(), right: dry.right.slice() };
    for (let at = from; at < frames; at += 256) {
      const n = Math.min(256, frames - at);
      room.process(wet.left.subarray(at, at + n), wet.right.subarray(at, at + n), n);
    }
  }
  mixInto(dry, wet, b.wet * 2);
  // A fast compressor pulls the ghosts and the room up between the hits.
  let level = 0;
  for (let lap = 0; lap < 2; lap++) {
    for (let i = 0; i < frames; i++) {
      const peak = Math.max(Math.abs(dry.left[i]), Math.abs(dry.right[i]));
      level += (peak - level) * (peak > level ? 0.004 : 0.00025) * (44100 / sampleRate);
      if (lap === 0) continue;
      const g = 1 / (0.22 + level * 1.7);
      dry.left[i] *= g;
      dry.right[i] *= g;
    }
  }
  // Driven by its average, not its peaks, so the tape rounds off every hit.
  let power = 0;
  for (let i = 0; i < frames; i++) power += dry.left[i] ** 2;
  drive(dry, (b.crunch * 0.26) / Math.sqrt(power / frames + 1e-9), 0.12);
  // An old sampler: 24 kHz steps let a little of the grit fold back.
  const hold = sampleRate / 24000;
  if (hold > 1) {
    for (const x of [dry.left, dry.right]) {
      let next = 0;
      let kept = 0;
      for (let i = 0; i < frames; i++) {
        if (i >= next) {
          kept = Math.round(x[i] * 1024) / 1024;
          next += hold;
        }
        x[i] = lerp(x[i], kept, 0.3);
      }
    }
  }
  eq(dry, sampleRate, { type: 'peak', frequency: 320, gainDb: -2.5, q: 0.8 }, { type: 'peak', frequency: 3200, gainDb: 3, q: 0.7 });
  return normalize(dry);
}

/** The same drummer every time: a break is a recording, not a performance. */
const createDrummer = (id: string): Rng => {
  let state = 0;
  for (const c of id) state = (state * 31 + c.charCodeAt(0)) | 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return next as Rng;
};

/** Recordings are pure functions of their key, so keeping a few is safe. */
const recordings = new Map<string, Stereo>();
function recording(id: BreakId, sampleRate: number): Stereo {
  const key = `${id} ${sampleRate}`;
  const sound = recordings.get(key) ?? recordBreak(id, sampleRate);
  recordings.delete(key);
  recordings.set(key, sound);
  if (recordings.size > 8) recordings.delete(recordings.keys().next().value as string);
  return sound;
}

export interface SliceArgs {
  brk: BreakId;
  /** First 16th in the break, and how many. */
  step: number;
  length: number;
  bpm: number;
  /** Semitones on top of the speed-up to tempo. */
  pitch?: number;
  reverse?: boolean;
  /** Old time-stretch: short grains, each played twice. */
  stretch?: boolean;
  /** High-pass in Hz, for a second break laid over the first. */
  thin?: number;
}

export const slice = defineInstrument<SliceArgs>('jungle.slice', (args, { sampleRate }) => {
  const { brk, step, length, bpm, pitch = 0, reverse = false, stretch = false, thin } = args;
  const loop = recording(brk, sampleRate);
  const frames = loop.left.length;
  const rate = (bpm / LOOP_BPM) * 2 ** (pitch / 12);
  const seconds = (length * 60) / bpm / 4;
  const sound = stereo(seconds + 0.012, sampleRate);
  const start = (step / LOOP_STEPS) * frames;
  const span = (length / LOOP_STEPS) * frames;
  const read = (x: Float32Array, at: number): number => {
    const i = Math.floor(at);
    const u = at - i;
    return x[i % frames] * (1 - u) + x[(i + 1) % frames] * u;
  };
  const grain = Math.round(0.034 * sampleRate);
  for (const [from, to] of [[loop.left, sound.left], [loop.right, sound.right]]) {
    for (let i = 0; i < to.length; i++) {
      let at = i * rate;
      let level = 1;
      if (stretch) {
        // Grains step through the source at half speed but keep their pitch.
        const g = Math.floor(i / grain);
        const inside = i % grain;
        at = g * grain * 0.5 * rate + inside * rate;
        const edge = grain * 0.08;
        level = Math.min(1, inside / edge, (grain - inside) / edge);
        if (g === 0 && inside < edge) level = 1;
      }
      if (reverse) at = Math.max(0, seconds * sampleRate * rate - at);
      // Pitched up, a slice runs out early; its room rings on a little.
      if (at > span * 1.02) level *= Math.exp(-(at - span) / (0.02 * sampleRate));
      to[i] = read(from, start + at) * level;
    }
  }
  if (thin) filter(sound, sampleRate, 'highpass', thin, 0.7, 4);
  fadeEnds(sound, sampleRate, reverse ? 0.01 : 0.0008, 0.009);
  return sound;
});

// ---------------------------------------------------------------- chops

/**
 * A bar of edits. Each word is `source:length`, both in 16ths, played one
 * after the other. Endings: `*3` retriggers, `+2` or `-5` semitones, `r`
 * backwards, `s` stretched, `!` louder.
 */
const CUTS: readonly (readonly [string, string])[] = [
  ['0:4 4:4 8:4 12:4', '16:4 20:4 24:4 28:4'],
  ['0:4 4:4 10:2 0:2 12:4', '16:4 20:4 24:2 4:2 28:4'],
  ['0:2 0:2 4:4 8:2 10:2 12:4', '16:4 20:3 7:1 0:2 10:2 4:2 30:2'],
  ['0:4 4:2 6:2 10:2 7:1 7:1 12:4', '0:2 18:2 20:4 26:2 4:2 28:2 4:2'],
  ['0:3 0:3 4:2 8:2 10:2 12:4', '16:4 4:3 4:3 0:2 12:4'],
  ['0:4 4:4 4:2-3 10:2 12:4', '16:2 0:2 20:4 24:2 7:2 4:2 4:2+2'],
  ['0:4 20:4 26:2 0:1 0:1 28:4', '0:4 4:2 22:2 10:2 10:2 12:2 6:2'],
  ['0:4 4:4 12:2r 0:2 12:4', '16:4 20:4 0:2 0:2 4:2 12:2r'],
];

/** Last bars: the louder the turn, the bigger the drop back into the break. */
const FILLS: readonly string[] = [
  '0:4 4:4 4:2*2 4:2*3 4:4*8',
  '0:4 4:4 12:4r 4:1 4:1-1 4:1-2 4:1-3',
  '16:4 4:2 4:2-2 4:2-4 4:2-6 4:4-9s',
  '0:4 4:4s 4:4s-3 28:4r',
  '0:2*2 4:2 0:2*2 4:2 0:2 4:2*4 12:4*6+3',
  '0:3 4:3 0:2 4:3 0:3 4:2*3+2',
  '0:4 4:4 0:2 4:1 4:1 0:2 4:1 4:1+4',
  '0:2 4:2*4 0:2 4:2*3 12:8s-5',
];

interface Slice {
  at: number;
  step: number;
  length: number;
  pitch: number;
  hits: number;
  reverse: boolean;
  stretch: boolean;
}

function parseCut(script: string): Slice[] {
  let at = 0;
  return script.split(' ').map((word) => {
    const [, step, length, mods] = /^(\d+):(\d+)(.*)$/.exec(word) as RegExpExecArray;
    const item: Slice = {
      at, step: Number(step), length: Number(length), pitch: Number(/[+-]\d+/.exec(mods)?.[0] ?? 0),
      hits: Number(/\*(\d+)/.exec(mods)?.[1] ?? 1), reverse: mods.includes('r'), stretch: mods.includes('s'),
    };
    at += item.length;
    return item;
  });
}

export interface CutOptions {
  brk: BreakId;
  gain?: number;
  pitch?: number;
  /** Level of the clean kick and snare laid under the break. */
  weight?: number;
  thin?: number;
  reverb?: number;
  echo?: number;
  pan?: number;
}

/** Play one bar of chops, with weight under the kicks and backbeats it finds. */
export function playCut(s: SectionWriter, bar: number, script: string, options: CutOptions): void {
  const { brk, gain = 1, pitch = 0, weight = 0.6, thin, reverb = 0.02, echo = 0, pan = 0 } = options;
  const kicks = steps(BREAKS[brk].kick);
  const snares = steps(BREAKS[brk].snare);
  const bpm = Math.round(s.bpm);
  for (const cut of parseCut(script)) {
    const each = cut.length / cut.hits;
    for (let hit = 0; hit < cut.hits; hit++) {
      const at = cut.at + hit * each;
      const time = s.start + bar * s.bar + at * s.step;
      const rise = cut.hits > 2 ? lerp(0.55, 1, hit / (cut.hits - 1)) : 1;
      s.play(slice, {
        brk, step: cut.step, length: Math.max(1, Math.ceil(each)), bpm, pitch: pitch + cut.pitch + (cut.hits > 5 ? Math.floor(hit / 2) : 0),
        ...(cut.reverse && { reverse: true }), ...(cut.stretch && { stretch: true }), ...(thin && { thin }),
      }, time, {
        bus: 'drums', gain: gain * rise * (0.95 + 0.1 * s.rng()), pan, reverb, echo: cut.stretch || cut.hits > 2 ? Math.max(echo, 0.12) : echo,
        until: time + each * s.step + 0.004,
      });
      if (weight === 0 || cut.reverse || cut.stretch) continue;
      for (let k = 0; k < each; k++) {
        const foot = Number(kicks[(cut.step + k) % LOOP_STEPS]) || 0;
        const hand = Number(snares[(cut.step + k) % LOOP_STEPS]) || 0;
        const when = time + k * s.step;
        if (foot > 5) s.play(kick, { tone: 52, punch: 60, snap: 160, hold: 0.028, decay: 0.06, click: 0.2 }, when, { gain: weight * (foot / 9), duck: foot > 7 ? 0.9 : 0.6 });
        if (hand > 7) s.play(snare, { tone: 200, decay: 0.075, body: 0.9, bright: 1500 }, when, { gain: weight * 0.42 * rise, reverb: 0.08, duck: 0 });
      }
    }
  }
}

// ---------------------------------------------------------------- sounds

interface DubArgs {
  note: number;
  dur: number;
  /** Upper harmonics: what a phone plays of it. */
  growl?: number;
  from?: number;
}

/** Sound-system bass: a long sine, an octave of warmth and a soft knock. */
const dub = defineInstrument<DubArgs>('jungle.dub', ({ note, dur, growl = 0.5, from }, { sampleRate }) => {
  const f = hz(note);
  const slide = from === undefined ? 0 : (from - note) / 12;
  const bend = (t: number): number => 2 ** (slide * decay(t, 0.03) + 0.7 * decay(t, 0.012));
  const make = (): Stereo => {
    const left = new Float32Array(Math.round((dur + 0.05) * sampleRate));
    return { left, right: left };
  };
  const low = make();
  osc(low, sampleRate, f, { wave: 'sine', bend });
  drive(low, 1.5, 0.15);
  const warm = make();
  osc(warm, sampleRate, f, { wave: 'saw', bend, phase: 0.5 });
  osc(warm, sampleRate, f * 2.004, { wave: 'square', bend, gainLeft: 0.5 });
  filter(warm, sampleRate, 'lowpass', (t) => 240 + 500 * growl + 900 * growl * decay(t, 0.09), 1.4, 4);
  drive(warm, 2.2);
  filter(warm, sampleRate, 'highpass', 130);
  mixInto(low, warm, 0.2 + 0.45 * growl);
  shape(low, sampleRate, (t) => adsr(t, dur, 0.003, 0.7, 0.55, 0.045));
  fadeEnds(low, sampleRate, 0.001, 0.01);
  return low;
});

interface RaveArgs {
  note: number;
  dur: number;
  /** 0 dark .. 1 bright. */
  tone?: number;
  kind?: 'minor' | 'fifth' | 'hoover';
}

/** A chord sampled off a record once and played up and down the keys. */
const rave = defineInstrument<RaveArgs>('jungle.rave', ({ note, dur, tone = 0.6, kind = 'minor' }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.12, sampleRate);
  if (kind === 'hoover') {
    // Pulse and saws an octave apart, with a slow chorus and a swooping start.
    const bend = (t: number): number => 2 ** ((-5 * decay(t, 0.035) + 0.18 * Math.sin(TAU * 5.2 * t)) / 12);
    for (const [shift, gain] of [[0, 1], [-12, 0.8], [12, 0.45], [7, 0.3]]) {
      stack(sound, sampleRate, hz(note + shift), rng, { wave: shift === -12 ? 'square' : 'saw', voices: 5, detune: 28, width: 0.9, gain, bend });
    }
  } else {
    for (const shift of kind === 'minor' ? [0, 3, 7, 12, 15] : [0, 7, 12, 19]) {
      stack(sound, sampleRate, hz(note + shift), rng, { voices: 3, detune: 13, width: 0.7, gain: 0.7 });
      osc(sound, sampleRate, hz(note + shift), { wave: 'square', phase: rng(), gainLeft: 0.18, gainRight: 0.18 });
    }
  }
  const open = 700 + 3800 * tone;
  filter(sound, sampleRate, 'lowpass', (t) => open * (kind === 'hoover' ? 0.8 : 0.35) + open * 1.6 * decay(t, 0.1), 1.3, 4);
  filter(sound, sampleRate, 'highpass', 190);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.0015, 0.16, kind === 'hoover' ? 0.8 : 0.4, 0.1) * 0.6);
  drive(sound, 1.3, 0.1);
  // Sampled from vinyl: no real top, a bump where the needle likes it.
  filter(sound, sampleRate, 'lowpass', 9500);
  eq(sound, sampleRate, { type: 'peak', frequency: 1500, gainDb: 3, q: 0.8 });
  fadeEnds(sound, sampleRate, 0.0006, 0.02);
  return normalize(sound, 0.85);
});

interface SirenArgs {
  note: number;
  dur: number;
  /** Turns a second, and how many semitones they reach. */
  rate?: number;
  reach?: number;
  kind?: 'wail' | 'steps' | 'fall';
}

/** The box on top of every sound system. Made to be thrown into the echo. */
const siren = defineInstrument<SirenArgs>('jungle.siren', ({ note, dur, rate = 5, reach = 7, kind = 'wail' }, { sampleRate }) => {
  const sound = stereo(dur + 0.03, sampleRate);
  const bend = (t: number): number => {
    const turn = (t * rate) % 1;
    const move = kind === 'wail' ? Math.sin(TAU * t * rate) : kind === 'steps' ? (turn < 0.5 ? 1 : 0) : 1 - 2 * turn;
    return 2 ** ((move * reach * 0.5) / 12);
  };
  osc(sound, sampleRate, hz(note), { wave: 'square', width: 0.4, bend, gainLeft: 0.5, gainRight: 0.5 });
  osc(sound, sampleRate, hz(note) * 1.005, { wave: 'triangle', bend, gainLeft: 0.4, gainRight: 0.6 });
  filter(sound, sampleRate, 'lowpass', 2600, 1.2);
  filter(sound, sampleRate, 'highpass', 350);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.004, 1, 1, 0.03));
  return normalize(sound, 0.7);
});

/** Brass from the dance: three notes a hair apart, blown hard. */
const horn = defineInstrument<{ note: number; dur: number }>('jungle.horn', ({ note, dur }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.06, sampleRate);
  for (const [shift, gain] of [[0, 1], [7, 0.7], [12, 0.6]]) {
    stack(sound, sampleRate, hz(note + shift), rng, { voices: 3, detune: 16, width: 0.6, gain, bend: (t) => 2 ** ((-1.2 * decay(t, 0.025)) / 12) });
  }
  filter(sound, sampleRate, 'lowpass', (t) => 900 + 3600 * Math.min(1, t / 0.03) * (0.5 + 0.5 * decay(t, 0.15)), 1.4, 4);
  eq(sound, sampleRate, { type: 'peak', frequency: 1150, gainDb: 5, q: 1.1 });
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.008, 0.2, 0.65, 0.05));
  drive(sound, 1.6);
  fadeEnds(sound, sampleRate, 0.0005, 0.01);
  return normalize(sound, 0.8);
});

// ---------------------------------------------------------------- the song

/** [16th, length, scale degree]. Two bars. */
type Note = readonly [step: number, length: number, degree: number];

/** Dub bass phrases: the root, a gap, then something to say. */
const BASSLINES: readonly (readonly Note[])[] = [
  [[0, 6, 0], [6, 3, 0], [10, 5, -1], [16, 6, 0], [22, 2, 4], [24, 2, 2], [26, 6, -3]],
  [[0, 3, 0], [3, 3, 0], [6, 6, 2], [14, 2, -1], [16, 8, 0], [26, 2, 4], [28, 4, 3]],
  [[0, 9, 0], [10, 2, 0], [12, 4, 4], [16, 9, 0], [26, 6, -1]],
  [[0, 2, 0], [4, 2, 0], [6, 5, 0], [12, 2, 2], [14, 2, 1], [16, 2, 0], [20, 2, 0], [22, 5, -1], [28, 4, -3]],
  [[0, 13, 0], [16, 6, 0], [22, 3, 2], [25, 7, -1]],
  [[0, 3, 0], [3, 3, 0], [6, 2, 4], [8, 3, 0], [11, 3, -1], [14, 2, 0], [16, 3, 0], [19, 3, 0], [22, 2, 2], [24, 7, -3]],
  [[0, 4, 0], [6, 2, 7], [8, 2, 0], [10, 6, 0], [16, 4, 0], [22, 2, 4], [24, 2, 3], [26, 2, 2], [28, 4, -1]],
];

/** Stab riffs in semitones, as a sampler plays them: call, then answer. */
const RIFFS: readonly (readonly [readonly Note[], readonly Note[]])[] = [
  [[[0, 2, 0], [3, 2, 0], [6, 3, 3], [10, 2, 0], [12, 4, 5]], [[0, 2, 0], [3, 2, 0], [6, 2, 3], [8, 3, 5], [11, 2, 3], [14, 2, -2]]],
  [[[0, 5, 0], [6, 5, 0], [12, 2, 0], [14, 2, 3]], [[0, 5, 5], [6, 2, 5], [8, 2, 3], [10, 5, -2]]],
  [[[2, 2, 0], [5, 2, 0], [8, 2, 3], [11, 2, 0], [14, 2, 5]], [[2, 2, 3], [5, 2, 0], [8, 7, -2]]],
  [[[0, 1, 0], [2, 1, 0], [3, 2, 0], [6, 2, 3], [8, 6, 0]], [[0, 1, -4], [2, 1, -4], [3, 2, -4], [6, 2, -2], [10, 2, -2], [12, 4, 0]]],
  [[[0, 3, 7], [3, 3, 5], [6, 2, 3], [8, 3, 5], [11, 5, 0]], [[0, 3, 7], [3, 3, 5], [6, 2, 3], [8, 3, -2], [11, 5, 0]]],
  [[[0, 2, 0], [4, 2, 0], [7, 2, 0], [10, 2, 3], [12, 2, 5]], [[0, 2, 3], [4, 2, 3], [7, 2, 0], [10, 5, -2]]],
];

/** Tunes for bells and keys: two bars of question, two of answer. */
const TUNES: readonly (readonly [readonly Note[], readonly Note[]])[] = [
  [[[0, 3, 4], [3, 3, 3], [6, 6, 2], [14, 2, 0], [16, 3, 2], [19, 9, 0]], [[0, 3, 4], [3, 3, 3], [6, 6, 4], [14, 2, 6], [16, 12, 4]]],
  [[[4, 2, 0], [6, 2, 2], [8, 4, 4], [14, 2, 3], [16, 6, 4], [22, 6, 2]], [[4, 2, 0], [6, 2, 2], [8, 4, 4], [14, 2, 6], [16, 4, 7], [20, 8, 4]]],
  [[[0, 2, 7], [2, 2, 6], [4, 4, 4], [10, 2, 2], [12, 4, 4], [18, 2, 3], [20, 8, 2]], [[0, 2, 7], [2, 2, 6], [4, 4, 4], [10, 2, 4], [12, 4, 6], [18, 2, 4], [20, 8, 7]]],
  [[[0, 6, 4], [6, 2, 5], [8, 4, 4], [12, 4, 2], [16, 12, 1]], [[0, 6, 4], [6, 2, 5], [8, 4, 6], [12, 4, 7], [16, 12, 8]]],
  [[[2, 1, 0], [3, 2, 0], [6, 2, 2], [8, 3, 1], [11, 5, 0], [18, 1, 0], [19, 2, 0], [22, 2, 4], [24, 7, 2]], [[2, 1, 0], [3, 2, 0], [6, 2, 2], [8, 3, 4], [11, 5, 5], [18, 1, 4], [19, 2, 4], [22, 2, 2], [24, 7, 0]]],
  [[[0, 3, 0], [3, 3, 2], [6, 3, 4], [9, 3, 7], [12, 4, 6], [16, 3, 4], [19, 3, 2], [22, 8, 4]], [[0, 3, 0], [3, 3, 2], [6, 3, 4], [9, 3, 7], [12, 4, 8], [16, 3, 7], [19, 3, 6], [22, 8, 7]]],
];

/** One chord every two bars: jungle moves slowly over fast drums. */
const MOVES: readonly (readonly number[])[] = [
  [0, 0, 5, 6], [0, 5, 3, 4], [0, 6, 5, 6], [0, 3, 0, 4], [5, 6, 0, 0], [0, 2, 5, 4], [0, 0, 3, 5],
];

type SceneId = 'rave' | 'ragga' | 'deep' | 'dark';

interface Part {
  scene: SceneId;
  key: Key;
  move: readonly number[];
  chords: Chord[];
  brk: BreakId;
  top: BreakId;
  /** Tuning of the whole break. */
  tune: number;
  /** Which chop scripts this section works with. */
  cuts: number[];
  fills: number[];
  bass: readonly Note[];
  /** A second bass phrase for the later half of a long section. */
  bassB: readonly Note[];
  riff: Melody;
  tune8: Melody;
  isTheme: boolean;
  variant: number;
  /** Another scene in the same key, for the middle of a long section. */
  alt?: Part;
}

interface JungleSong {
  key: Key;
  parts: Part[];
}

const toNotes = (notes: readonly Note[], bar: number): Melody['notes'] =>
  notes.map(([step, length, degree]) => ({ step: step + bar * 16, length, degree, level: step % 4 === 0 ? 1 : 0.9 }));

/** Call, answer, call, bigger answer. The rhythm stays; an ending moves. */
function writeRiff(rng: Rng, index: number): Melody {
  const [call, answer] = of(RIFFS, index);
  const [, other] = of(RIFFS, index + 1 + rng.int(0, 2));
  const tail = (notes: readonly Note[], by: number): Note[] => notes.map((n, i) => (i === notes.length - 1 ? [n[0], n[1], n[2] + by] : n));
  const bend = rng.pick([2, 3, -2, 5]);
  const bars = [call, answer, call, tail(answer, bend), call, answer, tail(call, rng.pick([3, 5])), other];
  return { bars: 8, notes: bars.flatMap(toNotes) };
}

function writeTune(rng: Rng, index: number): Melody {
  const [call, answer] = of(TUNES, index);
  const lift = rng.pick([0, 0, 2]);
  const moved = (notes: readonly Note[], by: number): Note[] => notes.map(([a, b, c]) => [a, b, c + by]);
  // The last answer walks home.
  const home = answer.map((n, i): Note => (i === answer.length - 1 ? [n[0], n[1], 0] : i === answer.length - 2 ? [n[0], n[1], 1] : n));
  return { bars: 8, notes: [call, answer, moved(call, lift), home].flatMap((notes, i) => toNotes(notes, i * 2)) };
}

/** Chords with a ninth, but a plain seventh where the ninth is a semitone and sour. */
export function richChords(key: Key, move: readonly number[], shape: ChordShape): Chord[] {
  const sour = (degree: number): boolean => degreeNote(key, degree + 1) - degreeNote(key, degree) === 1;
  return voiceLead(move.map((degree) => chord(key, degree, sour(degree) ? 'seventh' : shape)), 55, 76);
}

function writeSong({ rng, workCount }: SongContext): JungleSong {
  const key: Key = { root: 60 + rng.pick([-4, -3, -2, -1, 0, 1, 2, 3]), scale: 'minor' };
  const breaks = rng.shuffle(BREAK_IDS);
  const riffs = rng.shuffle(RIFFS.map((_, i) => i));
  const tunes = rng.shuffle(TUNES.map((_, i) => i));
  const lines = rng.shuffle(BASSLINES);
  const moves = rng.shuffle(MOVES);
  const themeScene: SceneId = rng.pick(['rave', 'rave', 'ragga', 'deep']);
  const others = rng.shuffle((['rave', 'ragga', 'deep', 'dark'] as const).filter((scene) => scene !== themeScene));
  const themeRiff = writeRiff(rng.fork('riff'), riffs[0]);
  const themeTune = writeTune(rng.fork('tune'), tunes[0]);
  let next = 0;
  const parts = Array.from({ length: Math.max(1, workCount) }, (_, i): Part => {
    const own = rng.fork(`part ${i}`);
    const isLast = i === workCount - 1;
    const isTheme = i === 0 || isLast || i % 4 === 3;
    const scene = isTheme ? themeScene : of(others, next++);
    // Home for the theme, a neighbour for the rest, and a lift to finish.
    const partKey = transpose(key, isTheme ? (isLast && workCount > 1 ? 2 : 0) : own.pick([0, 5, -2, 3]));
    const move = isTheme ? moves[0] : of(moves, i);
    const brk = of(breaks, isTheme && i > 0 && !isLast ? i : i % breaks.length);
    const part: Part = {
      scene, key: partKey, move,
      chords: richChords(partKey, move, scene === 'deep' ? 'ninth' : 'seventh'),
      brk,
      top: of(breaks, breaks.indexOf(brk) + own.int(1, breaks.length - 1)),
      tune: own.pick([0, 0, 1, -1, 2]),
      cuts: own.shuffle(CUTS.map((__, k) => k)),
      fills: own.shuffle(FILLS.map((__, k) => k)),
      bass: isTheme ? lines[0] : of(lines, i),
      bassB: of(lines, i + 3),
      riff: isTheme ? themeRiff : writeRiff(own.fork('riff'), of(riffs, i)),
      tune8: isTheme ? themeTune : writeTune(own.fork('tune'), of(tunes, i)),
      isTheme,
      variant: own.int(0, 5),
    };
    const other: SceneId = scene === 'deep' ? 'dark' : own.pick(scene === 'rave' ? ['deep', 'ragga'] : ['deep', 'rave']);
    part.alt = {
      ...part, scene: other, isTheme: false, brk: of(breaks, i + 2), top: brk, bass: of(lines, i + 4),
      riff: writeRiff(own.fork('alt riff'), of(riffs, i + 2)), tune8: writeTune(own.fork('alt tune'), of(tunes, i + 2)),
    };
    return part;
  });
  return { key, parts };
}

// ---------------------------------------------------------------- playing it

/** The chop script of a bar: a two-bar hook, an answer, and a turn at the end. */
function cutFor(part: Part, phrase: number, at: number, bars: number): string {
  const pair = Math.floor(at / 2);
  if (at === bars - 1) return of(FILLS, of(part.fills, phrase));
  // Small turn half way, big one at the end.
  if (at === 3 && bars > 5) return of(CUTS, of(part.cuts, phrase + 3))[1];
  const home = of(part.cuts, phrase);
  const away = of(part.cuts, phrase + 1);
  return of(CUTS, [home, home, away, home][pair % 4])[at % 2];
}

function bassline(s: SectionWriter, bar: number, part: Part, line: readonly Note[], gain: number): void {
  const half = bar % 2;
  const degree = of(part.move, Math.floor(bar / 2));
  const home = degreeNote(part.key, degree);
  const low = fold(home, 29);
  const over = of(part.chords, Math.floor(bar / 2));
  let from: number | undefined;
  for (const [step, length, move] of line) {
    const wanted = low + degreeNote(part.key, degree + move) - home;
    // A bass note a semitone under the chord sours it: go home instead.
    const sour = part.scene === 'deep' && over.notes.some((n) => (n - wanted + 120) % 12 === 1);
    const note = sour ? low : wanted;
    if (Math.floor(step / 16) === half) {
      const dur = length * s.step * 0.94;
      const args = { note: note > 48 ? note - 12 : note, dur };
      if (part.scene === 'dark') {
        s.at(bar, step % 16, reese, { ...args, cutoff: 500, cutoffEnd: length > 4 ? 1300 : 700, detune: 26, drive: 2.4, sub: 1 }, { gain: 0.46 * gain });
      } else {
        s.at(bar, step % 16, dub, { ...args, growl: part.scene === 'deep' ? 0.35 : 0.55, ...(length < 4 && from !== undefined && from !== args.note && { from }) }, { bus: 'bass', gain: 0.58 * gain });
      }
    }
    from = note;
  }
}

function chordsFor(s: SectionWriter, bar: number, part: Part, gain: number): void {
  const { notes } = of(part.chords, Math.floor(bar / 2));
  if (part.scene === 'deep') {
    if (bar % 2 === 0) s.at(bar, 0, pad, { voices: 3, note: notes, dur: s.bar * 2, cutoff: 1500, cutoffEnd: 3200, attack: 0.02 }, { gain: 0.34 * gain, reverb: 0.4 });
    s.pattern(bar, of(['..x..x....x.....', '...x..x.......x.', 'x.....x..x......'], part.variant), fm, { note: notes, dur: s.step * 2, ratio: 1, index: 2.2, decay: 0.3 }, { gain: 0.3 * gain, reverb: 0.25, echo: 0.3 });
  } else if (part.scene === 'ragga') {
    // The skank falls on the off-beats of the half-time dub underneath.
    s.pattern(bar, of(['....x.o.....x.o.', '....x.......x.o.', '..o.x.....o.x...'], part.variant), organ, { note: notes, dur: s.step * 0.9, percussion: 0.8, drive: 1.8 }, { gain: 0.34 * gain, reverb: 0.15, echo: bar % 4 === 3 ? 0.55 : 0.16 });
    if (bar % 2 === 0) s.at(bar, 0, pad, { voices: 3, note: notes, dur: s.bar * 2, cutoff: 1100 }, { gain: 0.14 * gain, reverb: 0.3 });
  } else if (part.scene === 'dark') {
    const { root } = of(part.chords, Math.floor(bar / 2));
    if (bar % 2 === 0) s.at(bar, 0, pad, { voices: 3, note: [fold(root, 55), fold(root, 55) + 7, fold(root, 55) + 14], dur: s.bar * 2, cutoff: 900, cutoffEnd: 2600 }, { gain: 0.24 * gain, reverb: 0.4 });
  } else if (bar % 2 === 0) {
    // The riff is one chord slid about, so what lies under it stays put.
    const root = fold(part.key.root, 55);
    s.at(bar, 0, pad, { voices: 3, note: [root, root + 7, root + 10, root + 15], dur: s.bar * 2, cutoff: 1300, cutoffEnd: 2800, attack: 0.02 }, { gain: 0.24 * gain, reverb: 0.45 });
  }
}

/** Stab riff, or the tune, or horns: whatever the scene shouts with. */
function hook(s: SectionWriter, bar: number, part: Part, gain: number, big: boolean, at = bar): void {
  if (part.scene === 'rave' || part.scene === 'dark') {
    const kind = part.scene === 'dark' ? 'hoover' : 'minor';
    const root = fold(part.key.root, kind === 'hoover' ? 50 : 55);
    for (const { step, length, degree, level } of melodyBar(part.riff, at)) {
      s.at(bar, step, rave, { note: root + degree, dur: length * s.step * 0.85, kind, tone: big ? 0.9 : 0.62 }, { gain: 0.36 * gain * level, reverb: 0.16, echo: step >= 10 ? 0.28 : 0.08 });
    }
    if (big && kind === 'minor') {
      for (const { step, length, degree } of melodyBar(part.riff, at)) s.at(bar, step, piano, { note: [root + 12 + degree, root + 15 + degree, root + 19 + degree], dur: length * s.step, octave: 0.5 }, { gain: 0.3 * gain, reverb: 0.2 });
    }
    return;
  }
  const over = of(part.chords, Math.floor(at / 2));
  if (part.scene === 'ragga') {
    const root = fold(part.key.root, 58);
    if (at % 8 < 4) {
      for (const { step, length, degree, level } of melodyBar(part.riff, at)) {
        s.at(bar, step, horn, { note: root + degree, dur: length * s.step * 0.8 }, { gain: 0.42 * gain * level, reverb: 0.2, echo: step >= 10 ? 0.35 : 0.08 });
      }
      return;
    }
  }
  for (const note of melodyBar(part.tune8, at)) {
    const pitch = fold(noteOver(part.key, note, over), 67) + (note.degree >= 7 ? 12 : 0);
    s.at(bar, note.step, fm, { note: pitch, dur: note.length * s.step + 0.1, ratio: 2, index: 1.5, indexEnd: 0.2, decay: 0.4 }, { gain: 0.36 * gain * note.level, reverb: 0.3, echo: 0.3 });
    if (big) s.at(bar, note.step, stab, { note: [pitch - 12, pitch], dur: note.length * s.step * 0.8, cutoff: 1200, env: 4200, sustain: 0.5 }, { gain: 0.3 * gain, reverb: 0.2 });
  }
}

/** Sirens belong to turns, not to every bar. */
function throwSiren(s: SectionWriter, bar: number, step: number, part: Part, gain: number): void {
  const kind = of(['wail', 'steps', 'fall'] as const, part.variant + bar);
  s.at(bar, step, siren, { note: fold(part.key.root, 74), dur: s.beat * 1.5, kind, rate: of([4, 7, 5.5], part.variant), reach: of([7, 5, 12], bar) }, { gain: 0.2 * gain, pan: 0.2, reverb: 0.25, echo: 0.7 });
}

function writeWork(s: SectionWriter, main: Part): void {
  const { section } = s;
  const full = section.isLastWork && s.workCount > 1;
  const phrases = s.phrases();
  dropHit(s, full ? 1.1 : 0.95, { tone: 44, bright: 0.5 });
  s.echo({ beats: 0.75, feedback: 0.5 });
  const playBar = (phrase: Phrase, bar: number): void => {
    const at = bar - phrase.bar;
    const { role, index } = phrase;
    const away = phrases.length >= 7 && index % 8 >= 4 && index % 8 < 7 && !phrase.isLast;
    const part = away && main.alt ? main.alt : main;
    const last = at === phrase.bars - 1;
    // A strip phrase opens on the bass alone with a thin break, then slams.
    const hole = role === 'strip' && at < 4;
    const brk = index % 4 === 2 ? part.top : part.brk;
    playCut(s, bar, last && phrase.isLast ? of(CUTS, of(part.cuts, 1))[1] : cutFor(part, index, at, phrase.bars), {
      brk, pitch: part.tune, gain: hole ? 0.75 : 1.15, weight: hole ? 0 : 0.5, ...(hole && { thin: 900 }),
    });
    if (!hole && (role !== 'main' || at >= 4 || full)) {
      playCut(s, bar, of(CUTS[0], bar), { brk: part.top, pitch: part.tune + 3, gain: 0.42, weight: 0, thin: 3200, pan: 0.15 });
    }
    s.pattern(bar, '7353735373537353', perc, { kind: 'shaker', take: bar % 3 }, { gain: 0.12, pan: -0.35, human: 0.3 });
    if (role === 'peak' || full) s.pattern(bar, 'x...x...x...x...', cymbal, { decay: 0.25, ping: 0.8, bright: 4800 }, { gain: 0.16, pan: 0.25 });
    if (part.scene === 'ragga') s.pattern(bar, '...x..x....x..x.', perc, { kind: 'rim' }, { gain: 0.13, pan: 0.4, echo: 0.1 });
    bassline(s, bar, part, index % 4 >= 2 ? part.bassB : part.bass, 1);
    chordsFor(s, bar, part, 1);
    // The theme sings from the first bar; elsewhere the drums get four alone.
    const sings = part.isTheme || full ? role !== 'add' || at >= 4 : role !== 'main' || at >= 2;
    if (sings) hook(s, bar, part, hole ? 0.85 : 1, full || role === 'peak');
    if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.7 }, { bus: 'fx', gain: 0.32, reverb: 0.15 });
    if (hole && at === 3) s.endAt(riser, { dur: s.bar, curve: 3 }, s.time(bar + 1), { gain: 0.18 });
    if ((at === 3 && index % 2 === 0 && part.scene !== 'deep') || (last && part.scene === 'ragga')) throwSiren(s, bar, 8, part, 1);
  };
  for (const phrase of phrases) for (let bar = phrase.bar; bar < phrase.bar + phrase.bars; bar++) playBar(phrase, bar);
}

/** Counted back from the drop, so the last chord leads into the first. */
const backFrom = (s: SectionWriter, bar: number): number => bar - s.bars + 800;

/** A breakdown: the break heard from the street, dub chords and an echo. */
function dubBar(s: SectionWriter, bar: number, at: number, part: Part, level: number): void {
  playCut(s, bar, of(CUTS[0], at), { brk: part.top, gain: 0.3 * level, weight: 0, pitch: part.tune, thin: 500, reverb: 0.1 });
  s.pattern(bar, bar % 2 ? 'x.........o.....' : 'x...............', kick, { lowpass: 190, click: 0 }, { gain: 0.42 * level, duck: 0.6 });
  s.at(bar, 8, perc, { kind: 'rim' }, { gain: 0.2 * level, reverb: 0.4, echo: 0.5 });
  const over = of(part.chords, Math.floor(at / 2));
  if (at % 2 === 0 || bar === 0) s.at(bar, 0, pad, { voices: 3, note: over.notes, dur: s.bar * (at % 2 === 0 ? 2 : 1), cutoff: 1500, cutoffEnd: 2300 }, { gain: 0.32 * level, reverb: 0.5 });
  s.at(bar, 0, dub, { note: fold(over.root, 29), dur: s.step * 11, growl: 0.3 }, { bus: 'bass', gain: 0.4 * level });
}

function writeRest(s: SectionWriter, part: Part): void {
  const length = s.section.beats / 4;
  const build = Math.min(s.bars >= 12 ? 4 : 2, Math.max(1, Math.floor(s.bars / 2)));
  const from = s.bars - build;
  s.echo({ beats: 0.75, feedback: 0.55 });
  s.play(cymbal, { decay: 0.9 }, s.start, { bus: 'fx', gain: 0.22, reverb: 0.3 });
  throwSiren(s, 0, 4, part, 0.9);
  for (let bar = 0; bar < s.bars; bar++) {
    const at = backFrom(s, bar);
    if (bar < from) dubBar(s, bar, at, part, 1);
    else {
      const over = of(part.chords, Math.floor(at / 2));
      if (at % 2 === 0 || bar === from) s.at(bar, 0, pad, { voices: 3, note: over.notes, dur: s.bar * (at % 2 === 0 ? 2 : 1), cutoff: 1500, cutoffEnd: 5000 }, { gain: 0.3, reverb: 0.4 });
      // The break comes back thin and trips over itself, faster and faster.
      const u = (bar - from + 1) / build;
      const cut = u === 1 ? '4:4*4 4:4*4 4:4*8 4:4' : u > 0.5 ? '0:4 4:4*2 0:4 4:4*4' : '0:4 4:4 8:4 12:4';
      playCut(s, bar, cut, { brk: part.brk, gain: lerp(0.32, 0.5, u), weight: 0, pitch: part.tune, thin: 350, reverb: 0.12 });
    }
    if (bar >= 1) hook(s, bar, { ...part, scene: part.scene === 'rave' && bar < from ? 'deep' : part.scene }, bar < from ? 0.5 : 0.36, false, at);
  }
  s.automate('music', 'lowpass', [[0, 5000], [from, 1600], [length - 0.4, 11000]]);
  s.automate('music', 'highpass', [[from, 60], [length - 0.25, 700]]);
  s.automate('master', 'gain', [[0, 1], [from, 0.95], [length - 0.5, 0.85]]);
  s.endAt(riser, { dur: build * s.bar - s.beat, note: part.key.root }, s.end - s.beat, { gain: 0.26, reverb: 0.2 });
  s.air(length >= 2 ? 1 : 0.5);
}

function writeWarmup(s: SectionWriter, part: Part): void {
  const leads = s.next?.kind === 'work';
  const length = s.section.beats / 4;
  const build = leads ? Math.min(4, Math.floor(s.bars / 2)) : 0;
  s.echo({ beats: 0.75, feedback: 0.5 });
  for (let bar = 0; bar < s.bars; bar++) {
    const at = leads ? backFrom(s, bar) : bar;
    const grown = Math.floor(bar / 4) * 4 / Math.max(4, s.bars - build);
    const building = leads && bar >= s.bars - build;
    if (building) {
      const u = (bar - (s.bars - build) + 1) / build;
      const over = of(part.chords, Math.floor(at / 2));
      if (at % 2 === 0) s.at(bar, 0, pad, { voices: 3, note: over.notes, dur: s.bar * 2, cutoff: 1500, cutoffEnd: 5000 }, { gain: 0.3, reverb: 0.4 });
      playCut(s, bar, u === 1 ? '4:4*4 4:4*4 4:4*8 4:4' : u > 0.5 ? '0:4 4:4*2 0:4 4:4*4' : '0:4 4:4 8:4 12:4', { brk: part.brk, gain: lerp(0.35, 0.5, u), weight: 0, thin: 350, reverb: 0.12 });
      hook(s, bar, part, 0.36, false, at);
      continue;
    }
    if (grown < 0.2) dubBar(s, bar, at, part, 1);
    else {
      const calm = { ...part, scene: part.scene === 'rave' ? 'deep' as const : part.scene };
      playCut(s, bar, bar % 8 === 7 ? of(FILLS, of(part.fills, bar >> 3)) : of(CUTS, bar % 8 < 4 ? 0 : part.cuts[0])[bar % 2], { brk: part.brk, pitch: part.tune, gain: 0.7, weight: grown > 0.4 ? 0.5 : 0.2 });
      bassline(s, bar, calm, part.bass, grown > 0.4 ? 0.9 : 0.6);
      chordsFor(s, bar, calm, 0.8);
      if (grown > 0.55 || bar % 8 >= 6) hook(s, bar, calm, 0.6, false);
    }
    if (bar % 8 === 3) throwSiren(s, bar, 8, part, 0.8);
  }
  s.automate('music', 'lowpass', [[0, 900], [length * 0.5, 6000], [length - build, 9000], ...(leads ? [[length - build + 0.1, 1500] as const, [length, 11000] as const] : [])]);
  s.automate('drums', 'lowpass', [[0, 1200], [length * 0.3, 9000], [length * 0.5, 16000]]);
  s.automate('master', 'gain', [[0, 0.6], [length * 0.7, 0.72], [Math.max(length * 0.7, length - build), 0.75], [length, leads ? 0.7 : 0.8]]);
  if (leads) {
    s.endAt(riser, { dur: build * s.bar - s.beat, note: part.key.root }, s.end - s.beat, { gain: 0.26, reverb: 0.2 });
    s.air(1);
  }
}

function writeCooldown(s: SectionWriter, part: Part): void {
  const length = s.section.beats / 4;
  const calm = { ...part, scene: 'deep' as const };
  s.echo({ beats: 0.75, feedback: 0.55 });
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.25, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.75) dubBar(s, bar, bar, calm, 1.1 - u * 0.6);
    else if (bar % 2 === 0) s.at(bar, 0, pad, { voices: 3, note: of(part.chords, bar >> 1).notes, dur: s.bar * 2, cutoff: 1300 }, { gain: 0.32, reverb: 0.5 });
    if (bar % 16 < 8) hook(s, bar, calm, 0.6 - u * 0.2, false);
  }
  s.automate('music', 'lowpass', [[0, 6000], [length, 1100]]);
  s.automate('drums', 'lowpass', [[0, 8000], [length * 0.8, 700]]);
  s.automate('master', 'gain', [[0, 0.7], [length * 0.6, 0.5], [length, 0]]);
}

export const jungle: Style<JungleSong> = {
  id: 'jungle',
  name: 'Jungle',
  description: 'Chopped breaks, dub bass, rave stabs and sirens',
  bpm: { min: 160, ideal: 166, max: 170 },
  mix: {
    buses: {
      kick: { gain: 0.9 },
      drums: { gain: 1.05, drive: 0, duck: 0 },
      bass: { gain: 0.9, duck: 0.6, duckBeats: 0.5 },
      music: { gain: 0.74, duck: 0.45, duckBeats: 0.6 },
    },
    reverb: { seconds: 1.6, damp: 4200 },
    echo: { beats: 0.75, feedback: 0.5, lowCut: 500, highCut: 3200 },
    glue: 0.55,
    level: -6.5,
    push: 0.5,
  },
  song: writeSong,
  compose(s, song) {
    const { section, nextWork } = s;
    const number = section.kind === 'work' ? section.workNumber : nextWork ? nextWork.workNumber : s.workCount;
    const part = song.parts[Math.max(0, number - 1)];
    if (section.kind === 'work') writeWork(s, part);
    else if (section.kind === 'warmup') writeWarmup(s, part);
    else if (section.kind === 'cooldown') writeCooldown(s, song.parts[0]);
    else writeRest(s, part);
  },
};

