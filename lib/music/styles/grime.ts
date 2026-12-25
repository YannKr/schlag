/**
 * Grime: 140, cold and mostly empty, so the few things in it hit hard.
 *
 * The tune is a square wave or a plucked string in a minor or five-note
 * scale; the bass is a hollow square or an 808 that slides; the clap sits on
 * the half. Every eight bars the beat switches to its other side, the way an
 * MC trades eights, and there is always room left for a voice on top.
 */

import {
  TAU, adsr, clamp, decay, drive, eq, fadeEnds, filter, hz, lerp, mixInto, noise, normalize, osc, shape, stack, stereo,
} from '../dsp';
import { clap, cymbal, hat, kick, pad, perc, snare, sub, tom } from '../instruments';
import { defineInstrument } from '../render';
import {
  buildUp, degreeNote, develop, dropHit, fold, melodyBar, transpose,
  type Key, type Melody, type MelodyNote, type Phrase, type SectionWriter, type SongContext, type Style,
} from '../style';

// ---------------------------------------------------------------- sounds

interface IceArgs {
  note: number;
  dur: number;
  /** Seconds it takes to die away. */
  ring?: number;
  /** Hz: where the filter rests. */
  open?: number;
  from?: number;
}

/** Icy pulse lead: two thin pulses drifting apart, no bottom at all. */
const ice = defineInstrument<IceArgs>('grime.ice', ({ note, dur, ring = 0.22, open = 2600, from }, { sampleRate }) => {
  const sound = stereo(dur + 0.09, sampleRate);
  const bend = from === undefined ? undefined : (t: number): number => 2 ** (((from - note) / 12) * Math.exp(-t / 0.028));
  // A saw minus a late copy of itself is a narrow pulse.
  for (const [cents, late, side] of [[-7, 0.27, 0.95], [7, 0.34, 0.05]]) {
    const f = hz(note) * 2 ** (cents / 1200);
    osc(sound, sampleRate, f, { gainLeft: side, gainRight: 1 - side, bend });
    osc(sound, sampleRate, f, { gainLeft: -side, gainRight: side - 1, phase: late, bend });
  }
  osc(sound, sampleRate, hz(note + 12), { wave: 'square', gainLeft: 0.16, gainRight: 0.16, bend });
  filter(sound, sampleRate, 'lowpass', (t) => open + 5200 * decay(t, 0.05), 1.6, 4);
  filter(sound, sampleRate, 'highpass', 260);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.0012, ring, 0.22, 0.09));
  drive(sound, 1.5);
  fadeEnds(sound, sampleRate, 0.0005, 0.01);
  return sound;
});

interface PluckArgs {
  note: number;
  dur: number;
  /** 0 soft nylon .. 1 hard silk string. */
  hard?: number;
}

/** A long-necked string, plucked hard near the bridge, that bends as it dies. */
const koto = defineInstrument<PluckArgs>('grime.koto', ({ note, dur, hard = 0.8 }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.16, sampleRate);
  const { left, right } = sound;
  const f = hz(note);
  for (let k = 1; k <= 22; k++) {
    const fk = f * k * Math.sqrt(1 + 0.00012 * k * k);
    if (fk > 11000) break;
    const level = (Math.abs(Math.sin(Math.PI * k * 0.13)) * 1.7) / k ** (1.25 - 0.5 * hard);
    const tau = 0.5 / (1 + 0.2 * k);
    const pan = 0.35 * Math.sin(k * 2.1);
    const phase = rng();
    for (let i = 0; i < left.length; i++) {
      const t = i / sampleRate;
      const y = Math.sin(TAU * (fk * (t + 0.00018 * (1 - Math.exp(-t / 0.02))) + phase)) * level * Math.exp(-t / tau);
      left[i] += y * (1 - pan);
      right[i] += y * (1 + pan);
    }
  }
  const nail = stereo(0.03, sampleRate);
  noise(nail, rng);
  filter(nail, sampleRate, 'bandpass', 3600, 1);
  shape(nail, sampleRate, (t) => decay(t, 0.004) * 0.8 * hard);
  mixInto(sound, nail);
  shape(sound, sampleRate, (t) => 0.5 * (t < dur ? 1 : Math.max(0, 1 - (t - dur) / 0.16)));
  drive(sound, 1.5);
  fadeEnds(sound, sampleRate, 0.0004, 0.01);
  return sound;
});

interface HollowArgs {
  note: number;
  dur: number;
  from?: number;
  /** Hz: how much of the square is let through. */
  open?: number;
  /** Fades like a struck pipe instead of holding. */
  ring?: number;
}

/** Hollow gliding squares: the bass that is all middle and floor. */
const hollow = defineInstrument<HollowArgs>('grime.hollow', ({ note, dur, from, open = 900, ring }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.04, sampleRate);
  const bend = from === undefined ? undefined : (t: number): number => 2 ** (((from - note) / 12) * Math.exp(-t / 0.035));
  stack(sound, sampleRate, hz(note + 12), rng, { wave: 'square', voices: 3, detune: 11, width: 0.5, gain: 0.8, bend });
  stack(sound, sampleRate, hz(note), rng, { wave: 'square', voices: 2, detune: 6, width: 0.2, gain: 0.8, bend });
  filter(sound, sampleRate, 'lowpass', (t) => open * (0.75 + 1.6 * decay(t, 0.045)), 1.4, 4);
  // A dip in the low middle is what makes it sound like an empty pipe.
  eq(sound, sampleRate, { type: 'peak', frequency: 330, gainDb: -6, q: 0.9 }, { type: 'peak', frequency: 950, gainDb: 5, q: 1 });
  filter(sound, sampleRate, 'highpass', 120);
  drive(sound, 1.7);
  const low = stereo(dur + 0.04, sampleRate);
  osc(low, sampleRate, hz(note), { wave: 'sine', bend });
  mixInto(sound, low, 1);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.002, ring ?? 1, ring ? 0.15 : 0.9, 0.035));
  return sound;
});

interface StringsArgs {
  note: readonly number[];
  dur: number;
}

/** A small section playing short: bows biting, then stopping dead. */
const strings = defineInstrument<StringsArgs>('grime.strings', ({ note, dur }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.12, sampleRate);
  for (const n of note) stack(sound, sampleRate, hz(n), rng, { voices: 5, detune: 16, width: 0.9, bend: (t) => 1 + 0.012 * decay(t, 0.018) });
  noise(sound, rng, 0.12);
  filter(sound, sampleRate, 'lowpass', (t) => 2300 + 4200 * decay(t, 0.05), 0.8);
  eq(sound, sampleRate, { type: 'peak', frequency: 480, gainDb: 3, q: 1.2 }, { type: 'peak', frequency: 2500, gainDb: 4, q: 1 });
  filter(sound, sampleRate, 'highpass', 190);
  const level = 0.9 / Math.sqrt(note.length);
  shape(sound, sampleRate, (t) => level * adsr(t, dur, 0.007, 0.12, 0.45, 0.12));
  drive(sound, 1.3);
  fadeEnds(sound, sampleRate, 0.001, 0.01);
  return sound;
});

/** Low brass in octaves: a rasp that opens as the players lean in. */
const horns = defineInstrument<StringsArgs>('grime.horns', ({ note, dur }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.07, sampleRate);
  for (const n of note) stack(sound, sampleRate, hz(n), rng, { voices: 4, detune: 9, width: 0.7, bend: (t) => 2 ** ((-0.7 * decay(t, 0.02)) / 12) });
  filter(sound, sampleRate, 'lowpass', (t) => 500 + 3600 * (1 - Math.exp(-t / 0.018)) * (0.45 + 0.55 * decay(t, 0.14)), 1.2, 4);
  eq(sound, sampleRate, { type: 'peak', frequency: 1200, gainDb: 5, q: 0.9 });
  filter(sound, sampleRate, 'highpass', 150);
  const level = 1 / Math.sqrt(note.length);
  shape(sound, sampleRate, (t) => level * adsr(t, dur, 0.006, 0.18, 0.6, 0.07));
  drive(sound, 2.2);
  fadeEnds(sound, sampleRate, 0.001, 0.01);
  return sound;
});

const swell = defineInstrument<{ dur: number }>('grime.swell', ({ dur }, context) => {
  const { left, right } = cymbal.render({ decay: dur / 4, bright: 2600 }, context);
  return normalize({ left: left.slice().reverse(), right: right.slice().reverse() }, 0.8);
});

// ---------------------------------------------------------------- the song

type SceneId = 'eski' | 'silk' | 'strings' | 'brass' | 'sub';

/** Two bars of notes, lengths in 16ths. */
type Cell = readonly (readonly [step: number, degree: number, length: number])[];

interface Part {
  scene: SceneId;
  key: Key;
  /** Bass degree of each bar. Grime mostly stays home and leans on one note. */
  move: readonly number[];
  hook: Melody;
  isTheme: boolean;
  variant: number;
  /** One bass line and one beat for each side of the eight-bar switch. */
  lines: readonly [Cell, Cell];
  beats: readonly [number, number];
  /** Where a long section goes for a change, in the same key and chords. */
  second: Pick<Part, 'scene' | 'hook' | 'lines'>;
}

interface GrimeSong {
  parts: Part[];
}

const MOVES: readonly (readonly number[])[] = [
  [0, 0, 0, 1], [0, 0, 5, 4], [0, 0, 0, 0], [0, 5, 0, 6], [0, 0, 1, 0], [0, 0, 5, 6], [0, 3, 0, 1],
];

/**
 * Hooks in degrees of a seven-note minor scale. Most leave out degrees 1 and
 * 5, or lean on them on purpose: that is where the cold comes from. The holes
 * are the point; a voice goes there.
 */
const HOOKS: readonly { call: Cell; answer: Cell }[] = [
  {
    call: [[0, 7, 2], [3, 9, 2], [6, 7, 2], [10, 6, 2], [12, 4, 3], [22, 4, 2], [24, 6, 2], [27, 7, 3]],
    answer: [[0, 7, 2], [3, 9, 2], [6, 10, 2], [10, 9, 2], [12, 7, 3], [22, 6, 2], [24, 4, 2], [27, 2, 4]],
  },
  {
    call: [[0, 4, 1], [2, 4, 1], [3, 7, 2], [6, 4, 1], [8, 5, 1], [10, 4, 1], [11, 2, 3], [16, 4, 1], [18, 4, 1], [19, 7, 2], [22, 4, 4]],
    answer: [[0, 4, 1], [2, 4, 1], [3, 7, 2], [6, 4, 1], [8, 5, 1], [10, 4, 1], [11, 8, 3], [16, 7, 2], [19, 5, 2], [22, 4, 4]],
  },
  {
    call: [[0, 0, 3], [3, 2, 3], [6, 4, 2], [8, 3, 3], [11, 2, 3], [14, 0, 2], [16, 1, 6]],
    answer: [[0, 0, 3], [3, 2, 3], [6, 4, 2], [8, 7, 3], [11, 6, 3], [14, 4, 2], [16, 5, 3], [19, 4, 6]],
  },
  {
    call: [[4, 9, 1], [6, 7, 1], [7, 9, 2], [10, 11, 2], [13, 9, 2], [16, 7, 3], [20, 6, 1], [22, 4, 5]],
    answer: [[4, 9, 1], [6, 7, 1], [7, 9, 2], [10, 11, 2], [13, 13, 2], [16, 11, 3], [20, 9, 1], [22, 7, 5]],
  },
  {
    call: [[0, 7, 1], [3, 7, 1], [6, 7, 1], [8, 8, 2], [11, 7, 1], [14, 5, 2], [16, 4, 4]],
    answer: [[0, 7, 1], [3, 7, 1], [6, 7, 1], [8, 8, 2], [11, 10, 1], [14, 8, 2], [16, 7, 2], [22, 4, 1], [24, 5, 1], [26, 4, 3]],
  },
  {
    call: [[2, 4, 2], [5, 6, 2], [8, 7, 3], [12, 6, 1], [13, 7, 1], [14, 6, 1], [15, 4, 3], [21, 2, 2], [24, 4, 5]],
    answer: [[2, 4, 2], [5, 6, 2], [8, 9, 3], [12, 7, 1], [13, 9, 1], [14, 7, 1], [15, 6, 3], [21, 4, 2], [24, 0, 5]],
  },
];

/** Bass over the root of the bar: 7 is the octave. Two bars. */
const LINES: readonly Cell[] = [
  [[0, 0, 3], [3, 0, 2], [6, 7, 2], [10, 0, 2], [12, -1, 2], [14, 2, 2], [16, 0, 3], [19, 0, 2], [22, 7, 1], [23, 6, 2], [26, 4, 4]],
  [[0, 0, 5], [6, 0, 1.5], [11, 2, 1.5], [13, 1, 2.5], [16, 0, 5], [22, 4, 1.5], [24, 4, 1], [27, -1, 4]],
  [[0, 0, 2], [2, 0, 1], [5, 0, 2], [8, 4, 1], [10, 3, 1.5], [13, 0, 3], [18, 0, 1], [21, 7, 2], [24, 4, 1], [26, 2, 1.5], [29, 1, 3]],
  [[0, 0, 6], [7, 7, 1], [10, 4, 2], [12, 0, 4], [16, 0, 3], [22, 2, 2], [25, 1, 2], [28, -1, 4]],
  [[0, 0, 1.5], [3, 0, 1.5], [6, 0, 1.5], [10, 1, 1.5], [12, 0, 3], [16, 0, 1.5], [19, 0, 1.5], [22, 0, 1.5], [26, 7, 1.5], [28, 4, 3]],
];

const of = <T,>(items: readonly T[], index: number): T => items[((index % items.length) + items.length) % items.length];

function writeHook(rng: SongContext['rng'], index: number): Melody {
  const { call, answer } = of(HOOKS, index);
  const top = rng.pick([1, 2, 0]);
  const ending = rng.pick([0, 4, 7]);
  const silentThird = rng.chance(0.4);
  const notes: MelodyNote[] = [];
  [call, answer, call, answer].forEach((cell, k) => {
    cell.forEach(([step, degree, length], i) => {
      const late = i >= cell.length - 2;
      // The third time round a bar may drop out for whoever has the mic.
      if (k === 2 && silentThird && step >= 16) return;
      const last = k === 3 && i === cell.length - 1;
      notes.push({ step: k * 32 + step, length, degree: last ? ending : degree + (k === 2 && late ? top : 0), level: step % 8 === 0 ? 1 : 0.85 });
    });
  });
  return { bars: 8, notes };
}

function writeSong({ rng, workCount }: SongContext): GrimeSong {
  const key: Key = { root: 60 + rng.int(-4, 6), scale: rng.pick(['minor', 'phrygian', 'harmonicMinor', 'minor']) };
  const themeScene = rng.pick<SceneId>(['eski', 'silk', 'strings', 'eski', 'brass']);
  const others = rng.shuffle((['eski', 'silk', 'strings', 'brass', 'sub'] as const).filter((scene) => scene !== themeScene));
  const hookOrder = rng.shuffle(HOOKS.map((_, i) => i));
  const moves = rng.shuffle(MOVES);
  const theme = writeHook(rng.fork('theme'), hookOrder[0]);
  let fresh = 0;
  let returns = 0;
  const parts = Array.from({ length: Math.max(1, workCount) }, (_, i): Part => {
    const own = rng.fork(`part ${i}`);
    const isLast = i === workCount - 1;
    const isTheme = i === 0 || isLast || i % 4 === 3;
    if (!isTheme) fresh++;
    // Each return is developed a little further; the last one comes home.
    const round = isTheme && !isLast ? returns++ : 0;
    const taste = isTheme ? rng.fork('taste') : own;
    // The first side is the theme's own; the switch goes somewhere new.
    const [first, ...sides] = taste.shuffle(LINES);
    const second = of(sides, round);
    const beat = taste.int(0, BEATS.length - 1);
    const move = isTheme ? moves[0] : of(moves, 1 + ((fresh - 1) % (moves.length - 1)));
    return {
      scene: isTheme ? themeScene : of(others, fresh - 1),
      key: transpose(key, isTheme ? (isLast && workCount > 1 ? 1 : 0) : own.pick([0, 0, -2, 3, 5])),
      move,
      hook: isTheme ? develop(own.fork('develop'), theme, round, move) : writeHook(own.fork('hook'), of(hookOrder, 1 + ((fresh - 1) % (HOOKS.length - 1)))),
      isTheme,
      variant: taste.int(0, 11) + round,
      lines: [first, second],
      beats: [beat, beat + 1 + ((taste.int(0, BEATS.length - 2) + round) % (BEATS.length - 1))],
      second: {
        scene: of(others, fresh + 1),
        hook: writeHook(own.fork('second'), of(hookOrder, fresh + 3)),
        lines: [second, own.pick(LINES)],
      },
    };
  });
  return { parts };
}

// ---------------------------------------------------------------- drums

interface Beat {
  /** Two bars each. */
  kick: string;
  clap: string;
  snare: string;
  hat: string;
}

const BEATS: readonly Beat[] = [
  {
    kick: 'x.....x...x.....x..x..x.......x.', clap: '........x...............x.......',
    snare: '...............o.....o.....o..o.', hat: 'x.x.x.xxx.x.x.x.x.x.x.xxx.x.xxx.',
  },
  {
    kick: 'x..x......x..x..x..x......x.....', clap: '....x.......x.......x.......x..o',
    snare: '.......o.......-.......o.o......', hat: '..x...x...x...x...x...x...x.x.x.',
  },
  {
    kick: 'x.........xx....x.....x..x......', clap: '........x...............x.......',
    snare: '....o......o........o......o.o..', hat: 'x..x..x.x..x..x.x..x..x.x..xx.x.',
  },
  {
    kick: 'x..x..x....x....x..x..x...x...x.', clap: '........X...............X.....o.',
    snare: '.............o...............o.o', hat: 'x...x...x...x.x.x...x...x.x.x.x.',
  },
];

interface Layers {
  kick?: boolean;
  clap?: boolean;
  hats?: boolean;
  /** Extra 16ths, a low tom and clicks: what drives a sparse beat. */
  drive?: boolean;
  ride?: boolean;
}

function drums(s: SectionWriter, bar: number, part: Part, side: number, on: Layers): void {
  const beat = of(BEATS, part.beats[side]);
  if (on.kick) s.pattern(bar, beat.kick, kick, { tone: 48, punch: 150, decay: 0.1, drive: 2.8 }, { gain: 0.95, human: 0.02 });
  if (on.clap) {
    s.pattern(bar, beat.clap, clap, { decay: 0.1, tone: 1350, spread: 0.6, body: 0.55 }, { gain: 0.62, human: 0.02, reverb: 0.2 });
    s.pattern(bar, beat.clap, snare, { tone: 196, decay: 0.07, bright: 1900, drive: 2 }, { gain: 0.34, human: 0.02, reverb: 0.1 });
    s.pattern(bar, beat.snare, snare, { tone: 230, decay: 0.035, body: 0.4, bright: 2000 }, { gain: 0.34, human: 0.2, reverb: 0.12 });
  }
  if (on.hats) {
    s.pattern(bar, beat.hat, hat, { decay: 0.02, bright: 8600, metal: 0.65, take: bar % 3 }, { gain: 0.42, pan: 0.12, human: 0.15 });
    s.pattern(bar, bar % 2 ? '......x.........' : '..............x.', hat, { decay: 0.09, bright: 7000, metal: 0.6 }, { gain: 0.3, pan: -0.12 });
    // The quick 32nds before the bar turns.
    if (bar % 4 === 3) for (let i = 0; i < 6; i++) s.at(bar, 12 + i / 2 + 1e-4, hat, { decay: 0.014, bright: 8600, metal: 0.65 }, { gain: 0.16 + i * 0.03, pan: 0.2 });
  }
  if (on.drive) {
    s.pattern(bar, '3253325332533255', perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.34, pan: -0.3, human: 0.2 });
    s.pattern(bar, of(['..x..x.....x....', '.....x..x....x..', '...x.....x....x.'], part.variant), perc, { kind: 'block', tone: 1450, decay: 0.014 }, { gain: 0.22, pan: 0.45, reverb: 0.25, echo: 0.2 });
    s.pattern(bar, bar % 2 ? '..........x..x..' : '.............x..', tom, { tone: 92, decay: 0.11, slap: 0.5 }, { gain: 0.36, pan: -0.2, reverb: 0.1 });
  }
  if (on.ride) s.pattern(bar, 'x...x...x...x...', cymbal, { decay: 0.22, ping: 0.5, bright: 5000 }, { gain: 0.2, pan: 0.25 });
}

/** The switch: the beat stumbles, stops or rolls, then changes sides. */
function turn(s: SectionWriter, bar: number, part: Part, kind: number): void {
  if (kind === 0) s.pattern(bar, '........o.oxoxxX', snare, { tone: 210, decay: 0.05 }, { gain: 0.45, reverb: 0.15 });
  else if (kind === 1) for (const [step, tone] of [[8, 150], [10, 150], [11, 120], [13, 96], [14, 78]]) s.at(bar, step, tom, { tone, decay: 0.14, slap: 0.5 }, { gain: 0.55, reverb: 0.15 });
  else if (kind === 2) s.pattern(bar, '............x.xx', clap, { decay: 0.06, body: 0.5 }, { gain: 0.5, reverb: 0.3 });
  else s.at(bar, 8, sub, { note: fold(part.key.root, 36), from: fold(part.key.root, 36) + 12, dur: s.beat * 1.8, grit: 0.7, punch: 0 }, { gain: 0.55 });
  s.endAt(swell, { dur: s.beat * 2 }, s.time(bar + 1), { bus: 'fx', gain: 0.24, ring: true });
}

// ---------------------------------------------------------------- bass, stabs, hook

function bassline(s: SectionWriter, bar: number, part: Part, side: number, level: number): void {
  const degree = of(part.move, bar);
  const home = fold(part.key.root, 31) - part.key.root;
  const half = (bar % 2) * 16;
  let from: number | undefined;
  for (const [at, over, length] of part.lines[side]) {
    if (at < half || at >= half + 16) continue;
    let note = home + degreeNote(part.key, degree + over);
    if (note > 46) note -= 12;
    if (note < 29) note += 12;
    const dur = length * s.step * 0.95;
    const slide = length >= 2 && from !== undefined && from !== note ? from : undefined;
    if (part.scene === 'sub' || part.scene === 'silk' || (part.scene === 'brass' && side === 1)) {
      s.at(bar, at - half, sub, { note, dur: dur * 1.05, from: slide, grit: 0.75, decay: 0.8, punch: slide === undefined ? 14 : 0 }, { gain: 0.66 * level });
      if (part.scene === 'sub') s.at(bar, at - half, hollow, { note: note + 12, dur, from: slide === undefined ? undefined : slide + 12, open: 1300, ring: 0.2 }, { bus: 'bass', gain: 0.3 * level });
    } else {
      s.at(bar, at - half, hollow, { note, dur, from: slide, open: side === 1 ? 1250 : 850, ring: length < 2 ? 0.12 : undefined }, { bus: 'bass', gain: 0.6 * level });
    }
    from = note;
  }
}

const STABS = ['x.....x.........x.....x...x.....', 'x..x........x...x..x............', '......x...x...........x...x..x..', 'x...........x..xx...............'];

/** Two or three notes, no more: a fifth, an octave, sometimes the cold second. */
function stabs(s: SectionWriter, bar: number, part: Part, side: number, level: number): void {
  const degree = of(part.move, bar);
  const low = fold(degreeNote(part.key, degree), 48);
  const third = low + degreeNote(part.key, degree + 2) - degreeNote(part.key, degree);
  const pattern = of(STABS, part.variant + side);
  if (part.scene === 'brass') {
    s.pattern(bar, pattern, horns, { note: [low, low + 7, low + 12], dur: s.step * 1.7 }, { gain: 0.44 * level, reverb: 0.25 });
  } else if (part.scene === 'strings') {
    s.pattern(bar, pattern, strings, { note: [low + 12, third + 12, low + 19], dur: s.step * 1.4 }, { gain: 0.34 * level, reverb: 0.35 });
  } else if (part.scene === 'sub' && bar % 2 === 1) {
    s.pattern(bar, '..........x..x..', horns, { note: [low, low + 12], dur: s.step * 1.4 }, { gain: 0.3 * level, reverb: 0.4, echo: 0.25 });
  } else if (part.scene === 'eski' && side === 1) {
    s.pattern(bar, pattern, strings, { note: [low + 12, low + 19], dur: s.step * 1.2 }, { gain: 0.24 * level, reverb: 0.35 });
  }
  // A thin cold layer far back, so the holes are dark, not dead.
  if (bar % 4 === 0) {
    s.at(bar, 0, pad, { note: [low + 12, low + 19], dur: s.bar * 4, cutoff: 700, cutoffEnd: 1500, voices: 5, attack: 0.3 }, { gain: 0.17 * level, reverb: 0.4 });
  }
}

function hook(s: SectionWriter, bar: number, part: Part, level: number, doubled: boolean): void {
  const home = fold(part.key.root, 53) - part.key.root;
  let from: number | undefined;
  for (const note of melodyBar(part.hook, bar)) {
    const pitch = home + degreeNote(part.key, note.degree);
    const dur = note.length * s.step * 0.85;
    const gain = level * note.level;
    const wet = { reverb: 0.3, echo: 0.28 };
    if (part.scene === 'silk') {
      s.at(bar, note.step, koto, { note: pitch, dur }, { gain: 0.6 * gain, ...wet });
      s.at(bar, note.step, ice, { note: pitch + 12, dur: Math.min(dur, s.step), ring: 0.05 }, { gain: 0.14 * gain, ...wet });
    } else if (part.scene === 'strings') {
      s.at(bar, note.step, strings, { note: [pitch, pitch + 12], dur: dur * 0.8 }, { gain: 0.46 * gain, ...wet });
      s.at(bar, note.step, koto, { note: pitch + 12, dur, hard: 1 }, { gain: 0.24 * gain, ...wet });
    } else if (part.scene === 'brass') {
      s.at(bar, note.step, horns, { note: [pitch - 12, pitch], dur }, { gain: 0.42 * gain, reverb: 0.2, echo: 0.1 });
      s.at(bar, note.step, ice, { note: pitch, dur }, { gain: 0.2 * gain, ...wet });
    } else {
      s.at(bar, note.step, ice, { note: pitch, dur, from: note.length >= 3 ? from : undefined, ring: part.scene === 'sub' ? 0.12 : 0.24 }, { gain: 0.42 * gain, ...wet });
    }
    if (doubled) s.at(bar, note.step, ice, { note: pitch + (note.degree > 8 ? -12 : 12), dur, ring: 0.16, open: 4200 }, { gain: 0.2 * gain, pan: note.step % 4 ? 0.3 : -0.3, ...wet });
    from = pitch;
  }
}

/** Small cold sounds at the edges, never on top of the tune. */
function reply(s: SectionWriter, bar: number, part: Part, level: number): void {
  const tune = melodyBar(part.hook, bar);
  // Only into the holes the tune leaves.
  const steps = [2, 5, 7, 8, 10, 11, 13, 14].filter((step) => tune.every((note) => step >= note.step + Math.min(note.length, 3) || step < note.step - 1));
  steps.slice(0, 4).forEach((step, i) => {
    const degree = of([7, 9, 11, 7, 6, 9], i + part.variant + (bar % 4));
    const note = fold(part.key.root, 53) - part.key.root + degreeNote(part.key, degree) + (degree > 8 ? 0 : 12);
    s.at(bar, step, ice, { note, dur: s.step * 0.5, ring: 0.045, open: 3600 }, { gain: 0.17 * level, pan: i % 2 ? 0.6 : -0.6, reverb: 0.3, echo: 0.35 });
  });
}

// ---------------------------------------------------------------- sections

function writeWork(s: SectionWriter, song: Part): void {
  const full = s.section.isLastWork && s.workCount > 1;
  dropHit(s, full ? 1.2 : 1, { tone: 38 });
  s.echo({ beats: 0.75, feedback: 0.4 });

  const low = fold(song.key.root, 48);
  s.at(0, 0, horns, { note: [low, low + 7, low + 12], dur: s.step * 3 }, { gain: 0.42, reverb: 0.35 });

  const playBar = (phrase: Phrase, bar: number, part: Part): void => {
    const at = bar - phrase.bar;
    // Eight bars a side, like an MC and the next one.
    const side = phrase.index % 2;
    const { role } = phrase;
    const hole = role === 'strip' && at < 2;
    const isTurn = at === phrase.bars - 1 && !phrase.isLast;
    drums(s, bar, part, side, {
      kick: !hole,
      clap: true,
      hats: !hole,
      drive: role !== 'main' || at >= 4 || full,
      ride: full && role !== 'add',
    });
    bassline(s, bar, part, side, 1);
    stabs(s, bar, part, side, 1);
    // Every other phrase the tune plays its call and leaves the answer open.
    const sings = role === 'main' || role === 'peak' || full || bar % 4 < 2;
    if (sings) hook(s, bar, part, hole ? 0.8 : 1, role === 'peak' || full);
    if (role !== 'main' || at % 2 === 1) reply(s, bar, part, 1);
    // The other side has a line of its own: long, low bows under the squares.
    if (side === 1 || full) {
      const root = fold(degreeNote(part.key, of(part.move, bar)), 52);
      const lean = degreeNote(part.key, of(part.move, bar) + (bar % 2 ? 2 : 4)) - degreeNote(part.key, of(part.move, bar));
      s.at(bar, 0, strings, { note: [root], dur: s.beat * 1.9 }, { gain: 0.26, pan: -0.25, reverb: 0.35 });
      s.at(bar, 8, strings, { note: [root + lean], dur: s.beat * 1.9 }, { gain: 0.26, pan: -0.25, reverb: 0.35 });
    }
    if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.5 }, { bus: 'fx', gain: 0.32, reverb: 0.1 });
    if (role === 'strip' && at === 2) dropHit(s, 0);
    if (isTurn) turn(s, bar, part, (phrase.index + part.variant) % 4);
  };
  const phrases = s.phrases();
  for (const phrase of phrases) {
    // A long section would wear one tune out, so it visits a second and returns.
    const away = phrases.length >= 5 && !phrase.isLast && phrase.index % 4 >= 2;
    for (let bar = phrase.bar; bar < phrase.bar + phrase.bars; bar++) playBar(phrase, bar, away ? { ...song, ...song.second } : song);
  }
}

function pulse(s: SectionWriter, bar: number, part: Part, level: number): void {
  s.pattern(bar, of(BEATS, part.beats[0]).kick, kick, { lowpass: 150, click: 0 }, { gain: 0.45 * level, human: 0, duck: 0.6 });
  s.pattern(bar, '........x.......', perc, { kind: 'rim', tone: 1300 }, { gain: 0.26 * level, reverb: 0.5 });
  s.pattern(bar, '3.5.3.5.3.5.3.55', hat, { decay: 0.014, bright: 8600, metal: 0.65 }, { gain: 0.2 * level, pan: 0.2 });
}

/** The room without the beat: a drone, a low note, the tune far away. */
function cold(s: SectionWriter, bar: number, at: number, part: Part, level: number): void {
  const root = degreeNote(part.key, of(part.move, at));
  const low = fold(root, 48);
  s.at(bar, 0, pad, { note: [low, low + 7, low + 12], dur: s.bar, cutoff: 800, cutoffEnd: 1300, voices: 3 }, { gain: 0.22 * level, reverb: 0.5 });
  s.at(bar, 0, sub, { note: fold(root, 31), dur: s.bar * 0.8, grit: 0.45, punch: 0, decay: 1.2 }, { gain: 0.34 * level });
  const home = fold(part.key.root, 53) - part.key.root;
  for (const note of melodyBar(part.hook, at)) {
    const pitch = home + degreeNote(part.key, note.degree);
    s.at(bar, note.step, koto, { note: pitch, dur: note.length * s.step, hard: 0.4 }, { gain: 0.36 * note.level * level, reverb: 0.5, echo: 0.35 });
  }
}

function writeRest(s: SectionWriter, part: Part): void {
  const beats = s.section.beats / 4;
  const build = Math.min(4, Math.max(1, Math.floor(beats / 2)));
  const from = beats - build;
  s.echo({ beats: 0.75, feedback: 0.5 });
  s.play(cymbal, { decay: 0.8 }, s.start, { bus: 'fx', gain: 0.18, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    const building = bar >= from;
    if (bar < s.bars - 1) pulse(s, bar, part, building ? 0.8 : 1);
    // Counted back from the drop, so the tune arrives at its own start.
    cold(s, bar, bar - s.bars + 800, part, building ? 0.8 : 1);
  }
  s.automate('music', 'lowpass', [[0, 7000], [Math.max(0.5, from), 1800], [beats - 0.3, 10000]]);
  s.automate('music', 'highpass', [[from, 60], [beats - 0.25, 600]]);
  s.automate('bass', 'gain', [[from, 1], [beats - 0.5, 0.15]]);
  s.automate('master', 'gain', [[0, 0.88], [from, 0.85], [beats - 0.3, 0.7]]);
  buildUp(s, { ...ROLL, bars: build, note: part.key.root, air: s.section.beats >= 8 ? 1 : 0.5 });
}

const ROLL = { rollWith: clap, rollArgs: { decay: 0.04, body: 0.2 }, roll: 0.24, gain: 0.26 };

function writeWarmup(s: SectionWriter, part: Part): void {
  const leads = s.next?.kind === 'work';
  const build = leads ? Math.min(4, Math.floor(s.bars / 2)) : 0;
  const end = s.section.beats / 4;
  for (let bar = 0; bar < s.bars; bar++) {
    const grown = Math.floor((Math.floor(bar / 4) * 32) / Math.max(8, s.bars));
    const building = leads && bar >= s.bars - build;
    const side = Math.floor(bar / 8) % 2;
    if (grown < 1 || building) pulse(s, bar, part, 1);
    else drums(s, bar, part, side, { kick: true, clap: grown >= 2, hats: grown >= 3, drive: grown >= 5 });
    if (grown < 5 || building) cold(s, bar, bar, part, building ? 0.7 : 1);
    if (grown >= 3 && !building) bassline(s, bar, part, side, 0.8);
    if (grown >= 5 && !building) hook(s, bar, part, 0.6, false);
    if (grown >= 6 && !building) stabs(s, bar, part, side, 0.7);
  }
  s.automate('music', 'lowpass', [[0, 900], [end * 0.6, 5000], [end - build, 9000], ...(leads ? [[end - build + 0.1, 1600] as const, [end, 10000] as const] : [])]);
  s.automate('master', 'gain', [[0, 0.5], [end * 0.7, 0.72], [end, leads ? 0.58 : 0.8]]);
  if (leads) buildUp(s, { ...ROLL, bars: build, note: part.key.root });
}

function writeCooldown(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  s.echo({ beats: 0.75, feedback: 0.5 });
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.22, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.35) drums(s, bar, part, 0, { kick: true, clap: true, hats: u < 0.25 });
    else if (u < 0.8) pulse(s, bar, part, 1 - u * 0.6);
    cold(s, bar, bar, part, lerp(1, 0.7, clamp(u, 0, 1)));
  }
  s.automate('music', 'lowpass', [[0, 6000], [end, 1200]]);
  s.automate('master', 'gain', [[0, 0.7], [end * 0.5, 0.55], [Math.max(end * 0.6, end - 8), 0.45], [end, 0]]);
}

export const grime: Style<GrimeSong> = {
  id: 'grime',
  name: 'Grime',
  description: 'Cold, sparse 140 with square-wave hooks, sliding bass and room for a voice',
  bpm: { min: 138, ideal: 140, max: 142 },
  mix: {
    buses: {
      kick: { gain: 1 },
      drums: { gain: 1.1, drive: 0.25 },
      bass: { gain: 0.9, duck: 0.8, duckBeats: 0.35 },
      music: { gain: 1, duck: 0.35, duckBeats: 0.4 },
    },
    reverb: { seconds: 1.6, damp: 6500 },
    glue: 0.5,
    level: -9.1,
    push: 0.5,
    eq: [{ type: 'highshelf', frequency: 6500, gainDb: 4 }, { type: 'peak', frequency: 3500, gainDb: 2.5, q: 0.7 }],
  },
  song: writeSong,
  compose(s, song) {
    const { section, nextWork } = s;
    const number = section.kind === 'work' ? section.workNumber : nextWork ? nextWork.workNumber : 1;
    const part = song.parts[Math.max(0, number - 1)];
    if (section.kind === 'work') writeWork(s, part);
    else if (section.kind === 'warmup') writeWarmup(s, part);
    else if (section.kind === 'cooldown') writeCooldown(s, part);
    else writeRest(s, part);
  },
};
