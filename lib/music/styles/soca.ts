/**
 * Soca: groovy soca near 120 or power soca near 160, chosen by the seed.
 *
 * Under everything runs the engine room: a kick on every beat, a snare that
 * plays across it (the "a" of one, the "and" of two, twice a bar), congas and
 * the iron. On top a brass line calls and a steelpan or a crowd answers, over
 * a bouncing bass and bright major chords.
 */

import {
  TAU, adsr, clamp, decay, drive, eq, fadeEnds, filter, hz, lerp, mixInto, noise, normalize, shape, stack, stereo,
} from '../dsp';
import type { TempoRange } from '../grid';
import { bass, clap, cymbal, hat, kick, pad, perc, piano, pluck, snare, stab, sub, tom, vox, type Vowel } from '../instruments';
import { defineInstrument } from '../render';
import {
  buildUp, degreeNote, develop, dropHit, fold, melodyBar, noteOver, progression, transpose,
  type Chord, type Key, type Melody, type MelodyNote, type Phrase, type SectionWriter, type SongContext, type Style,
} from '../style';

// ---------------------------------------------------------------- sounds

interface PanArgs {
  note: number;
  dur: number;
  /** 0 a soft mallet .. 1 played for the back of the yard. */
  hard?: number;
}

/**
 * Tenor steelpan by modes. A tuner sets the note, its octave and its twelfth
 * on one patch of steel. Energy leaks from the first into the others, so they
 * swell in late and the note opens up after the strike; each upper mode is a
 * close pair, and the pair beats. Short clanging modes are the steel around it.
 */
const pan = defineInstrument<PanArgs>('soca.pan', ({ note, dur, hard = 0.75 }, { sampleRate, rng }) => {
  const release = 0.14;
  const sound = stereo(dur + release, sampleRate);
  const { left, right } = sound;
  const f = hz(note);
  const length = 2 ** ((72 - note) / 30);
  // Ratio, level, seconds to swell, seconds to die, beat in Hz, side.
  const modes = [
    [1, 1, 0.0015, 0.42, 0, 0], [2, 0.62 + 0.3 * hard, 0.014, 0.34, 1.7, 0.25], [3, 0.34 * hard + 0.1, 0.02, 0.22, 2.6, -0.3],
    [4.01, 0.3 * hard, 0.009, 0.15, 3.4, 0.35], [5.04, 0.16 * hard, 0.006, 0.1, 5, -0.4], [6.3, 0.13 * hard, 0.001, 0.045, 0, 0.3],
    [8.17, 0.1 * hard, 0.001, 0.028, 0, -0.2],
  ];
  for (const [ratio, level, rise, ring, beat, side] of modes) {
    if (f * ratio > 12000) continue;
    const phase = rng();
    for (let i = 0; i < left.length; i++) {
      const t = i / sampleRate;
      // Steel struck hard sounds a hair sharp until it settles.
      const at = f * ratio * (t + 0.00025 * hard * (1 - Math.exp(-t / 0.03)));
      const pair = beat > 0 ? 0.72 + 0.28 * Math.cos(TAU * beat * t) : 1;
      const y = Math.sin(TAU * (at + (ratio === 1 ? 0 : phase))) * level * pair * (1 - Math.exp(-t / rise)) * Math.exp(-t / (ring * length));
      left[i] += y * (1 - side);
      right[i] += y * (1 + side);
    }
  }
  const mallet = stereo(0.03, sampleRate);
  noise(mallet, rng);
  filter(mallet, sampleRate, 'bandpass', 1900, 0.8);
  shape(mallet, sampleRate, (t) => decay(t, 0.004) * (0.3 + 0.5 * hard));
  mixInto(sound, mallet);
  shape(sound, sampleRate, (t) => 0.5 * (t < dur ? 1 : Math.max(0, 1 - (t - dur) / release) ** 2));
  drive(sound, 1.5);
  fadeEnds(sound, sampleRate, 0.0005, 0.01);
  return sound;
});

interface BrassArgs {
  note: readonly number[];
  dur: number;
  /** Falls off the end of the note, as a section does when it is having fun. */
  fall?: boolean;
}

/** Trumpets over a trombone: lips first, then the bell opens. */
const brass = defineInstrument<BrassArgs>('soca.brass', ({ note, dur, fall = false }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.06, sampleRate);
  const bend = (t: number): number => {
    const scoop = -0.9 * decay(t, 0.016);
    const drop = fall ? -5 * clamp((t - dur * 0.45) / (dur * 0.6), 0, 1) ** 2 : 0;
    return 2 ** ((scoop + drop + 0.12 * clamp((t - 0.2) / 0.2, 0, 1) * Math.sin(TAU * 5.3 * t)) / 12);
  };
  for (const n of note) stack(sound, sampleRate, hz(n), rng, { voices: 3, detune: 8, width: 0.8, bend });
  filter(sound, sampleRate, 'lowpass', (t) => 700 + 5600 * (1 - Math.exp(-t / 0.014)) * (0.55 + 0.45 * decay(t, 0.1)), 0.9, 4);
  eq(sound, sampleRate, { type: 'peak', frequency: 1250, gainDb: 5, q: 0.9 }, { type: 'peak', frequency: 2700, gainDb: 3, q: 1.2 });
  filter(sound, sampleRate, 'highpass', 200);
  const level = 1 / Math.sqrt(note.length);
  shape(sound, sampleRate, (t) => level * adsr(t, dur, 0.005, 0.12, 0.7, 0.06) * (fall ? 1 - 0.7 * clamp((t - dur * 0.45) / (dur * 0.6), 0, 1) : 1));
  drive(sound, 1.8);
  fadeEnds(sound, sampleRate, 0.001, 0.01);
  return sound;
});

/** The iron: a brake drum and a bolt. `open` rings, the other hand chokes. */
const iron = defineInstrument<{ tone?: number; open?: boolean }>('soca.iron', ({ tone = 930, open = false }, { sampleRate, rng }) => {
  const ring = open ? 0.11 : 0.032;
  const sound = stereo(ring * 5 + 0.02, sampleRate);
  const { left, right } = sound;
  for (const [ratio, level] of [[1, 0.8], [1.52, 0.55], [2.31, 1], [2.94, 0.7], [4.13, 0.6], [5.47, 0.42], [7.2, 0.25]]) {
    const f = tone * ratio;
    const phase = rng();
    const side = rng() * 0.6 - 0.3;
    for (let i = 0; i < left.length; i++) {
      const t = i / sampleRate;
      const y = Math.sin(TAU * (f * t + phase)) * level * Math.exp(-t / (ring / (0.7 + 0.18 * ratio)));
      left[i] += y * (1 - side);
      right[i] += y * (1 + side);
    }
  }
  const hit = stereo(0.02, sampleRate);
  noise(hit, rng);
  filter(hit, sampleRate, 'highpass', 3500);
  shape(hit, sampleRate, (t) => decay(t, 0.002) * 1.5);
  mixInto(sound, hit);
  drive(sound, 1.3);
  fadeEnds(sound, sampleRate, 0.0003, 0.02);
  return normalize(sound, 0.8);
});

interface CrowdArgs {
  note: number;
  dur: number;
  vowel: Vowel;
  to: Vowel;
}

/** The front of the truck: men, women and a few who missed the note. */
const crowd = defineInstrument<CrowdArgs>('soca.crowd', ({ note, dur, vowel, to }, context) => {
  const sound = stereo(dur + 0.12, context.sampleRate);
  for (const [up, size, late, level] of [[0, 0.86, 0, 1], [0.12, 1.08, 0.009, 0.8], [11.9, 1.16, 0.004, 0.5], [-0.15, 0.95, 0.016, 0.7]]) {
    const voice = vox.render({ note: note + up, dur, vowel, to, size, scoop: 2.5, breath: 0.35, release: 0.1 }, context);
    mixInto(sound, voice, level * 0.55, late, context.sampleRate);
  }
  filter(sound, context.sampleRate, 'highpass', 200);
  fadeEnds(sound, context.sampleRate, 0.001, 0.01);
  return sound;
});

const swell = defineInstrument<{ dur: number }>('soca.swell', ({ dur }, context) => {
  const { left, right } = cymbal.render({ decay: dur / 4, bright: 2800 }, context);
  return normalize({ left: left.slice().reverse(), right: right.slice().reverse() }, 0.8);
});

// ---------------------------------------------------------------- the song

/** Who leads: steelpan, the horns, a bright synth, or the engine room. */
type SceneId = 'pan' | 'brass' | 'lime' | 'road';

/** Two bars of notes, lengths in 16ths. */
type Cell = readonly (readonly [step: number, degree: number, length: number])[];

interface Part {
  scene: SceneId;
  power: boolean;
  key: Key;
  move: readonly number[];
  chords: Chord[];
  hook: Melody;
  isTheme: boolean;
  variant: number;
  line: Cell;
  shout: readonly [Vowel, Vowel];
  /** Where a long section goes for a change, in the same key and chords. */
  second: Pick<Part, 'scene' | 'hook' | 'line'>;
}

interface SocaSong {
  parts: Part[];
}

const MOVES: readonly (readonly number[])[] = [
  [0, 3, 4, 3], [0, 4, 5, 3], [0, 3, 0, 4], [5, 3, 0, 4], [0, 0, 3, 4], [3, 4, 0, 5], [0, 5, 3, 4], [0, 3, 1, 4],
];

/** Hooks in a major key: the first two bars call, the next two answer. */
const HOOKS: readonly { call: Cell; answer: Cell }[] = [
  {
    call: [[0, 4, 2], [3, 4, 2], [6, 4, 1], [8, 5, 2], [11, 4, 2], [14, 2, 2], [16, 4, 5]],
    answer: [[0, 2, 2], [3, 2, 2], [6, 2, 1], [8, 3, 2], [11, 2, 2], [14, 1, 2], [16, 0, 5]],
  },
  {
    call: [[0, 7, 3], [3, 6, 3], [6, 4, 2], [11, 4, 2], [14, 5, 2], [16, 6, 3], [19, 5, 3], [22, 4, 5]],
    answer: [[0, 4, 3], [3, 5, 3], [6, 4, 2], [11, 2, 2], [14, 1, 2], [16, 2, 3], [19, 1, 3], [22, 0, 5]],
  },
  {
    call: [[0, 0, 2], [2, 2, 1], [3, 4, 3], [8, 4, 2], [10, 5, 1], [11, 7, 3], [16, 5, 2], [19, 4, 2], [22, 2, 4]],
    answer: [[0, 7, 2], [2, 5, 1], [3, 4, 3], [8, 2, 2], [10, 4, 1], [11, 2, 3], [16, 1, 2], [19, 2, 2], [22, 0, 4]],
  },
  {
    call: [[2, 4, 1], [3, 4, 2], [6, 7, 3], [10, 4, 1], [11, 4, 2], [14, 8, 3], [18, 7, 1], [19, 5, 2], [22, 4, 4]],
    answer: [[2, 4, 1], [3, 4, 2], [6, 5, 3], [10, 4, 1], [11, 2, 2], [14, 3, 3], [18, 2, 1], [19, 1, 2], [22, 0, 4]],
  },
  {
    call: [[0, 9, 2], [3, 9, 1], [4, 8, 2], [6, 7, 3], [11, 7, 2], [14, 8, 2], [16, 9, 2], [19, 11, 2], [22, 9, 5]],
    answer: [[0, 9, 2], [3, 9, 1], [4, 8, 2], [6, 7, 3], [11, 5, 2], [14, 4, 2], [16, 5, 2], [19, 6, 2], [22, 7, 5]],
  },
  {
    call: [[0, 2, 1], [2, 2, 1], [4, 2, 1], [6, 4, 2], [8, 3, 1], [10, 3, 1], [12, 3, 1], [14, 5, 2], [16, 4, 2], [19, 4, 2], [22, 7, 5]],
    answer: [[0, 7, 1], [2, 7, 1], [4, 7, 1], [6, 5, 2], [8, 5, 1], [10, 5, 1], [12, 5, 1], [14, 4, 2], [16, 2, 2], [19, 1, 2], [22, 0, 5]],
  },
];

/** Bass over each chord's root, two bars: it lands with the snare. */
const LINES: Record<'groovy' | 'power', readonly Cell[]> = {
  groovy: [
    [[0, 0, 2.5], [3, 0, 2], [6, 4, 1.6], [8, 7, 1.6], [11, 4, 2], [14, 2, 1.6], [16, 0, 2.5], [19, 0, 2], [22, 4, 1.6], [24, 7, 1], [26, 5, 1], [27, 4, 2], [30, 1, 1.6]],
    [[0, 0, 1.6], [3, 0, 1], [4, 0, 1.6], [6, 7, 2], [11, 0, 1], [12, 0, 1.6], [14, 4, 1.6], [16, 0, 1.6], [19, 0, 1], [20, 0, 1.6], [22, 7, 2], [27, 5, 1], [28, 4, 1.6], [30, 2, 1.6]],
    [[0, 0, 3], [6, 0, 1], [7, 2, 1], [8, 4, 2.6], [11, 0, 2.6], [14, 7, 1.6], [16, 0, 3], [22, 4, 1], [23, 5, 1], [24, 4, 2.6], [27, 2, 2], [30, 1, 1.6]],
  ],
  // At this speed the bass bounces on the eighths and jumps an octave.
  power: [
    [[0, 0, 1.7], [3, 0, 1.6], [6, 7, 1.6], [8, 0, 1.7], [11, 0, 1.6], [14, 4, 1.6], [16, 0, 1.7], [19, 0, 1.6], [22, 7, 1.6], [24, 4, 1.7], [27, 2, 1.6], [30, 1, 1.6]],
    [[0, 0, 1.6], [2, 7, 1.4], [4, 0, 1.6], [6, 7, 1.4], [8, 0, 1.6], [10, 7, 1.4], [12, 4, 1.6], [14, 5, 1.4], [16, 0, 1.6], [18, 7, 1.4], [20, 0, 1.6], [22, 7, 1.4], [24, 4, 1.6], [26, 4, 1.4], [28, 2, 1.6], [30, 1, 1.4]],
    [[0, 0, 2.6], [3, 4, 2.6], [6, 7, 1.7], [8, 0, 2.6], [11, 4, 2.6], [14, 5, 1.7], [16, 0, 2.6], [19, 4, 2.6], [22, 7, 1.7], [24, 5, 1.6], [26, 4, 1.6], [28, 2, 1.6], [30, 1, 1.6]],
  ],
};

const of = <T,>(items: readonly T[], index: number): T => items[((index % items.length) + items.length) % items.length];

function writeHook(rng: SongContext['rng'], index: number): Melody {
  const { call, answer } = of(HOOKS, index);
  const reply = rng.chance(0.35) ? rng.pick(HOOKS).answer : answer;
  const lift = rng.pick([0, 1, 2]);
  const ending = rng.pick([0, 0, 7, 4]);
  const notes: MelodyNote[] = [];
  [call, answer, call, reply].forEach((cell, k) => {
    cell.forEach(([step, degree, length], i) => {
      const last = k === 3 && i === cell.length - 1;
      const late = k === 2 && i >= cell.length - 3;
      notes.push({ step: k * 32 + step, length, degree: last ? ending : degree + (late ? lift : 0), level: step % 8 === 0 ? 1 : 0.88 });
    });
  });
  return { bars: 8, notes };
}

/** The same chords with the middle two swapped, every third time round. */
const turned = (move: readonly number[], round: number): readonly number[] =>
  round % 3 === 2 ? [move[0], move[2], move[1], move[3]] : move;

function writeSong({ rng, grid, workCount }: SongContext): SocaSong {
  const power = (grid.sections[0]?.bpm ?? 120) > 140;
  const key: Key = { root: 60 + rng.int(-5, 5), scale: 'major' };
  const themeScene = rng.pick<SceneId>(power ? ['brass', 'brass', 'lime', 'pan'] : ['pan', 'pan', 'brass', 'lime']);
  const others = rng.shuffle((['pan', 'brass', 'lime', 'road'] as const).filter((scene) => scene !== themeScene));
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
    const partKey = transpose(key, isTheme ? (isLast && workCount > 1 ? 2 : 0) : own.pick([0, 5, -2, 3]));
    const move = isTheme ? turned(moves[0], round) : of(moves, 1 + ((fresh - 1) % (moves.length - 1)));
    return {
      scene: isTheme ? themeScene : of(others, fresh - 1),
      power,
      key: partKey,
      move,
      chords: progression(partKey, move, taste.pick(['triad', 'add9', 'triad']), 57, 76),
      hook: isTheme ? develop(own.fork('develop'), theme, round, move) : writeHook(own.fork('hook'), of(hookOrder, 1 + ((fresh - 1) % (HOOKS.length - 1)))),
      isTheme,
      variant: taste.int(0, 11) + round,
      line: taste.pick(LINES[power ? 'power' : 'groovy']),
      shout: taste.pick<readonly [Vowel, Vowel]>([['e', 'i'], ['o', 'o'], ['a', 'i'], ['o', 'u']]),
      second: {
        scene: of(others, fresh + 1),
        hook: writeHook(own.fork('second'), of(hookOrder, fresh + 3)),
        line: own.pick(LINES[power ? 'power' : 'groovy']),
      },
    };
  });
  return { parts };
}

// ---------------------------------------------------------------- the engine room

const IRONS = ['x.oxx.oxx.oxx.oo', 'x.xx.xx.x.xx.xx.', 'xoo.xoo.xoo.xoxo'];
const OPEN_IRONS = ['..x...x...x...x.', '....x.......x...', '......x.......x.'];
const CONGAS = ['..o..xx...o..xx.', 'o..x..x.o..x.xx.', '..xx..o...xx..x.'];

interface Layers {
  kick?: boolean;
  snare?: boolean;
  hats?: boolean;
  iron?: boolean;
  congas?: boolean;
  clap?: boolean;
  ride?: boolean;
}

function drums(s: SectionWriter, bar: number, part: Part, on: Layers): void {
  const { power } = part;
  // The kick and the snare are the road; the engine room moves every phrase.
  const variant = part.variant + (bar >> 3);
  if (on.kick) {
    s.pattern(bar, 'x...x...x...x...', kick, { tone: power ? 50 : 48, decay: power ? 0.085 : 0.1, hold: power ? 0.03 : 0.045 }, { gain: 0.92, human: 0 });
    if (!power && bar % 2 === 1) s.at(bar, 14, kick, { tone: 50, decay: 0.06 }, { gain: 0.45, duck: 0.5 });
  }
  if (on.snare) {
    // The line that says soca, whatever else is going on.
    s.pattern(bar, bar % 4 === 3 ? '...x..x....x..xo' : '...x..x....x..x.', snare, { tone: 235, decay: power ? 0.03 : 0.045, body: 0.5, bright: 1500 }, { gain: 0.52, human: 0.05, reverb: 0.08 });
    s.pattern(bar, '-.-.-.-.-.-.-.--', snare, { tone: 250, decay: 0.02, body: 0.2, bright: 2600 }, { gain: 0.2, human: 0.35 });
  }
  if (on.clap) s.pattern(bar, '....x.......x...', clap, { decay: 0.035, body: 0.1, spread: 0.7 }, { gain: 0.36, human: 0.05, reverb: 0.12 });
  if (on.hats) {
    s.pattern(bar, '..x...x...x...x.', hat, { decay: power ? 0.06 : 0.08, metal: 0.35, bright: 6800 }, { gain: 0.36, human: 0.06 });
    s.pattern(bar, power ? '7364736473647364' : '6253625362536254', perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.26, pan: -0.32, human: 0.2 });
  }
  if (on.iron) {
    s.pattern(bar, of(IRONS, variant), iron, {}, { gain: 0.3, pan: 0.38, human: 0.2, reverb: 0.08 });
    s.pattern(bar, of(OPEN_IRONS, variant), iron, { tone: 1180, open: true }, { gain: 0.2, pan: 0.38, human: 0.1, reverb: 0.1 });
  }
  if (on.congas) {
    s.pattern(bar, of(CONGAS, variant), tom, { tone: 215, decay: 0.09, slap: 0.9, drive: 1.1 }, { gain: 0.32, pan: -0.35, human: 0.2, reverb: 0.1 });
    s.pattern(bar, bar % 2 ? '..........x.x...' : '..........x.....', tom, { tone: 150, decay: 0.13, slap: 0.5, drive: 1.1 }, { gain: 0.36, pan: -0.25, human: 0.1, reverb: 0.1 });
  }
  if (on.ride) s.pattern(bar, 'x.o.x.o.x.o.x.o.', perc, { kind: 'tambourine' }, { gain: 0.17, pan: 0.2 });
}

/** Rolls that tell the road what is coming. */
function fill(s: SectionWriter, bar: number, part: Part, kind: number): void {
  if (kind === 0) s.pattern(bar, '........oxoxxxxX', snare, { tone: 235, decay: 0.045 }, { gain: 0.44, reverb: 0.14 });
  else if (kind === 1) {
    for (const [step, tone] of [[8, 240], [9, 240], [10, 200], [11, 200], [12, 160], [13, 160], [14, 120], [15, 120]]) {
      s.at(bar, step, tom, { tone, decay: 0.1, slap: 0.7 }, { gain: 0.46, pan: (tone - 180) / 100, reverb: 0.15 });
    }
  } else if (kind === 2) {
    // The whole band stops on the snare rhythm.
    const { notes } = of(part.chords, bar);
    for (const step of [8, 11, 14]) s.at(bar, step, brass, { note: notes.slice(0, 3).map((n) => n + 12), dur: s.step * 1.4 }, { gain: 0.42, reverb: 0.2 });
  } else s.pattern(bar, '........x.xx.xxx', iron, { open: true }, { gain: 0.34, pan: 0.2, reverb: 0.2 });
  s.endAt(swell, { dur: s.bar }, s.time(bar + 1), { bus: 'fx', gain: 0.2, ring: true });
}

// ---------------------------------------------------------------- bass, chords, hook

function bassline(s: SectionWriter, bar: number, part: Part, level: number): void {
  const degree = of(part.move, bar);
  const root = fold(of(part.chords, bar).root, 29);
  const next = fold(of(part.chords, bar + 1).root, 29);
  const half = (bar % 2) * 16;
  for (const [at, over, length] of part.line) {
    if (at < half || at >= half + 16) continue;
    // The last note of the second bar walks into the next chord.
    const note = at >= 30 ? next + (next > root ? -2 : 2) : root + degreeNote(part.key, degree + over) - degreeNote(part.key, degree);
    s.at(bar, at - half, bass, {
      note, dur: length * s.step * 0.86, cutoff: 280, env: part.power ? 2400 : 1800, decay: 0.06, drive: 1.6, sub: 0.85, wave: part.scene === 'lime' ? 'square' : 'saw',
    }, { gain: (over === 7 ? 0.5 : 0.6) * level });
  }
}

const STRUMS = ['..x..x....x..x..', '..xx..x...xx..x.', '..x...x...x..xx.', '...x..x....x..x.'];

function chordPart(s: SectionWriter, bar: number, part: Part, level: number): void {
  const { notes } = of(part.chords, bar);
  const strum = of(STRUMS, part.variant + (bar % 8 >= 6 ? 1 : 0) + (bar >> 3));
  s.at(bar, 0, pad, { note: notes, dur: s.bar, cutoff: 1500, cutoffEnd: 2300 }, { gain: 0.1 * level, reverb: 0.3 });
  if (part.scene === 'pan' || part.scene === 'road') {
    // Second pans strum the chord, a hair apart like two sticks.
    [...strum].forEach((mark, step) => {
      if (mark !== 'x') return;
      notes.slice(-3).forEach((note, i) => s.play(pan, { note, dur: s.step * 1.4, hard: 0.5 }, s.time(bar, step) + i * 0.007, { gain: 0.22 * level, pan: -0.35 + i * 0.12, reverb: 0.15 }));
    });
  } else if (part.scene === 'brass') {
    s.pattern(bar, strum, piano, { note: notes, dur: s.step * 1.3, octave: 0.4 }, { gain: 0.32 * level, reverb: 0.15, human: 0.1 });
  } else {
    s.pattern(bar, strum, stab, { note: notes, dur: s.step * 1.2, cutoff: 1100, env: 4200, decay: 0.08 }, { gain: 0.3 * level, reverb: 0.18, echo: 0.1 });
  }
}

/** One steelpan note; a long one is rolled, as no pan can hold a note. */
function panNote(s: SectionWriter, bar: number, step: number, pitch: number, dur: number, gain: number): void {
  // A tenor pan stops near the F two octaves and a half above middle C.
  const note = pitch > 89 ? pitch - 12 : pitch;
  const wet = { reverb: 0.2, echo: 0.12 };
  if (dur < s.step * 3.6) {
    s.at(bar, step, pan, { note, dur }, { gain, pan: 0.08, ...wet });
    return;
  }
  const count = Math.round(dur / 0.066);
  const gap = dur / count;
  for (let i = 0; i < count; i++) {
    const last = i === count - 1;
    s.play(pan, { note, dur: last ? 0.24 : gap * 1.3, hard: i === 0 ? 0.75 : 0.45 }, s.time(bar, step) + i * gap, { gain: gain * (i === 0 ? 1 : 0.42 + 0.2 * (i / count)), pan: i % 2 ? 0.16 : 0, ...wet });
  }
}

/** The tune, passed between the horns, the pan, the synth and the crowd. */
function hook(s: SectionWriter, bar: number, part: Part, level: number, all: boolean): void {
  const over = of(part.chords, bar);
  const home = fold(part.key.root, 55) - part.key.root;
  const isCall = bar % 4 < 2;
  const tune = melodyBar(part.hook, bar);
  tune.forEach((note, i) => {
    const pitch = home + noteOver(part.key, note, over);
    const dur = note.length * s.step * 0.86;
    const gain = level * note.level;
    // Second time round the pan runs up into the long notes.
    if ((bar >> 3) % 2 === 1 && note.length >= 4 && note.step >= 2 && part.scene !== 'lime') {
      for (const back of [2, 1]) panNote(s, bar, note.step - back, home + degreeNote(part.key, note.degree - back) + 12, s.step * 0.9, 0.4 * gain);
    }
    const horns = part.scene === 'brass' || (part.scene === 'road' && isCall);
    if (horns && (isCall || all || part.isTheme)) {
      const third = fold(over.notes[1], pitch - 11);
      s.at(bar, note.step, brass, { note: pitch - third < 3 ? [pitch, pitch - 12] : [pitch, third, pitch - 12], dur, fall: note.length >= 4 && i === tune.length - 1 }, { gain: 0.5 * gain, reverb: 0.2, echo: 0.06 });
    }
    if (part.scene === 'pan' || (part.scene === 'brass' && !isCall) || (part.scene === 'road' && !isCall)) panNote(s, bar, note.step, pitch + 12, dur, 0.62 * gain);
    if (part.scene === 'lime') {
      s.at(bar, note.step, pluck, { note: pitch, dur, cutoff: 1900, env: 5200, over: 0.5, decay: 0.12 }, { gain: 0.46 * gain, reverb: 0.2, echo: 0.2 });
    }
    if (all && part.scene !== 'brass') s.at(bar, note.step, brass, { note: [pitch, pitch - 12], dur }, { gain: 0.27 * gain, reverb: 0.2 });
    if (all && part.scene === 'brass' && isCall) panNote(s, bar, note.step, pitch + 12, Math.min(dur, s.step * 3), 0.34 * gain);
  });
}

/** Hands up on the off-beats: only where the tune leaves a hole. */
function shouts(s: SectionWriter, bar: number, part: Part, level: number): void {
  if (bar % 2 === 0) return;
  const note = fold(of(part.chords, bar).root, 55);
  const [vowel, to] = part.shout;
  const steps = of([[10, 14], [12], [8, 11, 14], [14]], part.variant + (bar >> 1));
  for (const step of steps) s.at(bar, step, crowd, { note, dur: s.beat * 0.45, vowel, to }, { gain: 0.42 * level, reverb: 0.3, echo: 0.1 });
}

/** The low horns answer in the holes, short and grinning. */
function reply(s: SectionWriter, bar: number, part: Part, level: number): void {
  const tune = melodyBar(part.hook, bar);
  // Only into the holes the tune leaves.
  const steps = [2, 5, 7, 8, 10, 11, 13, 14].filter((step) => tune.every((note) => step >= note.step + Math.min(note.length, 3) || step < note.step - 1));
  steps.slice(0, 4).forEach((step, i) => {
    const { notes } = of(part.chords, bar);
    const note = fold(notes[(i + part.variant) % notes.length], 57);
    s.at(bar, step, brass, { note: [note], dur: s.step * 0.9 }, { gain: 0.22 * level, pan: -0.3, reverb: 0.15 });
  });
}

// ---------------------------------------------------------------- sections

function writeWork(s: SectionWriter, song: Part): void {
  const full = s.section.isLastWork && s.workCount > 1;
  dropHit(s, full ? 1.1 : 0.9);
  s.echo({ beats: 0.75, feedback: 0.3 });

  s.at(0, 0, brass, { note: song.chords[0].notes.slice(0, 3), dur: s.step * 3 }, { gain: 0.42, reverb: 0.3 });

  const playBar = (phrase: Phrase, bar: number, part: Part): void => {
    const at = bar - phrase.bar;
    const { role } = phrase;
    // The breakdown: engine room and voices, then everybody again.
    const hole = role === 'strip' && at < 4;
    const peak = role === 'peak' || full;
    drums(s, bar, part, {
      kick: true,
      snare: !hole || at >= 2,
      clap: part.power || peak || hole,
      hats: !hole,
      iron: role !== 'main' || at >= 4 || part.scene === 'road' || part.isTheme,
      congas: role !== 'main' || !part.power,
      ride: peak,
    });
    bassline(s, bar, part, hole ? 0.8 : 1);
    if (!hole) chordPart(s, bar, part, 1);
    const sings = part.isTheme || role !== 'main' || at >= 2;
    if (sings && !hole) hook(s, bar, part, 1, peak);
    if (hole || peak || (role === 'add' && at >= 4) || part.scene === 'lime') shouts(s, bar, part, hole ? 1.3 : 1);
    if (!hole && (role !== 'main' || at >= 4)) reply(s, bar, part, 1);
    if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.55 }, { bus: 'fx', gain: 0.28, reverb: 0.1 });
    if (role === 'strip' && at === 4) dropHit(s, 0);
    if (at === phrase.bars - 1 && !phrase.isLast) fill(s, bar, part, (phrase.index + part.variant) % 4);
  };
  const phrases = s.phrases();
  for (const phrase of phrases) {
    // A long section would wear one tune out, so it visits a second and returns.
    const away = phrases.length >= 5 && !phrase.isLast && phrase.index % 4 >= 2;
    for (let bar = phrase.bar; bar < phrase.bar + phrase.bars; bar++) playBar(phrase, bar, away ? { ...song, ...song.second } : song);
  }
}

/** The band a street away: you still know what it is. */
function pulse(s: SectionWriter, bar: number, part: Part, level: number): void {
  s.pattern(bar, 'x...x...x...x...', kick, { lowpass: 170, click: 0 }, { gain: 0.42 * level, human: 0, duck: 0.6 });
  s.pattern(bar, '...x..x....x..x.', perc, { kind: 'rim', tone: 1500 }, { gain: 0.24 * level, reverb: 0.3 });
  s.pattern(bar, '6253625362536254', perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.15 * level, pan: -0.25 });
}

function soft(s: SectionWriter, bar: number, at: number, part: Part, level: number): void {
  const item = of(part.chords, at);
  s.at(bar, 0, pad, { note: item.notes, dur: s.bar, cutoff: 1200, cutoffEnd: 1900 }, { gain: 0.2 * level, reverb: 0.5 });
  s.at(bar, 0, sub, { note: fold(item.root, 33), dur: s.bar * 0.9, grit: 0.35, punch: 0, decay: 1.4 }, { gain: 0.3 * level });
  const home = fold(part.key.root, 55) - part.key.root;
  for (const note of melodyBar(part.hook, at)) {
    panNote(s, bar, note.step, home + noteOver(part.key, note, item) + 12, note.length * s.step * 0.9, 0.36 * note.level * level);
  }
}

const ROLL = { rollWith: snare, rollArgs: { tone: 235, decay: 0.04, body: 0.4, bright: 2000 }, roll: 0.26, gain: 0.26 };

function writeRest(s: SectionWriter, part: Part): void {
  const beats = s.section.beats / 4;
  const build = Math.min(4, Math.max(1, Math.floor(beats / 2)));
  const from = beats - build;
  s.echo({ beats: 0.75, feedback: 0.45 });
  s.play(cymbal, { decay: 0.8 }, s.start, { bus: 'fx', gain: 0.18, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    const building = bar >= from;
    // Counted back from the drop, so the last chord leads into its first.
    const at = bar - s.bars + 800;
    if (bar < s.bars - 1) pulse(s, bar, part, building ? 0.8 : 1);
    soft(s, bar, at, part, building ? 0.75 : 1);
    if (building && s.bars > 4) shouts(s, bar, { ...part, chords: [of(part.chords, at)] }, 0.5);
  }
  s.automate('music', 'lowpass', [[0, 7000], [Math.max(0.5, from), 2200], [beats - 0.3, 11000]]);
  s.automate('music', 'highpass', [[from, 60], [beats - 0.25, 600]]);
  s.automate('bass', 'gain', [[from, 1], [beats - 0.5, 0.15]]);
  s.automate('master', 'gain', [[0, 0.95], [from, 0.92], [beats - 0.3, 0.8]]);
  buildUp(s, { ...ROLL, bars: build, note: part.key.root, air: s.section.beats >= 8 ? 1 : 0.5 });
}

function writeWarmup(s: SectionWriter, part: Part): void {
  const leads = s.next?.kind === 'work';
  const build = leads ? Math.min(4, Math.floor(s.bars / 2)) : 0;
  const end = s.section.beats / 4;
  for (let bar = 0; bar < s.bars; bar++) {
    const u = s.bars > 1 ? bar / (s.bars - 1) : 1;
    const grown = Math.floor((Math.floor(bar / 4) * 32) / Math.max(8, s.bars));
    const building = leads && bar >= s.bars - build;
    if (grown < 1 || building) pulse(s, bar, part, 1);
    else drums(s, bar, part, { kick: true, snare: grown >= 2, hats: grown >= 3, iron: grown >= 4, congas: grown >= 1 });
    if (grown < 5 || building) soft(s, bar, bar, part, building ? 0.7 : lerp(1, 0.7, u));
    if (grown >= 3 && !building) bassline(s, bar, part, 0.8);
    if (grown >= 4 && !building) chordPart(s, bar, part, 0.7);
    if (grown >= 5 && !building) hook(s, bar, part, 0.6, false);
  }
  s.automate('music', 'lowpass', [[0, 1200], [end * 0.6, 6000], [end - build, 9000], ...(leads ? [[end - build + 0.1, 1800] as const, [end, 11000] as const] : [])]);
  s.automate('master', 'gain', [[0, 0.5], [end * 0.7, 0.72], [end, leads ? 0.58 : 0.8]]);
  if (leads) buildUp(s, { ...ROLL, bars: build, note: part.key.root });
}

function writeCooldown(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  s.echo({ beats: 0.75, feedback: 0.45 });
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.22, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.35) drums(s, bar, part, { kick: true, snare: u < 0.25, hats: u < 0.3, congas: true });
    else if (u < 0.8) pulse(s, bar, part, 1 - u * 0.6);
    soft(s, bar, bar, part, 1);
    if (u < 0.35) bassline(s, bar, part, 0.6);
  }
  s.automate('music', 'lowpass', [[0, 6000], [end, 1400]]);
  s.automate('master', 'gain', [[0, 0.7], [end * 0.5, 0.55], [Math.max(end * 0.6, end - 8), 0.45], [end, 0]]);
}

/** Two families that share a road but not a tempo. */
const tempo = (rng: SongContext['rng']): TempoRange =>
  rng.chance(0.5) ? { min: 155, ideal: 159, max: 162 } : { min: 115, ideal: rng.range(117, 126), max: 130 };

export const soca: Style<SocaSong> = {
  id: 'soca',
  name: 'Soca',
  description: 'Groovy or power soca with steelpan, brass, iron and a bouncing bass',
  bpm: tempo,
  mix: {
    buses: {
      kick: { gain: 0.95 },
      drums: { gain: 1, drive: 0.2 },
      bass: { gain: 1.05, duck: 0.8, duckBeats: 0.35, eq: [{ type: 'peak', frequency: 260, gainDb: -4, q: 0.8 }] },
      music: { gain: 0.8, duck: 0.45, duckBeats: 0.5, eq: [{ type: 'highpass', frequency: 160 }, { type: 'peak', frequency: 330, gainDb: -5, q: 0.7 }] },
    },
    reverb: { seconds: 1.5 },
    glue: 0.6,
    level: -7.7,
    push: 1.5,
    eq: [{ type: 'highshelf', frequency: 6500, gainDb: 5 }],
  },
  song: writeSong,
  compose(s, song) {
    const { section, nextWork } = s;
    const number = section.kind === 'work' ? section.workNumber : nextWork ? nextWork.workNumber : 1;
    const part = song.parts[Math.max(0, number - 1)];
    // A light lilt; at full speed the straight sixteenths carry it.
    s.swing = part.power ? 0 : 0.08;
    if (section.kind === 'work') writeWork(s, part);
    else if (section.kind === 'warmup') writeWarmup(s, part);
    else if (section.kind === 'cooldown') writeCooldown(s, part);
    else writeRest(s, part);
  },
};
