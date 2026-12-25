/**
 * Drum and bass: liquid or dancefloor, by seed.
 *
 * A clean two-step carries the weight and a thinned-out break from the jungle
 * drummer rolls between its hits. Liquid songs lean on chords and a singing
 * line over a warm bass; dancefloor songs let two basses argue and answer
 * with a wide lead. Long sections drop to half-time and slam back.
 */

import {
  TAU, adsr, clamp, decay, drive, eq, fadeEnds, filter, hz, lerp, mixInto, noise, normalize, osc, shape, stack, stereo,
  type Rng, type Stereo,
} from '../dsp';
import { cymbal, fm, hat, kick, lead, pad, perc, piano, pluck, riser, stab, vox } from '../instruments';
import { defineInstrument } from '../render';
import {
  degreeNote, dropHit, fold, melodyBar, noteOver, transpose,
  type Chord, type Key, type Melody, type Phrase, type SectionWriter, type SongContext, type Style,
} from '../style';
import { BREAK_IDS, playCut, richChords, type BreakId } from './jungle';

const of = <T,>(list: readonly T[], index: number): T => list[((index % list.length) + list.length) % list.length];

// ---------------------------------------------------------------- sounds

interface CrackArgs {
  /** Hz of the drum: it is tuned near G below middle C, where it punches. */
  tone?: number;
  tail?: number;
  take?: number;
}

/** The snare is half the record: body, crack, and a short bright room. */
const crack = defineInstrument<CrackArgs>('dnb.crack', ({ tone = 196, tail = 0.085 }, { sampleRate, rng }) => {
  const sound = stereo(0.42, sampleRate);
  noise(sound, rng);
  filter(sound, sampleRate, 'highpass', 1300);
  filter(sound, sampleRate, 'lowpass', 12500);
  shape(sound, sampleRate, (t) => 0.55 * decay(t, tail) + 0.9 * decay(t, 0.009) + 0.35 * decay(t - 0.011, 0.012));
  const body = stereo(0.3, sampleRate);
  for (let i = 0; i < body.left.length; i++) {
    const t = i / sampleRate;
    const fall = tone * (t + 0.006 * (1 - decay(t, 0.007)) * 1.6);
    const y = Math.sin(TAU * fall) * decay(t, 0.075) * 1.25 + 0.5 * Math.sin(TAU * fall * 1.72) * decay(t, 0.04)
      + 0.3 * Math.sin(TAU * fall * 2.61) * decay(t, 0.02);
    body.left[i] = y;
    body.right[i] = y;
  }
  mixInto(sound, body, 0.85);
  // Early echoes off a hard wall, different on each side.
  const dry: Stereo = { left: sound.left.slice(), right: sound.right.slice() };
  filter(dry, sampleRate, 'highpass', 500);
  for (const [ms, gain] of [[11, 0.22], [19, 0.18], [31, 0.13], [47, 0.09]]) {
    mixInto(sound, { left: dry.right, right: dry.left }, gain, ms / 1000 + rng() * 0.003, sampleRate);
  }
  drive(sound, 1.9, 0.08);
  eq(sound, sampleRate, { type: 'peak', frequency: 3600, gainDb: 5, q: 0.6 });
  fadeEnds(sound, sampleRate, 0.0002, 0.08);
  return normalize(sound);
});

interface FogArgs {
  note: number;
  dur: number;
  /** 0 a hum .. 1 wide open. */
  open?: number;
  /** Semitones it sags by at the end. */
  sag?: number;
}

const monoFor = (seconds: number, sampleRate: number): Stereo => {
  const left = new Float32Array(Math.round(seconds * sampleRate));
  return { left, right: left };
};

/** A ship in the fog: the filter swells open after the note has landed. */
const fog = defineInstrument<FogArgs>('dnb.fog', ({ note, dur, open = 0.6, sag = 0 }, { sampleRate, rng }) => {
  const f = hz(note);
  const bend = (t: number): number => 2 ** ((-1.5 * decay(t, 0.02) - sag * clamp((t - dur * 0.6) / (dur * 0.4), 0, 1) ** 2) / 12);
  const sound = stereo(dur + 0.04, sampleRate);
  stack(sound, sampleRate, f * 2, rng, { wave: 'square', voices: 2, detune: 9, width: 0.5, gain: 0.9, bend });
  stack(sound, sampleRate, f, rng, { voices: 3, detune: 14, width: 0.4, gain: 1.1, bend });
  drive(sound, 1.6);
  const swell = (t: number): number => Math.sin(Math.PI * clamp(t / (dur * 1.05), 0, 1) ** 0.6);
  filter(sound, sampleRate, 'lowpass', (t) => 260 + (500 + 1900 * open) * swell(t) + 900 * decay(t, 0.02), 2.6, 4);
  eq(sound, sampleRate, { type: 'peak', frequency: 520, gainDb: 5, q: 1.3 });
  drive(sound, 2.4, 0.1);
  filter(sound, sampleRate, 'highpass', 115);
  const low = monoFor(dur + 0.04, sampleRate);
  osc(low, sampleRate, f, { wave: 'sine', bend });
  mixInto(sound, low, 1);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.003, 1, 1, 0.035) * 0.8);
  fadeEnds(sound, sampleRate, 0.001, 0.008);
  return sound;
});

interface GrowlArgs {
  note: number;
  dur: number;
  /** Mouth movements per second, and the vowel it bites on. */
  rate: number;
  bite?: number;
}

/** FM through two moving formants: the bass that answers back. */
const growl = defineInstrument<GrowlArgs>('dnb.growl', ({ note, dur, rate, bite = 1 }, { sampleRate }) => {
  const f = hz(note);
  const sound = stereo(dur + 0.03, sampleRate);
  const mouth = (t: number): number => 0.5 - 0.5 * Math.cos(TAU * rate * t);
  for (const [x, spread] of [[sound.left, 0.997], [sound.right, 1.003]] as const) {
    for (let i = 0; i < x.length; i++) {
      const t = i / sampleRate;
      const m = mouth(t);
      const w = TAU * f * spread * t;
      x[i] = Math.sin(w * 2 + (1.2 + 3.4 * m) * Math.sin(w) + (0.4 + 1.3 * m) * Math.sin(w * 3.01));
    }
  }
  drive(sound, 1.8);
  const nose: Stereo = { left: sound.left.slice(), right: sound.right.slice() };
  filter(sound, sampleRate, 'lowpass', (t) => 420 + 1500 * bite * mouth(t), 2, 4);
  filter(nose, sampleRate, 'bandpass', (t) => 900 + 1900 * bite * mouth(t), 4);
  mixInto(sound, nose, 0.8);
  drive(sound, 2);
  filter(sound, sampleRate, 'highpass', 130);
  const low = monoFor(dur + 0.03, sampleRate);
  osc(low, sampleRate, f, { wave: 'sine' });
  mixInto(sound, low, 1.05);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.002, 1, 1, 0.025) * 0.8);
  fadeEnds(sound, sampleRate, 0.0008, 0.006);
  return sound;
});

interface RollArgs {
  note: number;
  dur: number;
  /** Hz the filter moves from and to. */
  low?: number;
  high?: number;
  /** Turns of the filter over the note. */
  turns?: number;
  from?: number;
}

/** Reese: saws beating slowly under a filter that never holds still. */
const roll = defineInstrument<RollArgs>('dnb.roll', ({ note, dur, low = 350, high = 1100, turns = 1, from }, { sampleRate, rng }) => {
  const f = hz(note);
  const slide = from === undefined ? 0 : (from - note) / 12;
  const bend = (t: number): number => 2 ** (slide * decay(t, 0.025));
  const sound = stereo(dur + 0.04, sampleRate);
  stack(sound, sampleRate, f, rng, { voices: 3, detune: 24, width: 0.6, gain: 1.2, bend });
  stack(sound, sampleRate, f * 2, rng, { voices: 3, detune: 17, width: 0.8, gain: 0.6, bend });
  filter(sound, sampleRate, 'lowpass', (t) => low * (high / low) ** (0.5 - 0.5 * Math.cos((TAU * turns * t) / dur)) + 500 * decay(t, 0.03), 1.3, 4);
  drive(sound, 2.2);
  filter(sound, sampleRate, 'highpass', 120);
  const sub = monoFor(dur + 0.04, sampleRate);
  osc(sub, sampleRate, f, { wave: 'sine', bend });
  drive(sub, 1.3, 0.1);
  mixInto(sound, sub, 1.15);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.003, 0.5, 0.75, 0.035) * 0.8);
  fadeEnds(sound, sampleRate, 0.001, 0.008);
  return sound;
});

// ---------------------------------------------------------------- the song

type Note = readonly [step: number, length: number, degree: number];
/** Bass notes also say who plays them: fog, growl or roll. */
type BassNote = readonly [step: number, length: number, degree: number, voice: 'f' | 'g' | 'r'];

type SceneId = 'liquid' | 'roller' | 'anthem' | 'fog';

const f = 'f';
const g = 'g';
const r = 'r';

/** Two bars each. They step round the snares on 4 and 12. */
const BASSLINES: Record<SceneId, readonly (readonly BassNote[])[]> = {
  liquid: [
    [[0, 9, 0, r], [10, 3, 0, r], [14, 2, -1, r], [16, 9, 0, r], [26, 3, 4, r], [29, 3, 2, r]],
    [[0, 6, 0, r], [6, 2, 0, r], [10, 5, 4, r], [16, 6, 0, r], [22, 2, 2, r], [26, 6, -1, r]],
    [[0, 3, 0, r], [3, 5, 0, r], [10, 2, 0, r], [13, 3, 4, r], [16, 3, 0, r], [19, 5, 0, r], [26, 2, 7, r], [28, 4, 4, r]],
  ],
  roller: [
    [[0, 2, 0, r], [2, 1, 0, r], [3, 2, 0, r], [6, 3, 0, r], [10, 2, 0, r], [13, 3, 2, r], [16, 2, 0, r], [18, 1, 0, r], [19, 2, 0, r], [22, 3, 0, r], [26, 2, -1, r], [29, 3, -3, r]],
    [[0, 3, 0, r], [5, 2, 0, r], [7, 1, 0, r], [8, 3, 3, r], [13, 3, 0, r], [16, 3, 0, r], [21, 2, 0, r], [23, 1, 0, r], [24, 3, -1, r], [29, 3, 1, r]],
    [[0, 1, 0, r], [2, 2, 0, r], [6, 2, 0, r], [8, 2, 7, r], [10, 2, 0, r], [14, 2, 0, r], [16, 1, 0, r], [18, 2, 0, r], [22, 2, 0, r], [24, 2, 4, r], [26, 2, 3, r], [28, 4, -1, r]],
  ],
  anthem: [
    [[0, 3, 0, r], [3, 3, 0, r], [6, 2, 0, r], [10, 2, 0, r], [13, 3, 0, r], [16, 3, 0, r], [19, 3, 0, r], [22, 2, 0, r], [26, 2, 4, g], [28, 4, 2, g]],
    [[0, 4, 0, f], [6, 2, 0, r], [8, 2, 0, r], [10, 2, 0, r], [13, 3, 0, g], [16, 4, 0, f], [22, 2, 0, r], [24, 2, 0, r], [26, 6, 0, g]],
    [[0, 2, 0, r], [2, 2, 0, r], [6, 4, 0, f], [10, 2, 0, r], [14, 2, 0, r], [16, 2, 0, r], [18, 2, 0, r], [22, 4, 0, f], [26, 2, 0, g], [28, 4, 0, g]],
  ],
  fog: [
    [[0, 8, 0, f], [10, 2, 0, g], [13, 3, 0, g], [16, 6, 1, f], [22, 2, 0, g], [24, 2, 0, g], [26, 2, 2, g], [28, 4, 0, g]],
    [[0, 5, 0, f], [6, 5, 0, f], [13, 3, 2, g], [16, 5, 0, f], [22, 1, 0, g], [23, 1, 0, g], [24, 3, 0, g], [27, 5, -1, f]],
    [[0, 3, 0, f], [3, 3, 0, f], [6, 6, 2, f], [13, 3, 0, g], [16, 3, 0, f], [19, 3, 0, f], [22, 2, -1, g], [24, 2, 0, g], [26, 6, -2, f]],
    [[0, 11, 0, f], [13, 1, 0, g], [14, 2, 0, g], [16, 2, 0, g], [18, 2, 0, g], [21, 3, 3, g], [24, 8, 1, f]],
  ],
};

/** Question and answer, two bars each, in scale degrees. */
const TUNES: readonly (readonly [readonly Note[], readonly Note[]])[] = [
  [[[0, 3, 4], [3, 3, 4], [6, 2, 4], [8, 3, 2], [11, 3, 3], [14, 2, 4], [16, 6, 0], [22, 2, 1], [24, 6, 2]], [[0, 3, 4], [3, 3, 4], [6, 2, 4], [8, 3, 6], [11, 3, 7], [14, 2, 6], [16, 12, 4]]],
  [[[0, 2, 0], [2, 2, 2], [4, 3, 4], [7, 2, 4], [10, 2, 3], [12, 4, 2], [16, 2, 0], [18, 2, 2], [20, 3, 4], [23, 2, 7], [26, 6, 6]], [[0, 2, 0], [2, 2, 2], [4, 3, 4], [7, 2, 4], [10, 2, 6], [12, 4, 7], [16, 4, 8], [20, 4, 7], [24, 8, 4]]],
  [[[0, 6, 7], [6, 2, 6], [8, 6, 4], [14, 2, 3], [16, 6, 4], [22, 9, 2]], [[0, 6, 7], [6, 2, 6], [8, 6, 4], [14, 2, 6], [16, 6, 8], [22, 9, 7]]],
  [[[2, 2, 4], [6, 2, 4], [8, 2, 6], [10, 5, 4], [18, 2, 3], [22, 2, 3], [24, 2, 4], [26, 5, 2]], [[2, 2, 4], [6, 2, 4], [8, 2, 6], [10, 5, 7], [18, 2, 6], [22, 2, 4], [24, 8, 4]]],
  [[[0, 3, 2], [3, 3, 4], [6, 5, 6], [12, 2, 4], [14, 2, 2], [16, 3, 3], [19, 3, 4], [22, 8, 0]], [[0, 3, 2], [3, 3, 4], [6, 5, 6], [12, 2, 7], [14, 2, 6], [16, 3, 4], [19, 3, 6], [22, 9, 7]]],
  [[[4, 4, 4], [8, 4, 7], [12, 4, 6], [16, 6, 4], [22, 2, 3], [24, 7, 2]], [[4, 4, 4], [8, 4, 7], [12, 4, 8], [16, 6, 9], [22, 2, 8], [24, 7, 7]]],
];

const MOVES: Record<'liquid' | 'floor', readonly (readonly number[])[]> = {
  liquid: [[0, 5, 2, 6], [3, 4, 0, 2], [5, 6, 0, 2], [0, 2, 3, 4], [5, 4, 3, 0], [3, 6, 2, 5]],
  floor: [[0, 5, 6, 0], [0, 5, 2, 6], [0, 0, 5, 6], [5, 6, 0, 0], [0, 3, 5, 6]],
};

const KICKS = [
  'x.........x.....|x.........x.....', 'x.........x.....|x.x.......x.....', 'x.........x..o..|x.........x.....', 'x......o..x.....|x.........x..o..',
];
const GHOSTS = ['.......-.o.....-|.......-.o..-.-.', '..-....o.-....-.|..-....o.-.....o', '......-o.......-|.-....-..o....oo'];

interface Part {
  scene: SceneId;
  key: Key;
  move: readonly number[];
  chords: Chord[];
  /** Bars each chord lasts. */
  slow: number;
  bass: readonly BassNote[];
  bassB: readonly BassNote[];
  tune: Melody;
  brk: BreakId;
  snareTone: number;
  isTheme: boolean;
  variant: number;
  /** Another scene in the same key, for the middle of a long section. */
  alt?: Part;
}

interface DnbSong {
  key: Key;
  isLiquid: boolean;
  parts: Part[];
}

function writeTune(rng: Rng, index: number): Melody {
  const [call, answer] = of(TUNES, index);
  const lift = rng.pick([0, 1, 2]);
  const up = call.map(([step, length, degree]): Note => [step, length, degree + lift]);
  // Same words, but the last line comes home.
  const home = answer.map((n, i): Note => (i === answer.length - 1 ? [n[0], n[1], rng.pick([0, 7])] : n));
  const notes = [call, answer, up, home].flatMap((phrase, i) =>
    phrase.map(([step, length, degree]) => ({ step: step + i * 32, length, degree, level: step % 4 === 0 ? 1 : 0.88 })));
  return { bars: 8, notes };
}

function writeSong({ rng, workCount }: SongContext): DnbSong {
  const isLiquid = rng.chance(0.5);
  // Bass roots around E to A are the lowest a small room still plays.
  const key: Key = { root: 60 + rng.pick([-7, -6, -5, -4, -3, 0, 1, 2]), scale: 'minor' };
  const moves = rng.shuffle(MOVES[isLiquid ? 'liquid' : 'floor']);
  const tunes = rng.shuffle(TUNES.map((_, i) => i));
  const theme = writeTune(rng.fork('theme'), tunes[0]);
  const themeScene: SceneId = isLiquid ? 'liquid' : 'anthem';
  const others = rng.shuffle<SceneId>(isLiquid ? ['roller', 'anthem', 'fog'] : ['fog', 'roller', 'liquid']);
  if (!isLiquid && others[0] !== 'fog') others.reverse();
  const breaks = rng.shuffle(BREAK_IDS);
  const bassOrder = rng.int(0, 5);
  let next = 0;
  const parts = Array.from({ length: Math.max(1, workCount) }, (_, i): Part => {
    const own = rng.fork(`part ${i}`);
    const isLast = i === workCount - 1;
    const isTheme = i === 0 || isLast || i % 4 === 3;
    const scene = isTheme ? themeScene : of(others, next++);
    // The darkest bass scene gets the flat second it was made for.
    const home: Key = scene === 'fog' ? { ...key, scale: 'phrygian' } : key;
    const partKey = transpose(home, isTheme ? (isLast && workCount > 1 ? 2 : 0) : own.pick([0, 0, -2, 5, 3]));
    const move = isTheme ? moves[0] : of(moves, i);
    const lines = BASSLINES[scene];
    const pick = isTheme ? bassOrder + (i > 0 ? i : 0) : own.int(0, 5);
    const part: Part = {
      scene, key: partKey, move,
      chords: richChords(partKey, move, scene === 'liquid' ? 'ninth' : scene === 'anthem' ? 'add9' : 'seventh'),
      slow: scene === 'roller' || scene === 'fog' ? 2 : isTheme && rng.fork('slow').chance(0.5) ? 2 : 1,
      bass: of(lines, pick),
      bassB: of(lines, pick + 1),
      tune: isTheme ? theme : writeTune(own.fork('tune'), of(tunes, i)),
      brk: of(breaks, i),
      snareTone: Math.round(own.range(182, 214)),
      isTheme,
      variant: own.int(0, 5),
    };
    const other: SceneId = scene === 'roller' ? 'anthem' : scene === 'fog' ? 'liquid' : own.pick(['roller', 'fog']);
    part.alt = {
      ...part, scene: other, isTheme: false, bass: of(BASSLINES[other], pick), bassB: of(BASSLINES[other], pick + 1),
      tune: writeTune(own.fork('alt'), of(tunes, i + 2)), brk: of(breaks, i + 2), slow: other === 'liquid' || other === 'anthem' ? 1 : 2,
    };
    return part;
  });
  return { key, isLiquid, parts };
}

// ---------------------------------------------------------------- drums

const chordAt = (part: Part, bar: number): Chord => of(part.chords, Math.floor(bar / part.slow));

interface Beat {
  kick?: boolean;
  half?: boolean;
  tops?: number;
  ride?: boolean;
  fill?: number;
}

const ROLLS = ['............o.xX', '..........o.oxxX', '........x..x..xx', '.............xxX'];

function drums(s: SectionWriter, bar: number, part: Part, beat: Beat): void {
  const { variant } = part;
  const { tops = 1, half = false } = beat;
  if (beat.kick !== false) {
    s.pattern(bar, half ? 'x...............|x.........o.....' : of(KICKS, variant), kick, { tone: 53, punch: 130, snap: 480, hold: 0.026, decay: 0.07, click: 0.7, drive: 2.6 }, { gain: 0.95, human: 0 });
    s.pattern(bar, half ? '........x.......' : '....x.......x...', crack, { tone: part.snareTone, take: bar % 2 }, { gain: 1, human: 0.03, reverb: half ? 0.35 : 0.14, duck: 0.45 });
    s.pattern(bar, half ? '...........-..-.' : of(GHOSTS, variant), crack, { tone: part.snareTone + 25, tail: 0.03 }, { gain: 0.24, human: 0.3, pan: 0.1 });
  }
  if (beat.fill !== undefined) s.pattern(bar, of(ROLLS, beat.fill), crack, { tone: part.snareTone + 12, tail: 0.05 }, { gain: 0.6, reverb: 0.15 });
  if (tops > 0) {
    // The break rolls behind the clean hits and gives them a human hand.
    playCut(s, bar, bar % 4 === 3 ? '16:4 20:4 0:2 10:2 28:4' : bar % 2 ? '16:4 20:4 24:4 28:4' : '0:4 4:4 8:4 12:4', {
      brk: part.brk, gain: 0.68 * tops, weight: 0, thin: part.scene === 'liquid' ? 700 : 1100, pitch: 1, pan: -0.1,
    });
    s.pattern(bar, half ? 'x...x...x...x...' : of(['x.o.x.o.x.o.x.o.', 'x.x.x.x.x.x.x.xo', 'x.oxx.o.x.oxx.o.'], variant), hat, { decay: 0.03, metal: 0.45, take: bar % 3 }, { gain: 0.4 * tops, pan: 0.18, human: 0.15 });
    s.pattern(bar, '.4.5.4.6.4.5.4.7', perc, { kind: 'shaker', take: bar % 3 }, { gain: 0.2 * tops, pan: -0.3, human: 0.25 });
    if (!half) s.pattern(bar, of(['..x...x...x...x.', '..............x.', '......x.......x.'], variant), hat, { decay: 0.08, metal: 0.4 }, { gain: 0.3 * tops, pan: 0.1 });
  }
  if (beat.ride) s.pattern(bar, 'x.x.x.x.x.x.x.x.', cymbal, { decay: 0.22, ping: 0.75, bright: 5000 }, { gain: 0.15, pan: 0.28, human: 0.2 });
}

// ---------------------------------------------------------------- bass

function bassline(s: SectionWriter, bar: number, part: Part, line: readonly BassNote[], gain: number, open = 0.6): void {
  const index = Math.floor(bar / part.slow);
  const degree = of(part.move, index);
  // Bass scenes stay on their root: the phrase is the harmony.
  const steady = part.scene === 'fog' || part.scene === 'roller';
  const home = degreeNote(part.key, steady && index % 4 < 2 ? 0 : degree);
  const low = fold(home, 29);
  const half = (bar % 2) * 16;
  const chord = chordAt(part, bar);
  let from: number | undefined;
  for (const [step, length, move, voice] of line) {
    if (step < half || step >= half + 16) continue;
    const raw = low + degreeNote(part.key, (steady && index % 4 < 2 ? 0 : degree) + move) - home;
    // A bass note a semitone under the chord sours it: go home instead.
    const sour = !steady && chord.notes.some((n) => (n - raw + 120) % 12 === 1);
    const note = sour ? low : raw > 48 ? raw - 12 : raw;
    const dur = length * s.step * 0.93;
    const at = step - half;
    if (voice === 'f') {
      s.at(bar, at, fog, { note, dur, open, sag: length > 6 ? 3 : 0 }, { bus: 'bass', gain: 0.62 * gain, reverb: 0.04 });
    } else if (voice === 'g') {
      s.at(bar, at, growl, { note, dur, rate: Math.round((of([1, 2, 1.5], step >> 2) / (length > 2 ? s.step * 4 : s.step * 3)) * 100) / 100, bite: open > 0.7 ? 1.3 : 1 }, { bus: 'bass', gain: 0.6 * gain });
    } else {
      const warm = part.scene === 'liquid';
      s.at(bar, at, roll, {
        note, dur, low: warm ? 260 : 380, high: Math.round((warm ? 700 : 1100) + open * 900), turns: length > 5 ? 2 : 1, ...(length < 4 && from !== undefined && from !== note && { from }),
      }, { bus: 'bass', gain: 0.64 * gain });
    }
    from = note;
  }
}

// ---------------------------------------------------------------- chords and tune

function chordPart(s: SectionWriter, bar: number, part: Part, gain: number, bright: boolean): void {
  const { notes, root } = chordAt(part, bar);
  const { variant, scene, slow } = part;
  const fresh = bar % slow === 0;
  if (scene === 'liquid') {
    if (fresh) s.at(bar, 0, pad, { voices: 3, note: notes, dur: s.bar * slow, cutoff: 1400, cutoffEnd: bright ? 4200 : 2600, attack: 0.02 }, { gain: 0.3 * gain, reverb: 0.4 });
    s.pattern(bar, of(['x..x..x...x..x..', 'x.....x..x....x.', '..x..x..x..x..x.'], variant), piano, { note: notes, dur: s.step * 2.2, hard: 0.6 }, { gain: 0.36 * gain, reverb: 0.22, echo: 0.1, human: 0.2 });
  } else if (scene === 'anthem') {
    // Wide saws in long blocks, breathing with the drums.
    s.pattern(bar, of(['x.....x...x.....', 'x..x..x...x.....', 'x.........x...x.'], variant), stab, { note: notes, dur: s.step * (variant % 3 === 1 ? 2.6 : 3.6), voices: 7, detune: 18, cutoff: bright ? 2600 : 1500, env: 4200, decay: 0.2, sustain: 0.7 }, { gain: 0.36 * gain, reverb: 0.25 });
    if (fresh) s.at(bar, 0, pad, { voices: 3, note: notes, dur: s.bar * slow, cutoff: 1500, attack: 0.02 }, { gain: 0.16 * gain, reverb: 0.3 });
  } else if (scene === 'roller') {
    if (bar % 2 === 1 || bright) s.pattern(bar, of(['...x..x.........', '..x.......x.....', '......x..x......'], variant), stab, { note: notes, dur: s.step * 1.4, cutoff: 900, env: 3600 }, { gain: 0.36 * gain, reverb: 0.35, echo: 0.45 });
    if (bar % 2 === 0) s.at(bar, 0, pad, { voices: 3, note: [fold(root, 55), fold(root, 55) + 7, fold(root, 60) + 14], dur: s.bar * 2, cutoff: 1100, cutoffEnd: 2600 }, { gain: 0.18 * gain, reverb: 0.4 });
  } else if (bar % 2 === 0) {
    s.at(bar, 0, pad, { voices: 3, note: [fold(root, 55), fold(root, 55) + 7, fold(root, 67)], dur: s.bar * 2, cutoff: 900, cutoffEnd: 3200 }, { gain: 0.18 * gain, reverb: 0.4 });
  }
}

function tune(s: SectionWriter, bar: number, part: Part, gain: number, big: boolean): void {
  const over = chordAt(part, bar);
  for (const note of melodyBar(part.tune, bar)) {
    const pitch = fold(noteOver(part.key, note, over), 65) + (note.degree >= 7 ? 12 : 0);
    const dur = note.length * s.step * 0.9;
    const level = gain * note.level;
    const wet = { reverb: 0.25, echo: note.length > 4 ? 0.35 : 0.14 };
    if (part.scene === 'liquid') {
      s.at(bar, note.step, lead, { note: pitch, dur, cutoff: 1300, env: 2200, vibrato: 18, drive: 1.2 }, { gain: 0.32 * level, ...wet });
      s.at(bar, note.step, fm, { note: pitch + 12, dur, ratio: 3, index: 1.2, decay: 0.3 }, { gain: 0.18 * level, ...wet });
    } else if (part.scene === 'roller') {
      s.at(bar, note.step, vox, { note: pitch > 72 ? pitch - 12 : pitch, dur: Math.min(dur, s.step * 3), vowel: note.step % 3 ? 'a' : 'o', to: 'a' }, { gain: 0.36 * level, ...wet });
    } else {
      s.at(bar, note.step, stab, { note: [pitch, pitch + 12], dur, voices: 7, detune: 20, cutoff: 1800, env: 5200, decay: 0.16, sustain: 0.65 }, { gain: 0.36 * level, ...wet });
    }
    if (big) s.at(bar, note.step, pluck, { note: pitch + 12, dur, cutoff: 2600, detune: 22 }, { gain: 0.22 * level, ...wet });
  }
}

// ---------------------------------------------------------------- sections

function writeWork(s: SectionWriter, main: Part): void {
  const { section } = s;
  const full = section.isLastWork && s.workCount > 1;
  dropHit(s, full ? 1.1 : 0.95, { tone: 42 });
  s.echo({ beats: 0.75 });
  const phrases = s.phrases();
  const playBar = (phrase: Phrase, bar: number): void => {
    const at = bar - phrase.bar;
    const { role, index } = phrase;
    const away = phrases.length >= 7 && index % 8 >= 4 && index % 8 < 7 && !phrase.isLast;
    const scene = away && main.alt ? main.alt : main;
    // Rhythms shift from phrase to phrase; the tune is what stays.
    const part = { ...scene, variant: scene.variant + (index % 2 === 1 ? 1 + (index >> 1) : 0) };
    const isBassLed = part.scene === 'fog' || part.scene === 'roller';
    const last = at === phrase.bars - 1;
    // Half-time: the floor opens up, then the two-step comes back at speed.
    const half = role === 'strip' && at < 4;
    const open = clamp(0.45 + 0.12 * (index % 4) + (full ? 0.2 : 0) + at * 0.03, 0, 1);
    drums(s, bar, part, {
      half, tops: half ? 0.6 : 1, ride: !half && (role === 'peak' || full || (role === 'add' && at >= 4)),
      ...(last && !phrase.isLast && { fill: index + part.variant }), ...(half && at === 3 && { fill: 1 }),
    });
    const line = half ? HALF_TIME : index % 4 === 1 && !part.isTheme ? part.bassB : index % 4 === 3 ? part.bassB : part.bass;
    bassline(s, bar, part, line, 1, open);
    chordPart(s, bar, part, half ? 0.8 : 1, role === 'peak' || full);
    // Bass-led scenes answer with the tune in the second half of each phrase.
    const sings = isBassLed ? at % 8 >= 4 && (index > 0 || at >= 6) : part.isTheme ? role !== 'add' || at >= 4 : role !== 'main' || at >= 4;
    if (sings || full) tune(s, bar, part, isBassLed ? 0.75 : 1, role === 'peak' || full);
    if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.7 }, { bus: 'fx', gain: 0.32, reverb: 0.12 });
    if (half && at === 3) s.endAt(riser, { dur: s.bar, curve: 3 }, s.time(bar + 1), { gain: 0.2 });
  };
  for (const phrase of phrases) for (let bar = phrase.bar; bar < phrase.bar + phrase.bars; bar++) playBar(phrase, bar);
}

const HALF_TIME: readonly BassNote[] = [[0, 6, 0, f], [6, 2, 0, g], [10, 6, 0, f], [16, 6, 0, f], [22, 2, 2, g], [26, 2, 0, g], [28, 4, -1, f]];

const backFrom = (s: SectionWriter, bar: number): number => bar - s.bars + 800;

/** One bar of breakdown: chords, a low hum and a heartbeat. */
function calmBar(s: SectionWriter, bar: number, at: number, part: Part, level: number): void {
  const chord = chordAt(part, at);
  s.at(bar, 0, pad, { voices: 3, note: chord.notes, dur: s.bar, cutoff: 1300, cutoffEnd: 2000, attack: bar ? 0.05 : 0.02 }, { gain: 0.3 * level, reverb: 0.5 });
  s.pattern(bar, 'x.....x...x.....', fm, { note: chord.notes, dur: s.step * 3, index: 1.5, decay: 0.45 }, { gain: 0.24 * level, reverb: 0.4, echo: 0.25 });
  s.at(bar, 0, roll, { note: fold(chord.root, 29), dur: s.bar * 0.9, low: 200, high: 420 }, { bus: 'bass', gain: 0.32 * level });
  s.pattern(bar, 'x.........o.....', kick, { lowpass: 190, click: 0 }, { gain: 0.42 * level, human: 0, duck: 0.6 });
  s.pattern(bar, '........x.......', perc, { kind: 'rim' }, { gain: 0.24 * level, reverb: 0.5, echo: 0.3 });
  playCut(s, bar, at % 2 ? '16:4 20:4 24:4 28:4' : '0:4 4:4 8:4 12:4', { brk: part.brk, gain: 0.2 * level, weight: 0, thin: 2200, pitch: 1, reverb: 0.1 });
}

/** The way up: rolls that double, a rising tone, and a beat of nothing. */
function build(s: SectionWriter, part: Part, bars: number): void {
  const from = s.section.beats / 4 - bars;
  const stop = s.end - s.beat;
  s.endAt(riser, { dur: bars * s.bar - s.beat, note: part.key.root }, stop, { gain: 0.3, reverb: 0.2 });
  const start = s.time(from);
  for (let time = start; time < stop - 1e-3;) {
    const u = (time - start) / (stop - start);
    s.play(crack, { tone: part.snareTone + Math.round(u * 6) * 14, tail: 0.04 }, time, { bus: 'drums', gain: 0.1 + 0.3 * u * u, reverb: 0.2 });
    time += s.beat * (u < 0.499 ? 1 : u < 0.749 ? 0.5 : 0.25);
  }
  for (let bar = Math.ceil(from); bar < s.bars; bar++) {
    const chord = chordAt(part, backFrom(s, bar));
    const u = clamp((bar - from) / bars, 0, 1);
    s.at(bar, 0, pad, { voices: 3, note: chord.notes, dur: s.bar, cutoff: 1200 + Math.round(u * 4) * 500, cutoffEnd: 1700 + Math.round(u * 4) * 700 }, { gain: 0.28, reverb: 0.4 });
    s.pattern(bar, 'x.xx.xx.x.xx.xx.', pluck, { note: chord.notes, dur: s.step, cutoff: 600 + Math.round(u * 4) * 500 }, { gain: lerp(0.1, 0.22, u), reverb: 0.2, echo: 0.15 });
  }
  s.air(1);
}

function writeRest(s: SectionWriter, part: Part): void {
  const length = s.section.beats / 4;
  const bars = Math.min(s.bars >= 12 ? 4 : 2, Math.max(1, length / 2));
  const from = length - bars;
  s.play(cymbal, { decay: 0.9 }, s.start, { bus: 'fx', gain: 0.22, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    const at = backFrom(s, bar);
    if (bar < from) calmBar(s, bar, at, part, 1);
    if (bar >= 1) {
      for (const note of melodyBar(part.tune, at)) {
        const pitch = fold(noteOver(part.key, note, chordAt(part, at)), 65) + (note.degree >= 7 ? 12 : 0);
        s.at(bar, note.step, piano, { note: pitch, dur: note.length * s.step * 1.2, hard: 0.4 }, { gain: (bar < from ? 0.3 : 0.2) * note.level, reverb: 0.4, echo: 0.3 });
      }
    }
  }
  s.automate('music', 'lowpass', [[0, 7000], [Math.max(0.5, from), 2000], [length - 0.5, 12000]]);
  s.automate('music', 'highpass', [[from, 60], [length - 0.25, 650]]);
  s.automate('master', 'gain', [[0, 0.85], [from, 0.75], [length - 0.4, 0.55]]);
  build(s, part, bars);
}

function writeWarmup(s: SectionWriter, part: Part): void {
  const leads = s.next?.kind === 'work';
  const length = s.section.beats / 4;
  const bars = leads ? Math.min(4, length / 2) : 0;
  const from = length - bars;
  for (let bar = 0; bar < s.bars; bar++) {
    if (bar >= from - 1e-6) break;
    const at = leads ? backFrom(s, bar) : bar;
    const grown = (Math.floor(bar / 4) * 4) / Math.max(4, from);
    if (grown < 0.25) calmBar(s, bar, at, part, 1);
    else {
      drums(s, bar, part, { kick: grown >= 0.35, half: grown < 0.55, tops: grown < 0.35 ? 0.6 : 0.85, ...(bar % 8 === 7 && { fill: bar >> 3 }) });
      chordPart(s, bar, part, 0.85, false);
      bassline(s, bar, part, grown < 0.55 ? HALF_TIME : part.bass, 0.8, 0.25);
    }
    if (grown >= 0.6 || bar % 8 >= 6) tune(s, bar, part, 0.6, false);
  }
  s.automate('music', 'lowpass', [[0, 900], [length * 0.5, 5000], [Math.max(length * 0.5, from), 9000], ...(leads ? [[from + 0.1, 1800] as const, [length, 12000] as const] : [])]);
  s.automate('drums', 'lowpass', [[0, 2500], [length * 0.4, 16000]]);
  s.automate('master', 'gain', [[0, 0.5], [length * 0.7, 0.72], [Math.max(length * 0.7, from), 0.68], [length, leads ? 0.5 : 0.8]]);
  if (leads) build(s, part, bars);
}

function writeCooldown(s: SectionWriter, part: Part): void {
  const length = s.section.beats / 4;
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.25, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    calmBar(s, bar, bar, part, 1.1 - 0.5 * u);
    if (bar % 16 < 8) {
      for (const note of melodyBar(part.tune, bar)) {
        const pitch = fold(noteOver(part.key, note, chordAt(part, bar)), 65);
        s.at(bar, note.step, piano, { note: pitch, dur: note.length * s.step * 1.5, hard: 0.3 }, { gain: 0.3 * note.level, reverb: 0.45, echo: 0.3 });
      }
    }
  }
  s.automate('music', 'lowpass', [[0, 6000], [length, 1100]]);
  s.automate('drums', 'lowpass', [[0, 9000], [length * 0.8, 800]]);
  s.automate('master', 'gain', [[0, 0.7], [length * 0.6, 0.5], [length, 0]]);
}

export const dnb: Style<DnbSong> = {
  id: 'dnb',
  name: 'Drum and bass',
  description: 'Fast two-step drums, moving bass, liquid chords or big leads',
  bpm: { min: 172, ideal: 174, max: 176 },
  mix: {
    buses: {
      kick: { gain: 1.05 },
      drums: { gain: 1.2, drive: 0, duck: 0 },
      bass: { gain: 0.85, duck: 0.85, duckBeats: 0.5 },
      music: { gain: 0.68, duck: 0.6, duckBeats: 0.9 },
    },
    reverb: { seconds: 2, damp: 5600 },
    glue: 0.5,
    level: -5.7,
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
