/**
 * UK garage: 2-step and four-to-the-floor flavours in one set.
 *
 * What makes it garage is in the gaps: a kick that skips beats two, three or
 * four, claps that never move, rims and hats that land late (the swing is
 * close to 66% on an old sampler), an organ or wobbling bass that answers the
 * kick, seventh and ninth chords, and a voice cut into syllables.
 */

import {
  TAU, adsr, clamp, decay, drive, fadeEnds, filter, hz, lerp, mixInto, noise, normalize, osc, shape, stack, stereo,
} from '../dsp';
import {
  clap, cymbal, hat, kick, organ, pad, perc, piano, pluck, snare, stab, sub, tom, vox, type Vowel,
} from '../instruments';
import { defineInstrument } from '../render';
import {
  buildUp, chord, degreeNote, develop, dropHit, fold, melodyBar, noteOver, voiceLead,
  type Chord, type Key, type Melody, type MelodyNote, type Phrase, type SectionWriter, type SongContext, type Style,
} from '../style';

// ---------------------------------------------------------------- sounds

interface ChopArgs {
  note: number;
  dur: number;
  vowel: Vowel;
  to: Vowel;
  /** How the syllable starts: a breath, a hard stop, a hum or nothing. */
  start: 'h' | 't' | 'm' | '';
  size?: number;
}

/** One syllable cut from a singer who was never there. */
const chop = defineInstrument<ChopArgs>('garage.chop', ({ note, dur, vowel, to, start, size = 1.12 }, context) => {
  const { sampleRate, rng } = context;
  const sound = vox.render({ note, dur, vowel, to, size, scoop: start === 'm' ? 2.5 : 1, breath: 0.2, release: 0.025 }, context);
  if (start === 'm') shape(sound, sampleRate, (t) => 0.35 + 0.65 * clamp(t / 0.05, 0, 1));
  else if (start !== '') {
    const breath = stereo(0.09, sampleRate);
    noise(breath, rng);
    filter(breath, sampleRate, 'bandpass', start === 't' ? 4200 : 1700, 0.9);
    shape(breath, sampleRate, (t) => (start === 't' ? 1.1 * decay(t, 0.008) : 0.55 * decay(t, 0.03)));
    mixInto(sound, breath, 0.7);
  }
  filter(sound, sampleRate, 'highpass', 220);
  fadeEnds(sound, sampleRate, 0.0008, 0.012);
  return sound;
});

interface KeysArgs {
  note: readonly number[];
  dur: number;
  hard?: number;
}

/** Tine piano: a soft FM body, a glassy tine, slow stereo tremolo. */
const keys = defineInstrument<KeysArgs>('garage.keys', ({ note, dur, hard = 0.6 }, { sampleRate }) => {
  const sound = stereo(dur + 0.12, sampleRate);
  const { left, right } = sound;
  note.forEach((n, index) => {
    const f = hz(n);
    const ring = 1.1 * 2 ** ((60 - n) / 24);
    const place = note.length > 1 ? (index / (note.length - 1) - 0.5) * 0.5 : 0;
    for (let i = 0; i < left.length; i++) {
      const t = i / sampleRate;
      const body = Math.sin(TAU * f * t + (0.25 + 1.5 * hard * decay(t, 0.22)) * Math.sin(TAU * f * 1.0007 * t));
      const tine = Math.sin(TAU * f * 2 * t + 0.9 * hard * decay(t, 0.05) * Math.sin(TAU * f * 14 * t)) * decay(t, 0.12);
      const y = (body * 0.6 + tine * 0.3 * hard) * decay(t, ring);
      const turn = place + 0.22 * Math.sin(TAU * 5.1 * t);
      left[i] += y * (1 - turn);
      right[i] += y * (1 + turn);
    }
  });
  const level = 0.85 / Math.sqrt(note.length);
  shape(sound, sampleRate, (t) => level * adsr(t, dur, 0.002, 1, 1, 0.12));
  drive(sound, 1.5);
  fadeEnds(sound, sampleRate, 0.0008, 0.01);
  return sound;
});

interface WarpArgs {
  note: number;
  dur: number;
  /** Turns of the filter per second. */
  rate: number;
  /** Octaves the filter moves. */
  depth?: number;
  cutoff?: number;
  /** Semitones the note bends through: the warped speed garage bass. */
  bend?: number;
}

/** Warm wobbling bass: two hollow waves, a turning filter, a steady sub. */
const warp = defineInstrument<WarpArgs>('garage.warp', ({ note, dur, rate, depth = 1.3, cutoff = 520, bend = 0 }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.03, sampleRate);
  const move = (t: number): number => 2 ** ((bend * Math.exp(-t / 0.07)) / 12);
  stack(sound, sampleRate, hz(note), rng, { wave: 'square', voices: 2, detune: 7, width: 0.3, bend: move });
  stack(sound, sampleRate, hz(note + 12), rng, { voices: 3, detune: 12, width: 0.6, gain: 0.55, bend: move });
  filter(sound, sampleRate, 'lowpass', (t) => cutoff * 2 ** (depth * Math.cos(TAU * rate * t)), 2.2, 4);
  drive(sound, 1.9);
  filter(sound, sampleRate, 'highpass', 115);
  const low = stereo(dur + 0.03, sampleRate);
  osc(low, sampleRate, hz(note), { wave: 'sine', bend: move });
  mixInto(sound, low, 0.85);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.003, 1, 1, 0.025));
  return sound;
});

/** A crash played backwards. */
const swell = defineInstrument<{ dur: number }>('garage.swell', ({ dur }, context) => {
  const { left, right } = cymbal.render({ decay: dur / 4, bright: 2800 }, context);
  return normalize({ left: left.slice().reverse(), right: right.slice().reverse() }, 0.8);
});

// ---------------------------------------------------------------- the song

type SceneId = 'skip' | 'velvet' | 'wobble' | 'roller' | 'bump';

type Syllable = Pick<ChopArgs, 'vowel' | 'to' | 'start'>;

/** Two bars of notes, lengths in 16ths. */
type Cell = readonly (readonly [step: number, degree: number, length: number])[];

interface Part {
  scene: SceneId;
  key: Key;
  /** Scale degree of each bar's chord, and the chords. */
  move: readonly number[];
  chords: Chord[];
  hook: Melody;
  isTheme: boolean;
  variant: number;
  swing: number;
  line: Cell;
  syllables: readonly Syllable[];
  /** Where a long section goes for a change, in the same key and chords. */
  second: Pick<Part, 'scene' | 'hook' | 'line' | 'swing'>;
}

interface GarageSong {
  parts: Part[];
}

/** Minor-key moves that suit sevenths and ninths. */
const MOVES: readonly (readonly number[])[] = [
  [0, 0, 3, 4], [5, 4, 0, 0], [3, 4, 0, 5], [0, 5, 3, 4], [3, 6, 2, 5], [5, 6, 0, 2], [0, 3, 5, 4], [3, 3, 0, 0],
];

/**
 * Hooks: a two-bar call and a two-bar answer. Few pitches and a strong
 * rhythm, because that is what survives a chopped voice.
 */
const HOOKS: readonly { call: Cell; answer: Cell }[] = [
  {
    call: [[0, 4, 2], [3, 4, 2], [6, 6, 3], [10, 4, 2], [13, 2, 3], [18, 4, 3], [22, 2, 2], [25, 0, 4]],
    answer: [[0, 4, 2], [3, 4, 2], [6, 6, 3], [10, 7, 2], [13, 6, 3], [18, 4, 3], [23, 6, 6]],
  },
  {
    call: [[2, 7, 2], [5, 7, 1], [6, 6, 2], [9, 4, 3], [14, 4, 2], [17, 6, 2], [20, 4, 2], [23, 2, 5]],
    answer: [[2, 7, 2], [5, 7, 1], [6, 8, 2], [9, 7, 3], [14, 6, 2], [17, 4, 2], [20, 2, 6]],
  },
  {
    call: [[0, 2, 1], [1, 2, 1], [3, 4, 3], [8, 4, 1], [9, 4, 1], [11, 6, 3], [16, 7, 3], [19, 6, 3], [22, 4, 6]],
    answer: [[0, 2, 1], [1, 2, 1], [3, 4, 3], [8, 4, 1], [9, 4, 1], [11, 2, 3], [16, 1, 3], [19, 2, 3], [22, 0, 6]],
  },
  {
    call: [[0, 0, 3], [4, 2, 2], [7, 4, 3], [11, 4, 1], [13, 3, 3], [18, 2, 2], [21, 4, 1], [23, 2, 3], [27, 0, 4]],
    answer: [[0, 7, 3], [4, 6, 2], [7, 4, 3], [11, 4, 1], [13, 6, 3], [18, 7, 8]],
  },
  {
    call: [[6, 4, 2], [9, 6, 1], [10, 7, 3], [14, 6, 2], [16, 4, 4], [22, 4, 2], [25, 2, 1], [26, 4, 5]],
    answer: [[6, 4, 2], [9, 6, 1], [10, 7, 3], [14, 8, 2], [16, 9, 4], [22, 7, 2], [25, 6, 1], [26, 4, 5]],
  },
  {
    call: [[0, 4, 1], [2, 4, 1], [3, 4, 1], [6, 2, 2], [10, 4, 1], [12, 4, 1], [13, 6, 3], [19, 4, 2], [22, 2, 2], [26, 0, 4]],
    answer: [[0, 4, 1], [2, 4, 1], [3, 4, 1], [6, 7, 2], [10, 6, 1], [12, 6, 1], [13, 4, 3], [19, 2, 2], [22, 4, 8]],
  },
];

/** Two-bar bass lines: degree over the chord's root (7 is the octave). */
const LINES: Record<'step' | 'four', readonly Cell[]> = {
  // Around a kick on one and the "and" of three.
  step: [
    [[0, 0, 2.5], [3, 0, 1], [6, 7, 1.6], [9, 6, 1], [11, 0, 2], [14, 4, 1.6], [16, 0, 2.5], [19, 0, 1], [22, 7, 1.6], [25, 4, 1], [27, 6, 1.6], [29, 7, 1], [30, 6, 1.5]],
    [[0, 0, 4], [6, 0, 1], [7, 7, 2], [11, 4, 1], [13, 6, 2.5], [16, 0, 3], [22, 7, 1], [23, 6, 2], [27, 4, 1], [29, 0, 2.5]],
    [[0, 0, 1.6], [3, 7, 1], [5, 0, 1], [6, 0, 2.5], [11, 0, 1], [13, 7, 1.6], [16, 0, 1.6], [19, 7, 1], [21, 4, 1], [22, 6, 2.5], [27, 0, 1], [29, 4, 1], [30, 7, 1.5]],
    [[0, 0, 3], [3, 4, 1.6], [7, 0, 2.6], [11, 6, 1.6], [14, 7, 1.6], [16, 0, 3], [19, 4, 1.6], [23, 7, 1.6], [25, 6, 1], [27, 4, 1.6], [30, 2, 1.6]],
  ],
  // Off the beat, so all four kicks stay clear.
  four: [
    [[0, 0, 1], [2, 0, 1.6], [6, 0, 1.6], [7, 7, 1], [10, 0, 1.6], [13, 6, 1], [14, 4, 1.6], [18, 0, 1.6], [22, 0, 1.6], [23, 7, 1], [26, 6, 1.6], [29, 4, 1], [30, 2, 1.6]],
    [[0, 0, 1], [3, 0, 2.5], [7, 7, 1], [10, 6, 1.6], [13, 0, 2.5], [19, 0, 2.5], [23, 7, 1], [25, 4, 1], [26, 6, 1.6], [30, 7, 1.6]],
    [[0, 0, 1], [2, 7, 1], [3, 0, 1], [6, 7, 1.6], [9, 0, 1], [11, 4, 1], [14, 6, 1.6], [18, 7, 1], [19, 0, 1], [22, 7, 1.6], [25, 0, 1], [27, 6, 1], [30, 4, 1.6]],
  ],
};

const SYLLABLES: readonly (readonly Syllable[])[] = [
  [{ start: 'h', vowel: 'e', to: 'a' }, { start: '', vowel: 'a', to: 'a' }, { start: 't', vowel: 'u', to: 'u' }],
  [{ start: 'm', vowel: 'o', to: 'a' }, { start: 't', vowel: 'e', to: 'i' }, { start: '', vowel: 'o', to: 'o' }],
  [{ start: 't', vowel: 'a', to: 'i' }, { start: 'h', vowel: 'o', to: 'u' }, { start: 'm', vowel: 'a', to: 'e' }],
  [{ start: '', vowel: 'u', to: 'a' }, { start: 't', vowel: 'a', to: 'a' }, { start: 'h', vowel: 'i', to: 'e' }],
];

const isFour = (scene: SceneId): boolean => scene === 'roller' || scene === 'bump';
const of = <T,>(items: readonly T[], index: number): T => items[((index % items.length) + items.length) % items.length];

/**
 * Sevenths and ninths, voiced so no two notes sit a semitone apart: the lower
 * one goes up an octave, which turns the rub into the sweet kind.
 */
function voicing(key: Key, move: readonly number[], shape: 'seventh' | 'ninth'): Chord[] {
  const chords = move.map((degree) => {
    // Over the fifth chord the scale only offers a flat ninth. Leave it out.
    const flat = degreeNote(key, degree + 1) - degreeNote(key, degree) === 1;
    return chord(key, degree, flat ? 'seventh' : shape);
  });
  return voiceLead(chords, 55, 75).map(({ root, notes }) => {
    const rootless = notes.length > 4 ? notes.filter((note) => (note - root) % 12 !== 0) : notes;
    return { root, notes: rootless.map((note) => (rootless.includes(note + 1) ? note + 12 : note)).sort((a, b) => a - b) };
  });
}

/** Call, answer, call, last answer: the second half ends higher or at home. */
function writeHook(rng: SongContext['rng'], index: number): Melody {
  const { call, answer } = of(HOOKS, index);
  // Another hook's answer still fits, since all of them share one accent.
  const reply = rng.chance(0.4) ? rng.pick(HOOKS).answer : answer;
  const lift = rng.pick([0, 0, 1, 2]);
  const ending = rng.pick([0, 2, 4, 7]);
  const notes: MelodyNote[] = [];
  [call, answer, call, reply].forEach((cell, k) => {
    cell.forEach(([step, degree, length], i) => {
      const last = k === 3 && i === cell.length - 1;
      const lifted = k === 2 && i >= cell.length - 3 ? lift : 0;
      notes.push({ step: k * 32 + step, length, degree: last ? ending : degree + lifted, level: step % 8 === 0 ? 1 : 0.86 });
    });
  });
  return { bars: 8, notes };
}

/** The same chords with the middle two swapped, every third time round. */
const turned = (move: readonly number[], round: number): readonly number[] =>
  round % 3 === 2 ? [move[0], move[2], move[1], move[3]] : move;

function writeSong({ rng, workCount }: SongContext): GarageSong {
  const key: Key = { root: 60 + rng.int(-5, 5), scale: rng.pick(['minor', 'minor', 'dorian']) };
  const themeScene = rng.pick<SceneId>(['skip', 'velvet', 'roller', 'skip', 'wobble']);
  const others = rng.shuffle((['skip', 'velvet', 'wobble', 'roller', 'bump'] as const).filter((scene) => scene !== themeScene));
  const hookOrder = rng.shuffle(HOOKS.map((_, i) => i));
  const moves = rng.shuffle(MOVES);
  const theme = writeHook(rng.fork('theme'), hookOrder[0]);
  const swing = rng.range(0.27, 0.36);
  let fresh = 0;
  let returns = 0;

  const parts = Array.from({ length: Math.max(1, workCount) }, (_, i): Part => {
    const own = rng.fork(`part ${i}`);
    const isLast = i === workCount - 1;
    const isTheme = i === 0 || isLast || i % 4 === 3;
    const scene = isTheme ? themeScene : of(others, fresh);
    if (!isTheme) fresh++;
    // Each return is developed a little further; the last one comes home.
    const round = isTheme && !isLast ? returns++ : 0;
    const move = isTheme ? turned(moves[0], round) : of(moves, 1 + ((fresh - 1) % (moves.length - 1)));
    const shift = isTheme ? (isLast && workCount > 1 ? 2 : 0) : own.pick([0, 5, -2, 3]);
    // The sixth chord only works in plain minor.
    const partKey: Key = { root: key.root + shift, scale: move.includes(5) ? 'minor' : key.scale };
    // The theme keeps its voice and bass; what is around them moves on.
    const taste = isTheme ? rng.fork('taste') : own;
    const next = of(others, fresh + 1);
    return {
      scene,
      key: partKey,
      move,
      chords: voicing(partKey, move, scene === 'bump' ? 'seventh' : 'ninth'),
      hook: isTheme ? develop(own.fork('develop'), theme, round, move) : writeHook(own.fork('hook'), of(hookOrder, 1 + ((fresh - 1) % (HOOKS.length - 1)))),
      isTheme,
      variant: taste.int(0, 11) + round,
      swing: isFour(scene) ? swing * 0.85 : swing,
      line: taste.pick(LINES[isFour(scene) ? 'four' : 'step']),
      syllables: taste.pick(SYLLABLES),
      second: {
        scene: next,
        hook: writeHook(own.fork('second'), of(hookOrder, fresh + 3)),
        line: own.pick(LINES[isFour(next) ? 'four' : 'step']),
        swing: isFour(next) ? swing * 0.85 : swing,
      },
    };
  });
  return { parts };
}

// ---------------------------------------------------------------- drums

const KICKS = [
  'x.........x.....x..x......x.....', 'x.....x...x.....x.........x..o..', 'x.........x..o..x.........x.....',
  'x..x......x.....x.....x...x.....',
];
const HATS = ['o.xo.ox.o.xo.oxo', '..x..oxo..xo..x.', 'o-x-.ox-o-xo.ox-', '.ox..ox..oxo.ox.'];
const RIMS = [
  '.......x..x....o.......x.x....x.', '...x...o..x......x.x...x..x....o', '......x..x.....x...x..x..x.x....',
  '.x.....x.x.....o.x.....x..x..x..',
];
const FOUR_HATS = ['o..oo..oo..oo.oo', '.o.o.o.o.o.o.ooo', 'oo.oo..ooo.o..oo'];

interface Layers {
  kick?: boolean;
  clap?: boolean;
  hats?: boolean;
  rims?: boolean;
  /** Four to the floor under a 2-step beat: the last lift. */
  floor?: boolean;
  ride?: boolean;
}

function drums(s: SectionWriter, bar: number, part: Part, on: Layers): void {
  // The kick and the claps stay; what sits around them moves every phrase.
  const variant = part.variant + (bar >> 3);
  const four = isFour(part.scene);
  if (on.kick) {
    const args = { tone: four ? 50 : 54, decay: four ? 0.085 : 0.075, hold: 0.035 };
    if (four || on.floor) {
      s.pattern(bar, 'x...x...x...x...', kick, args, { gain: 0.9, human: 0 });
      if (bar % 4 === 3) s.at(bar, 14, kick, args, { gain: 0.55, duck: 0.6 });
    } else s.pattern(bar, of(KICKS, part.variant), kick, args, { gain: 0.95, human: 0.03 });
  }
  if (on.clap) {
    s.pattern(bar, '....x.......x...', snare, { tone: 215, decay: 0.06, body: 0.8, bright: 1500 }, { gain: 0.46, human: 0.03, reverb: 0.1 });
    s.pattern(bar, '....x.......x...', clap, { decay: 0.05, tone: 1700, body: 0, spread: 0.35 }, { gain: 0.36, human: 0.03, reverb: 0.18 });
  }
  if (on.rims) {
    s.pattern(bar, of(RIMS, variant >> 1), perc, { kind: 'rim', tone: bar % 2 ? 1830 : 1640 }, { gain: 0.32, pan: 0.18, human: 0.25, reverb: 0.14 });
    s.pattern(bar, '.....-.-.-...-.-', snare, { tone: 240, decay: 0.022, body: 0.35, bright: 2200 }, { gain: 0.3, human: 0.3 });
  }
  if (on.hats) {
    s.pattern(bar, of(four ? FOUR_HATS : HATS, variant), hat, { decay: 0.017 + (variant % 3) * 0.004, bright: 8200, take: bar % 3 }, { gain: 0.34, pan: 0.14, human: 0.22 });
    const open = four ? '..x...x...x...x.' : of(['......x.......x.', '..x.......x...x.', '......x...x.....'], variant);
    s.pattern(bar, open, hat, { decay: four ? 0.085 : 0.06, metal: 0.3, bright: 6800 }, { gain: 0.36, human: 0.06 });
    s.pattern(bar, '4163416341634173', perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.24, pan: -0.32, human: 0.2 });
  }
  if (on.ride) {
    s.pattern(bar, '..x...x...x...x.', cymbal, { decay: 0.2, ping: 0.6, bright: 5200 }, { gain: 0.16, pan: 0.28 });
    s.pattern(bar, '....x..o....x..o', perc, { kind: 'tambourine' }, { gain: 0.15, pan: -0.2 });
  }
}

/** The end of a phrase, never the same twice running. */
function fill(s: SectionWriter, bar: number, part: Part, kind: number): void {
  if (kind === 0) {
    // The garage fill: rims in triplets against a swung bar.
    for (let i = 0; i < 6; i++) {
      s.at(bar, 12 + (i * 4) / 6 + 1e-4, perc, { kind: 'rim', tone: i % 2 ? 1830 : 1640 }, { gain: 0.24 + i * 0.04, pan: i % 2 ? 0.3 : -0.3, reverb: 0.2 });
    }
  } else if (kind === 1) {
    const { notes } = of(part.chords, bar);
    const note = fold(notes[notes.length - 1], 65);
    for (let step = 10; step < 16; step++) {
      s.at(bar, step, chop, { note, dur: s.step * 0.6, ...part.syllables[0] }, { gain: 0.2 + (step - 10) * 0.035, pan: step % 2 ? 0.4 : -0.4, reverb: 0.15 });
    }
  } else if (kind === 2) s.pattern(bar, '.........o.x.oxX', snare, { tone: 215, decay: 0.05 }, { gain: 0.42, reverb: 0.15 });
  else {
    for (const [step, tone] of [[9, 200], [11, 160], [13, 130], [14, 105]]) {
      s.at(bar, step, tom, { tone, decay: 0.1, slap: 0.6 }, { gain: 0.45, pan: (tone - 150) / 150, reverb: 0.15 });
    }
  }
  s.endAt(swell, { dur: s.bar }, s.time(bar + 1), { bus: 'fx', gain: 0.2, ring: true });
}

// ---------------------------------------------------------------- bass, chords, hook

function bassline(s: SectionWriter, bar: number, part: Part, level: number): void {
  const degree = of(part.move, bar);
  const root = fold(of(part.chords, bar).root, 29);
  const half = (bar % 2) * 16;
  for (const [at, over, length] of part.line) {
    if (at < half || at >= half + 16) continue;
    const step = at - half;
    // The line's last word changes from phrase to phrase.
    const bend = at >= 27 && (bar >> 2) % 2 === 1 ? 2 : 0;
    const note = root + degreeNote(part.key, degree + over - bend) - degreeNote(part.key, degree);
    const dur = length * s.step * 0.92;
    const gain = level * (over === 7 ? 0.5 : 0.62);
    if (part.scene === 'wobble' || part.scene === 'bump') {
      // Long notes turn slowly, short ones open and shut once.
      const turns = length < 2.5 ? 0.5 : part.variant % 2 ? 3 : 2;
      s.at(bar, step, warp, {
        note, dur, rate: Math.round((turns / dur) * 100) / 100, cutoff: part.scene === 'bump' ? 640 : 520,
        bend: part.scene === 'bump' && length >= 2.5 ? -7 : 0,
      }, { bus: 'bass', gain: gain * 0.92 });
    } else if (part.scene === 'velvet') {
      s.at(bar, step, organ, { note, dur, bars: [0, 1, 0, 0.45, 0.2, 0.08], decay: 0.4, percussion: 0.35, drive: 2.4 }, { bus: 'bass', gain });
    } else {
      s.at(bar, step, organ, {
        note, dur: Math.min(dur, s.step * 2.2), bars: [0, 1, 0, 0.8, 0.6, 0.35, 0, 0.22], decay: 0.2, percussion: 0.9, drive: 2.1,
      }, { bus: 'bass', gain });
    }
  }
}

const COMPS = ['...x..x....x..x.x..x......x..x..', 'x..x......x..x.....x..x...x.....', '..x..x....x...x...x..x.....x..x.', 'x.....x..x....x.x.....x....x..x.'];

function chordPart(s: SectionWriter, bar: number, part: Part, level: number): void {
  const notes = of(part.chords, bar).notes;
  const comp = of(COMPS, part.variant + (bar % 8 >= 6 ? 1 : 0) + (bar >> 3));
  s.at(bar, 0, pad, { note: notes, dur: s.bar, cutoff: 1300, cutoffEnd: 2300 }, { gain: (part.scene === 'velvet' ? 0.22 : 0.13) * level, reverb: 0.3 });
  if (part.scene === 'skip' || part.scene === 'velvet') {
    s.pattern(bar, comp, keys, { note: notes, dur: s.step * 2.2, hard: 0.85 }, { gain: 0.46 * level, reverb: 0.18, echo: 0.1, human: 0.15 });
  } else if (part.scene === 'roller') {
    s.pattern(bar, comp, organ, { note: notes, dur: s.step * 1.2, percussion: 0.7 }, { gain: 0.42 * level, reverb: 0.18, echo: 0.12 });
  } else if (part.scene === 'bump') {
    s.pattern(bar, comp, piano, { note: notes, dur: s.step * 1.5, octave: 0.4 }, { gain: 0.42 * level, reverb: 0.2 });
  } else {
    s.pattern(bar, comp, stab, { note: notes, dur: s.step * 1.1, cutoff: 900, env: 3600, decay: 0.07 }, { gain: 0.34 * level, reverb: 0.3, echo: 0.25 });
  }
}

/** The chopped voice, with a second sound on top when a section peaks. */
function hook(s: SectionWriter, bar: number, part: Part, level: number, doubled: boolean): void {
  const { notes: tones } = of(part.chords, bar);
  // The voice lands on what the keys play; the root may rub against them.
  const over: Chord = { root: tones[0], notes: tones };
  const home = fold(part.key.root, 56) - part.key.root;
  melodyBar(part.hook, bar).forEach((note, i) => {
    const pitch = home + noteOver(part.key, note, over);
    const dur = note.length * s.step * 0.8;
    const gain = level * note.level;
    s.at(bar, note.step, chop, { note: pitch, dur: Math.min(dur, s.step * 3.4), ...of(part.syllables, i + (note.step >= 8 ? 1 : 0)) }, { gain: 0.62 * gain, reverb: 0.2, echo: 0.22, pan: i % 2 ? 0.1 : -0.1 });
    if (part.scene === 'velvet') s.at(bar, note.step, keys, { note: [pitch + 12], dur, hard: 1 }, { gain: 0.24 * gain, reverb: 0.25, echo: 0.2 });
    // Second time round some syllables stutter, as a cut-up voice will.
    if ((bar >> 3) % 2 === 1 && note.length >= 3 && i % 2 === bar % 2) {
      s.at(bar, note.step + 2, chop, { note: pitch, dur: s.step * 0.7, ...of(part.syllables, i) }, { gain: 0.42 * gain, reverb: 0.2, pan: 0.35 });
    }
    if (doubled) s.at(bar, note.step, stab, { note: [pitch, pitch + 12], dur, voices: 5, cutoff: 1500, env: 4200 }, { gain: 0.24 * gain, reverb: 0.2, echo: 0.15 });
  });
}

/** A glassy pluck that talks back to the voice. */
function reply(s: SectionWriter, bar: number, part: Part, level: number): void {
  const tune = melodyBar(part.hook, bar);
  // Only into the holes the tune leaves.
  const steps = [2, 5, 7, 8, 10, 11, 13, 14].filter((step) => tune.every((note) => step >= note.step + Math.min(note.length, 3) || step < note.step - 1));
  steps.slice(0, 4).forEach((step, i) => {
    const notes = of(part.chords, bar).notes;
    const note = notes[(i + part.variant) % notes.length] + 12;
    s.at(bar, step, pluck, { note, dur: s.step * 0.8, cutoff: 1500, env: 4200, decay: 0.08 }, { gain: 0.24 * level, pan: i % 2 ? 0.5 : -0.5, reverb: 0.25, echo: 0.3 });
  });
}

// ---------------------------------------------------------------- sections

function writeWork(s: SectionWriter, song: Part): void {
  const full = s.section.isLastWork && s.workCount > 1;
  dropHit(s, full ? 1.1 : 0.9);
  s.echo({ beats: 0.75, feedback: 0.35 });
  // One chord on the drop itself, before the rhythm starts to dodge it.
  s.at(0, 0, stab, { note: song.chords[0].notes, dur: s.step * 2.5, cutoff: 1200, env: 5000 }, { gain: 0.5, reverb: 0.3, echo: 0.3 });

  const playBar = (phrase: Phrase, bar: number, part: Part): void => {
    const at = bar - phrase.bar;
    const { role } = phrase;
    const hole = role === 'strip' && at < 2;
    drums(s, bar, part, {
      kick: !hole,
      clap: !hole || at === 1,
      hats: true,
      rims: role !== 'main' || at >= 4 || !part.isTheme,
      floor: full && role === 'peak',
      ride: role === 'peak' || full,
    });
    bassline(s, bar, part, hole ? 0.8 : 1);
    chordPart(s, bar, part, hole ? 0.7 : 1);
    // Other tunes hold back for two bars; the theme is there from the drop.
    const sings = part.isTheme ? role !== 'add' || at >= 4 : role !== 'main' || at >= 2;
    if (sings) hook(s, bar, part, hole ? 0.85 : 1, role === 'peak' || full);
    if (role !== 'main' || at >= 4) reply(s, bar, part, 1);
    if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.55 }, { bus: 'fx', gain: 0.28, reverb: 0.1 });
    if (role === 'strip' && at === 2) dropHit(s, 0);
    if (at === phrase.bars - 1 && !phrase.isLast) fill(s, bar, part, (phrase.index + part.variant) % 4);
  };
  const phrases = s.phrases();
  for (const phrase of phrases) {
    // A long section would wear one tune out, so it visits a second and returns.
    const away = phrases.length >= 5 && !phrase.isLast && phrase.index % 4 >= 2;
    for (let bar = phrase.bar; bar < phrase.bar + phrase.bars; bar++) playBar(phrase, bar, away ? { ...song, ...song.second } : song);
  }
}

/** Heard through the wall of the next room: the skip without the weight. */
function pulse(s: SectionWriter, bar: number, part: Part, level: number): void {
  s.pattern(bar, isFour(part.scene) ? 'x...x...x...x...' : of(KICKS, part.variant), kick, { lowpass: 170, click: 0 }, { gain: 0.45 * level, human: 0, duck: 0.6 });
  s.pattern(bar, '4163416341634173', perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.16 * level, pan: -0.25 });
  s.pattern(bar, '....x..o....x..-', perc, { kind: 'rim' }, { gain: 0.2 * level, reverb: 0.35 });
}

function softChords(s: SectionWriter, bar: number, part: Part, level: number): void {
  const item = of(part.chords, bar);
  s.at(bar, 0, pad, { note: item.notes, dur: s.bar, cutoff: 1100, cutoffEnd: 1800 }, { gain: 0.2 * level, reverb: 0.5 });
  s.pattern(bar, 'x.....x....x....', keys, { note: item.notes, dur: s.step * 4, hard: 0.45 }, { gain: 0.4 * level, reverb: 0.4, echo: 0.2 });
  s.at(bar, 0, sub, { note: fold(item.root, 33), dur: s.bar * 0.9, grit: 0.35, punch: 0, decay: 1.6 }, { gain: 0.3 * level });
}

const RIM_ROLL = { rollWith: perc, rollArgs: { kind: 'rim' }, roll: 0.3, gain: 0.26 };

function writeRest(s: SectionWriter, part: Part): void {
  const beats = s.section.beats / 4;
  const build = Math.min(4, Math.max(1, Math.floor(beats / 2)));
  const from = beats - build;
  s.echo({ beats: 0.75, feedback: 0.5 });
  s.play(cymbal, { decay: 0.8 }, s.start, { bus: 'fx', gain: 0.18, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    // Counted back from the drop, so the last chord leads into its first.
    const at = bar - s.bars + 800;
    const shifted: Part = { ...part, chords: part.chords.map((_, i) => of(part.chords, i + at - bar)) };
    const building = bar >= from;
    if (bar < s.bars - 1) pulse(s, bar, part, building ? 0.75 : 1);
    softChords(s, bar, shifted, building ? 0.8 : 1);
    // Only the start of each call, left to echo: the drop has the rest.
    if (at % 2 === 1 && !building) continue;
    const home = fold(part.key.root, 56) - part.key.root;
    melodyBar(part.hook, at).forEach((note, i) => {
      const { notes } = of(part.chords, at);
      const pitch = home + noteOver(part.key, note, { root: notes[0], notes });
      s.at(bar, note.step, chop, { note: pitch, dur: note.length * s.step * 0.8, ...of(part.syllables, i) }, { gain: 0.3 * note.level, reverb: 0.5, echo: 0.4 });
    });
  }
  s.automate('music', 'lowpass', [[0, 7000], [Math.max(0.5, from), 2000], [beats - 0.3, 11000]]);
  s.automate('music', 'highpass', [[from, 60], [beats - 0.25, 600]]);
  s.automate('bass', 'gain', [[from, 1], [beats - 0.5, 0.15]]);
  s.automate('master', 'gain', [[0, 0.8], [from, 0.74], [beats - 0.3, 0.55]]);
  buildUp(s, { ...RIM_ROLL, bars: build, note: part.key.root, air: s.section.beats >= 8 ? 1 : 0.5 });
}

function writeWarmup(s: SectionWriter, part: Part): void {
  const leads = s.next?.kind === 'work';
  const build = leads ? Math.min(4, Math.floor(s.bars / 2)) : 0;
  const end = s.section.beats / 4;
  for (let bar = 0; bar < s.bars; bar++) {
    const u = s.bars > 1 ? bar / (s.bars - 1) : 1;
    const grown = Math.floor((Math.floor(bar / 4) * 32) / Math.max(8, s.bars));
    const building = leads && bar >= s.bars - build;
    if (grown < 1 || building) pulse(s, bar, part, building ? 0.8 : 1);
    else drums(s, bar, part, { kick: true, clap: grown >= 3, hats: grown >= 2, rims: grown >= 4 });
    softChords(s, bar, part, 1 - 0.4 * u);
    if (grown >= 2 && !building) bassline(s, bar, part, 0.8);
    if (grown >= 4 && !building) chordPart(s, bar, part, 0.7);
    if (grown >= 5 || (grown >= 1 && bar % 4 >= 2)) hook(s, bar, part, building ? 0.35 : 0.5, false);
  }
  s.automate('music', 'lowpass', [[0, 800], [end * 0.6, 5000], [end - build, 9000], ...(leads ? [[end - build + 0.1, 1600] as const, [end, 11000] as const] : [])]);
  s.automate('master', 'gain', [[0, 0.5], [end * 0.7, 0.72], [end, leads ? 0.58 : 0.8]]);
  if (leads) buildUp(s, { ...RIM_ROLL, bars: build, note: part.key.root });
}

function writeCooldown(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  s.echo({ beats: 0.75, feedback: 0.5 });
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.22, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.35) drums(s, bar, part, { kick: true, clap: u < 0.25, hats: true });
    else if (u < 0.8) pulse(s, bar, part, 1 - u * 0.6);
    softChords(s, bar, part, 1);
    if (u < 0.35) bassline(s, bar, part, lerp(0.7, 0.4, u / 0.35));
    if (bar % 8 < 4) hook(s, bar, part, 0.34, false);
  }
  s.automate('music', 'lowpass', [[0, 6000], [end, 1200]]);
  s.automate('master', 'gain', [[0, 0.7], [end * 0.5, 0.55], [Math.max(end * 0.6, end - 8), 0.45], [end, 0]]);
}

export const garage: Style<GarageSong> = {
  id: 'garage',
  name: 'UK Garage',
  description: 'Skippy 2-step and 4x4 with organ bass, warm chords and chopped vocals',
  bpm: { min: 130, ideal: 132, max: 135 },
  mix: {
    buses: {
      kick: { gain: 0.95 },
      drums: { gain: 1.1, drive: 0.25 },
      bass: { gain: 1, duck: 0.8, duckBeats: 0.32, eq: [{ type: 'peak', frequency: 260, gainDb: -3, q: 0.8 }] },
      music: { gain: 0.76, duck: 0.45, duckBeats: 0.5, eq: [{ type: 'highpass', frequency: 150 }, { type: 'peak', frequency: 330, gainDb: -3.5, q: 0.7 }] },
    },
    reverb: { seconds: 1.5 },
    glue: 0.5,
    level: -5.5,
    push: 1,
    eq: [{ type: 'highshelf', frequency: 6500, gainDb: 2 }, { type: 'peak', frequency: 3500, gainDb: 2, q: 0.7 }],
  },
  song: writeSong,
  compose(s, song) {
    const { section, nextWork } = s;
    const number = section.kind === 'work' ? section.workNumber : nextWork ? nextWork.workNumber : 1;
    const part = song.parts[Math.max(0, number - 1)];
    s.swing = part.swing;
    if (section.kind === 'work') writeWork(s, part);
    else if (section.kind === 'warmup') writeWarmup(s, part);
    else if (section.kind === 'cooldown') writeCooldown(s, part);
    else writeRest(s, part);
  },
};
