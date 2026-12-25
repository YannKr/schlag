/**
 * Trance: rolling bass, gated chords, arpeggios that open up, and a big saw
 * tune, uplifting or progressive depending on the seed.
 *
 * Tunes are built from hand-made one-bar cells. A cell only knows steps up
 * and down from an anchor, and the anchor is always a chord tone that follows
 * a contour over eight bars. So a tune repeats its rhythm like a hook, moves
 * with the harmony, and climbs or falls with a plan.
 */

import { clamp, decay, adsr, drive, fadeEnds, filter, hz, lerp, noise, shape, stack, stereo, type Rng } from '../dsp';
import { acid, bass, clap, cymbal, hat, kick, lead, pad, perc, pluck, snare, sub, tom, vox } from '../instruments';
import { defineInstrument } from '../render';
import {
  buildUp, degreeNote, dropHit, fold, melodyBar, transpose, voiceLead,
  type Key, type Melody, type MelodyNote, type PlayOptions, type SectionWriter, type SongContext, type Style,
} from '../style';

// ---------------------------------------------------------------- tunes

/** One bar of a tune: step, length in 16ths, scale steps from the anchor. */
export type Cell = readonly (readonly [step: number, length: number, offset: number])[];

/** What a tune is made of. `turn` ends the first half open, `close` lands. */
export interface TuneCells {
  call: Cell;
  reply: Cell;
  turn: Cell;
  close: Cell;
}

/** One bar of harmony. */
export interface Bar {
  /** Scale degree of the chord. */
  degree: number;
  root: number;
  /** Chord of the first and the second half: a suspension resolves between. */
  notes: number[];
  settled: number[];
}

export const mod = (a: number, b: number): number => ((a % b) + b) % b;
export const of = <T,>(list: readonly T[], index: number): T => list[mod(index, list.length)];

/** The chord tone nearest to a target degree. */
function anchorFor(chordDegree: number, target: number): number {
  const tones = [-14, -7, 0, 7, 14].flatMap((octave) => [0, 2, 4].map((tone) => chordDegree + tone + octave));
  return tones.reduce((best, tone) => (Math.abs(tone - target) < Math.abs(best - target) ? tone : best));
}

/** The same bar with a new ending: its last two notes move by `by` steps. */
const newTail = (cell: Cell, by: number): Cell =>
  cell.map(([step, length, offset], i) => [step, length, i >= Math.max(1, cell.length - 2) ? offset + by : offset] as const);

/** Eight bars: call, reply, call, turn, call, reply, call at the top, close. */
export function writeTune(cells: TuneCells, degrees: readonly number[], contour: readonly number[]): Melody {
  const { call, reply, turn, close } = cells;
  const order = [call, reply, newTail(call, -1), turn, call, reply, newTail(call, 1), close];
  return {
    bars: 8,
    notes: order.flatMap((cell, bar) => {
      const anchor = anchorFor(degrees[bar], contour[bar]);
      return cell.map(([step, length, offset]): MelodyNote => ({
        step: bar * 16 + step, length, degree: anchor + offset, level: step % 4 === 0 ? 1 : 0.88,
      }));
    }),
  };
}

/** The fifth chord takes a raised seventh: the pull back home. */
export function pitchOver(key: Key, degree: number, chordDegree: number): number {
  const leading = chordDegree === 4 && mod(degree, 7) === 6 && key.scale === 'minor';
  return degreeNote(key, degree) + (leading ? 1 : 0);
}

/** Voiced chords for a tune, suspended where the tune leaves room for it. */
export function harmonise(
  key: Key, degrees: readonly number[], tune: Melody, suspended: readonly number[], low = 55, high = 76,
): Bar[] {
  const halves = degrees.flatMap((degree, bar) => {
    const third = tune.notes.some((note) => note.step >= bar * 16 && note.step < bar * 16 + 8 && mod(note.degree - degree, 7) === 2);
    const sus = suspended.includes(bar) && !third;
    // Ninths shine on major chords; on minor ones they rub against the third.
    const colour = sus ? [] : [2, 5, 6].includes(degree) ? [8] : degree === 3 ? [6] : [];
    const notes = (steps: number[]): number[] => steps.map((step) => pitchOver(key, degree + step, degree));
    const root = degreeNote(key, degree);
    return [{ root, notes: notes([0, sus ? 3 : 2, 4, ...colour]) }, { root, notes: notes([0, 2, 4, ...colour]) }];
  });
  const voiced = voiceLead(halves, low, high);
  return degrees.map((degree, bar) => ({
    degree, root: voiced[bar * 2].root, notes: voiced[bar * 2].notes, settled: voiced[bar * 2 + 1].notes,
  }));
}

/** Octave shift that puts a whole tune around `centre`, keeping its shape. */
export function register(key: Key, tune: Melody, centre: number): number {
  const mean = tune.notes.reduce((sum, note) => sum + degreeNote(key, note.degree) * note.length, 0)
    / tune.notes.reduce((sum, note) => sum + note.length, 0);
  return Math.round((centre - mean) / 12) * 12;
}

const CALLS: readonly Cell[] = [
  [[0, 3, 0], [3, 3, 0], [6, 2, 1], [8, 3, 2], [11, 3, 1], [14, 2, -1]],
  [[0, 6, 0], [6, 2, 1], [8, 4, 2], [12, 4, 1]],
  [[0, 2, 0], [2, 1, 0], [3, 3, 2], [6, 2, 1], [8, 2, 0], [10, 1, 0], [11, 3, -1], [14, 2, 1]],
  [[0, 3, 2], [3, 3, 1], [6, 4, 0], [10, 2, 1], [12, 4, 2]],
  [[0, 4, 0], [4, 2, -1], [6, 4, 0], [10, 2, 1], [12, 2, 2], [14, 2, 4]],
  [[0, 3, 0], [3, 3, 4], [6, 3, 2], [9, 3, 1], [12, 4, 0]],
  [[0, 8, 0], [8, 3, 2], [11, 3, 4], [14, 2, 2]],
  [[0, 2, 4], [2, 2, 2], [4, 3, 0], [8, 2, 4], [10, 2, 2], [12, 3, 0]],
  [[0, 3, 0], [4, 2, 0], [6, 2, 2], [8, 3, 1], [12, 2, 1], [14, 2, 0]],
];
const REPLIES: readonly Cell[] = [
  [[0, 3, 0], [3, 3, 1], [6, 9, 0]],
  [[0, 6, 2], [6, 6, 1], [12, 4, 0]],
  [[2, 2, 2], [4, 2, 1], [6, 6, 0], [12, 2, -1], [14, 2, 0]],
  [[0, 3, 0], [3, 3, -1], [6, 5, 0]],
  [[0, 10, 0], [10, 2, 1], [12, 2, 2], [14, 2, 1]],
];
const TURNS: readonly Cell[] = [
  [[0, 8, 0], [8, 2, 1], [10, 2, 2], [12, 2, 3], [14, 2, 4]],
  [[0, 3, 2], [3, 3, 1], [6, 3, 0], [9, 3, -1], [12, 4, 0]],
  [[0, 11, 0], [12, 2, 2], [14, 2, 1]],
];
const CLOSES: readonly Cell[] = [
  [[0, 6, 1], [6, 9, 0]],
  [[0, 4, 2], [4, 4, 1], [8, 8, 0]],
  [[0, 3, 0], [3, 3, 1], [6, 2, 2], [8, 8, 0]],
];

/** Anchor targets over eight bars; 7 is the tonic an octave up. */
const CONTOURS: readonly (readonly number[])[] = [
  [4, 5, 4, 3, 4, 5, 7, 6], [7, 6, 5, 4, 7, 6, 8, 6], [2, 3, 4, 6, 4, 5, 8, 6], [7, 7, 6, 4, 7, 8, 9, 8],
  [4, 2, 4, 6, 4, 7, 9, 8], [9, 8, 7, 6, 9, 8, 10, 8],
];

const MOVES: readonly (readonly number[])[] = [
  [0, 5, 2, 6, 0, 5, 3, 4], [5, 6, 0, 0, 5, 6, 2, 4], [0, 6, 5, 6, 0, 6, 3, 4], [0, 3, 5, 6, 0, 3, 5, 4],
  [5, 2, 6, 0, 5, 2, 6, 4], [0, 2, 6, 5, 0, 2, 3, 6], [3, 5, 0, 6, 3, 5, 6, 0], [0, 0, 5, 5, 2, 2, 6, 6],
  [5, 5, 6, 6, 0, 0, 2, 4], [0, 0, 3, 3, 5, 5, 6, 4],
];

const writeCells = (rng: Rng): TuneCells => ({
  call: rng.pick(CALLS), reply: rng.pick(REPLIES), turn: rng.pick(TURNS), close: rng.pick(CLOSES),
});

// ---------------------------------------------------------------- sounds

/** The anthem sound: a wide wall of saws in three octaves. */
const superSaw = defineInstrument<{ note: number | number[]; dur: number; bright?: number; top?: number; detune?: number; release?: number }>(
  'trance.saw',
  ({ note, dur, bright = 7000, top = 0.55, detune = 24, release = 0.12 }, { sampleRate, rng }) => {
    const sound = stereo(dur + release, sampleRate);
    const notes = typeof note === 'number' ? [note] : note;
    for (const n of notes) {
      stack(sound, sampleRate, hz(n), rng, { voices: 7, detune, width: 1 });
      if (top > 0) stack(sound, sampleRate, hz(n + 12), rng, { voices: 5, detune: detune * 1.15, width: 1, gain: top });
    }
    stack(sound, sampleRate, hz(notes[notes.length - 1] - 12), rng, { voices: 3, detune: 9, width: 0.4, gain: 0.35 });
    filter(sound, sampleRate, 'highpass', 190);
    filter(sound, sampleRate, 'lowpass', (t) => bright * (0.6 + 0.6 * decay(t, 0.09)), 0.8);
    const level = 0.75 / Math.sqrt(notes.length);
    shape(sound, sampleRate, (t) => level * adsr(t, dur, 0.002, 0.18, 0.72, release));
    drive(sound, 1.25);
    fadeEnds(sound, sampleRate, 0.0006, 0.006);
    return sound;
  },
);

/** A held chord chopped in 16ths. Digits are levels, 0 is shut. */
const gated = defineInstrument<{ note: number[]; step: number; gate: string; cutoff: number }>(
  'trance.gated',
  ({ note, step, gate, cutoff }, { sampleRate, rng }) => {
    const sound = stereo(step * gate.length, sampleRate);
    for (const n of note) stack(sound, sampleRate, hz(n), rng, { voices: 6, detune: 20, width: 1 });
    filter(sound, sampleRate, 'lowpass', cutoff, 0.9, 4);
    const scale = 0.8 / Math.sqrt(note.length);
    shape(sound, sampleRate, (t) => {
      const at = Math.min(gate.length - 1, Math.floor(t / step));
      const into = t - at * step;
      // Rounded corners: a gate that shuts in no time clicks.
      const edge = Math.min(1, into / 0.003, Math.max(0, (step * 0.86 - into) / 0.012));
      return scale * (Number(gate[at]) / 9) * Math.max(0, edge);
    });
    fadeEnds(sound, sampleRate, 0.0006, 0.005);
    return sound;
  },
);

/** A crash played backwards. */
const swell = defineInstrument<{ dur: number }>('trance.swell', ({ dur }, { sampleRate, rng }) => {
  const sound = stereo(dur, sampleRate);
  noise(sound, rng, 0.8);
  filter(sound, sampleRate, 'highpass', 3000, 0.7);
  shape(sound, sampleRate, (t) => (t / dur) ** 3);
  fadeEnds(sound, sampleRate, 0.01, 0.004);
  return sound;
});

// ---------------------------------------------------------------- the song

type SceneId = 'anthem' | 'pluck' | 'acid' | 'choir' | 'gate';
type Flavour = 'uplifting' | 'progressive';

interface Passage {
  bars: Bar[];
  tune: Melody;
  /** Semitones that put the tune in its register. */
  shift: number;
}

interface Part {
  scene: SceneId;
  flavour: Flavour;
  key: Key;
  main: Passage;
  /** A second tune over other chords, for the middle of long sections. */
  other: Passage;
  variant: number;
  gate: string;
  arp: readonly number[];
  bass: string;
  tone: Tone;
  /** Sixteen steps of the acid line. */
  line: (number | null)[];
  isTheme: boolean;
}

/** The patches of one track, so two seeds differ in sound as well as notes. */
interface Tone {
  kick: number;
  detune: number;
  bright: number;
  bassWave: 'saw' | 'square';
  arpWave: 'saw' | 'square';
}

interface TranceSong { parts: Part[] }

const GATES = ['9069069069069096', '9099069909909069', '9096909690969096', '9009009009009060', '9990990999099099'];
/** Chord note per 16th, counted up through the octaves. */
const ARPS: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 3, 2, 1], [0, 2, 1, 3, 2, 4, 3, 5], [5, 3, 2, 4, 2, 1, 3, 0], [0, 3, 5, 0, 3, 5, 2, 4],
  [4, 0, 3, 0, 2, 0, 3, 1],
];
/** `x` low, `o` an octave up, `-` a short ghost. The kick keeps its own step. */
const BASSES: Record<Flavour, readonly string[]> = {
  uplifting: ['.-xx.-xx.-xx.-xo', '..x-..x-..x-..xo', '.xxx.xxx.xxx.xox'],
  progressive: ['..x..xx...x..x.x', '..xo..x-..xo..xx', '-.x.-.xo-.x.-.ox'],
};

function writeSong({ rng, workCount }: SongContext): TranceSong {
  const key: Key = { root: 57 + rng.int(0, 8), scale: 'minor' };
  const flavour: Flavour = rng.chance(0.6) ? 'uplifting' : 'progressive';
  const themeCells = writeCells(rng.fork('theme'));
  const themeMove = rng.pick(MOVES);
  const themeContour = rng.pick(CONTOURS);
  const moves = rng.shuffle(MOVES.filter((move) => move !== themeMove));
  const calls = rng.shuffle(CALLS.filter((call) => call !== themeCells.call));
  const scenes = rng.shuffle<SceneId>(['pluck', 'acid', 'choir', 'gate']);
  const variants = rng.shuffle([0, 1, 2]);
  const gates = rng.shuffle(GATES);
  const arps = rng.shuffle(ARPS);
  const lift = rng.pick([1, 2, 2, 3]);
  const tone: Tone = {
    kick: rng.int(48, 54), detune: rng.pick([18, 24, 32]), bright: rng.pick([5600, 7000, 8600]),
    bassWave: rng.pick(['saw', 'saw', 'square']), arpWave: rng.pick(['saw', 'square']),
  };

  const passage = (own: Rng, at: Key, cells: TuneCells, move: readonly number[], contour: readonly number[]): Passage => {
    const tune = writeTune(cells, move, contour);
    return { tune, bars: harmonise(at, move, tune, own.pick([[3, 7], [1, 3, 5, 7], [2, 7]])), shift: register(at, tune, 77) };
  };

  let returns = 0;
  const parts = Array.from({ length: Math.max(1, workCount) }, (_, i): Part => {
    const own = rng.fork(`part ${i}`);
    const isLast = i === workCount - 1;
    const isTheme = i === 0 || isLast || i % 4 === 3;
    const partKey = transpose(key, isTheme ? (isLast && workCount > 1 ? lift : 0) : own.pick([0, 0, -2, 3, 5]));
    // The call is what people remember, so a returning theme keeps it and gets
    // new answers and endings. The last one comes home as it was.
    const round = isTheme && !isLast ? returns++ : 0;
    const cells = !isTheme ? { ...writeCells(own), call: calls[i % calls.length] }
      : round === 0 ? themeCells : {
        call: themeCells.call,
        reply: round % 2 ? themeCells.reply : own.pick(REPLIES),
        turn: of(TURNS, TURNS.indexOf(themeCells.turn) + round),
        close: of(CLOSES, CLOSES.indexOf(themeCells.close) + Math.floor(round / 3)),
      };
    return {
      scene: isTheme ? 'anthem' : of(scenes, i),
      flavour,
      key: partKey,
      isTheme,
      main: passage(own.fork('main'), partKey, cells, isTheme ? themeMove : of(moves, i), isTheme ? themeContour : own.pick(CONTOURS)),
      // The other passage keeps the reply, so both sound like one track.
      other: passage(own.fork('other'), partKey, { ...cells, call: of(calls, i + 3) }, of(moves, i + 2), own.pick(CONTOURS)),
      variant: of(variants, i),
      tone,
      gate: of(gates, i),
      arp: of(arps, i),
      bass: of(BASSES[flavour], variants[0] + i),
      line: Array.from({ length: 16 }, (__, step) => (own.chance(step % 4 === 2 ? 0.95 : 0.68) ? own.pick([0, 0, 0, 7, 7, 2, 4, 9, 11]) : null)),
    };
  });
  return { parts };
}

// ---------------------------------------------------------------- drums and bass

interface Layers {
  kick: boolean;
  clap: boolean;
  open: boolean;
  closed: boolean;
  extra: boolean;
  ride: boolean;
  /** Last bar of a phrase: the kick steps aside for the fill. */
  turn?: boolean;
}

/** Lowest bass note, F1: low enough to feel, high enough for most speakers. */
const LOW = 29;

const CLOSED = ['x-o-x-o-x-o-x-o-', 'oo.ooo.ooo.ooo.o', '-x-o-x-o-x-o-xoo'];
const EXTRA = ['...x..x....x..x.', '.x..x..x.x..x..x', 'x..x..x..x..x.x.'];

function drums(s: SectionWriter, bar: number, part: Part, on: Layers): void {
  const { variant } = part;
  if (on.kick) s.pattern(bar, on.turn ? 'x...x...x.......' : 'x...x...x...x...', kick, { tone: part.tone.kick, punch: 170, snap: 620, hold: 0.055, decay: 0.085, drive: 2.8, click: 0.7 }, { gain: 1.12, human: 0 });
  if (on.clap) {
    s.pattern(bar, '....x.......x...', clap, { decay: 0.1 + variant * 0.02, body: 0.5 }, { gain: 0.58, human: 0.03, reverb: 0.22 });
    if (bar % 4 === 3) s.at(bar, 15, clap, { decay: 0.05 }, { gain: 0.2, reverb: 0.3 });
  }
  if (part.scene === 'choir' && on.clap) s.pattern(bar, '..........x.....', perc, { kind: 'rim' }, { gain: 0.24, pan: -0.2, reverb: 0.3, echo: 0.3 });
  if (on.open) s.pattern(bar, '..x...x...x...x.', hat, { decay: 0.1, metal: 0.3, bright: 7000 }, { gain: 0.52, human: 0.05 });
  if (on.closed) {
    s.pattern(bar, of(CLOSED, variant), hat, { decay: 0.02 + variant * 0.005, take: bar % 3 }, { gain: 0.24, pan: 0.15, human: 0.2 });
    s.pattern(bar, '5263526352635264', perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.2, pan: -0.3, human: 0.2 });
  }
  if (on.extra) {
    s.pattern(bar, of(EXTRA, variant), tom, { tone: bar % 2 ? 233 : 208, decay: 0.045, slap: 0.9 }, { gain: 0.17, pan: 0.4, reverb: 0.15, echo: 0.12 });
    s.pattern(bar, '....x.......x..o', perc, { kind: 'tambourine' }, { gain: 0.15, pan: 0.35 });
  }
  if (on.ride) s.pattern(bar, 'o.x.o.x.o.x.o.x.', cymbal, { decay: 0.28, ping: 0.7, bright: 4800 }, { gain: 0.2, pan: 0.25 });
}

function fill(s: SectionWriter, bar: number, kind: number): void {
  if (kind === 0) s.pattern(bar, '........o-ooxxxX', snare, { decay: 0.055 }, { gain: 0.42, reverb: 0.2 });
  else if (kind === 1) s.pattern(bar, '..........x..x.x', clap, { decay: 0.07 }, { gain: 0.42, reverb: 0.35, echo: 0.2 });
  else {
    [[8, 233], [9, 233], [10, 196], [12, 156], [13, 156], [14, 117]].forEach(([step, tone]) =>
      s.at(bar, step, tom, { tone, decay: 0.13 }, { gain: 0.42, pan: (tone - 170) / 160, reverb: 0.2 }));
  }
  s.endAt(swell, { dur: s.bar }, s.time(bar + 1), { bus: 'fx', gain: 0.3 });
}

function bassline(s: SectionWriter, bar: number, part: Part, bars: readonly Bar[], open: number): void {
  const now = of(bars, bar);
  const next = of(bars, bar + 1);
  const low = fold(now.root, LOW);
  const line = part.scene === 'acid' ? '..x...x...x...x.' : part.bass;
  [...line].forEach((mark, step) => {
    if (mark === '.') return;
    // The last note leans into the next chord.
    const turning = bar % 4 === 3 && step === 15;
    const pitch = turning ? fold(next.root, LOW) : low + (mark === 'o' ? 12 : 0);
    const strong = step % 4 === 2;
    s.at(bar, step, bass, {
      note: pitch, wave: part.tone.bassWave, dur: s.step * (strong ? 0.95 : 0.8), cutoff: 300 + 60 * part.variant, env: 1500 + 300 * open, decay: 0.05, q: 1.8, drive: 1.5, sub: mark === 'o' ? 0.5 : 1.15,
    }, { gain: (strong ? 0.62 : 0.46) * (mark === '-' ? 0.55 : 1) });
  });
}

// ---------------------------------------------------------------- chords, arpeggio, tune

function chords(s: SectionWriter, bar: number, part: Part, bars: readonly Bar[], level: number, cutoff: number): void {
  const { notes, settled } = of(bars, bar);
  const wet = { reverb: 0.25 };
  s.at(bar, 0, gated, { note: notes, step: s.step, gate: part.gate.slice(0, 8), cutoff }, { gain: 0.52 * level, ...wet });
  s.at(bar, 8, gated, { note: settled, step: s.step, gate: part.gate.slice(8), cutoff }, { gain: 0.52 * level, ...wet });
}

/** Room for an answer, per 16th: little while the tune moves, plenty while it holds or rests. */
export function roomAround(melody: Melody, bar: number): number[] {
  const notes = melodyBar(melody, bar);
  return Array.from({ length: 16 }, (_, step) => {
    const last = notes.filter((note) => note.step <= step).pop();
    return !last || step - last.step >= 4 ? 1.3 : 0.75;
  });
}

/** A held inner voice, a chord tone a bar, moving as little as it can. */
function choirLine(s: SectionWriter, bar: number, bars: readonly Bar[], level: number): void {
  const { notes, settled } = of(bars, bar);
  const wet = { reverb: 0.5, pan: -0.15 };
  s.at(bar, 0, vox, { note: [notes[1], notes[1] + 12], dur: s.bar / 2, vowel: 'o', to: 'a', scoop: 0.2, release: 0.2 }, { gain: 0.34 * level, ...wet });
  s.at(bar, 8, vox, { note: [settled[1], settled[1] + 12], dur: s.bar / 2, vowel: 'a', to: 'o', scoop: 0.2, release: 0.2 }, { gain: 0.34 * level, ...wet });
}

/** `open` 0..1 is how far the filter has come up. */
function arpeggio(
  s: SectionWriter, bar: number, part: Part, bars: readonly Bar[], open: number, level: number, room?: readonly number[],
): void {
  const now = of(bars, bar);
  // Whole steps of the filter, so the same few notes are reused.
  const stage = Math.round(clamp(open, 0, 1) * 8) / 8;
  for (let step = 0; step < 16; step++) {
    const notes = step < 8 ? now.notes : now.settled;
    const index = of(part.arp, step + (bar % 2) * 3);
    const pitch = notes[index % notes.length] + 12 * Math.floor(index / notes.length) + 12;
    s.at(bar, step, pluck, {
      note: pitch, dur: s.step * 0.7, wave: part.tone.arpWave, voices: 3, cutoff: Math.round(350 + 1500 * stage * stage), env: Math.round(900 + 5200 * stage), decay: 0.05 + 0.06 * stage, sustain: 0.2, under: 0,
    }, { gain: level * (room?.[step] ?? 1) * (step % 4 === 0 ? 0.75 : step % 4 === 2 ? 1 : 0.85), pan: step % 2 ? 0.4 : -0.4, reverb: 0.2, echo: 0.25 });
  }
}

interface TuneOptions {
  level: number;
  voice: SceneId;
  /** Adds an octave and a chord under the tune. */
  big?: boolean;
}

function tune(s: SectionWriter, bar: number, part: Part, passage: Passage, options: TuneOptions): void {
  const { tune: melody, bars, shift } = passage;
  const now = of(bars, bar);
  const { level, voice, big = false } = options;
  const { bright, detune } = part.tone;
  for (const note of melodyBar(melody, bar)) {
    const pitch = pitchOver(part.key, note.degree, now.degree) + shift;
    const dur = note.length * s.step * (note.length > 4 ? 0.96 : 0.86);
    const gain = level * note.level;
    const wet: PlayOptions = { reverb: 0.3, echo: 0.24 };
    const play = (extra: PlayOptions): PlayOptions => ({ ...wet, ...extra });
    if (voice === 'anthem') {
      s.at(bar, note.step, superSaw, { note: pitch, dur, bright, detune }, play({ gain: 0.5 * gain }));
      s.at(bar, note.step, pluck, { note: pitch + 12, dur: Math.min(dur, s.step * 2), cutoff: 2600, env: 6000 }, play({ gain: 0.18 * gain }));
    } else if (voice === 'pluck') {
      s.at(bar, note.step, pluck, { note: pitch, dur: Math.min(dur, s.step * 4), cutoff: 1500, env: 6500, decay: 0.16, sustain: 0.3, detune: 18 }, play({ gain: 0.56 * gain, echo: 0.4 }));
      s.at(bar, note.step, pluck, { note: pitch + 12, dur: s.step, cutoff: 2600, env: 6000, voices: 3 }, play({ gain: 0.22 * gain, echo: 0.4 }));
    } else if (voice === 'acid') {
      s.at(bar, note.step, lead, { note: pitch, dur, wave: 'square', voices: 3, detune: 16, cutoff: 2200, vibrato: 8 }, play({ gain: 0.29 * gain }));
    } else if (voice === 'choir') {
      s.at(bar, note.step, vox, { note: [pitch - 12, pitch], dur, vowel: 'a', to: note.length > 3 ? 'o' : 'a', scoop: 0.7 }, play({ gain: 0.42 * gain, reverb: 0.4 }));
      s.at(bar, note.step, superSaw, { note: pitch, dur, bright: 4200, top: 0.3 }, play({ gain: 0.32 * gain }));
    } else {
      s.at(bar, note.step, lead, { note: pitch, dur, voices: 5, detune: 14, cutoff: 3400, vibrato: 10, over: 0.35 }, play({ gain: 0.4 * gain }));
    }
    if (!big) continue;
    // Two chord tones under the tune turn the line into a wall.
    const under = [...new Set((note.step < 8 ? now.notes : now.settled).map((tone) => fold(tone, pitch - 13)))]
      .filter((tone) => tone < pitch - 2).sort((a, b) => b - a).slice(0, 2);
    s.at(bar, note.step, superSaw, { note: under, dur, bright: 5200, top: 0, detune }, play({ gain: 0.3 * gain }));
  }
}

function acidLine(s: SectionWriter, bar: number, part: Part, bars: readonly Bar[], open: number): void {
  const { degree: chordDegree, root } = of(bars, bar);
  const shift = fold(root, 45) - root;
  let from: number | undefined;
  part.line.forEach((degree, step) => {
    if (degree === null) { from = undefined; return; }
    const pitch = pitchOver(part.key, chordDegree + degree, chordDegree) + shift;
    s.at(bar, step, acid, {
      note: pitch, dur: s.step * 0.9, cutoff: 350 + 150 * Math.round(open * 6), env: 2600, q: 8, accent: step % 6 === 2, from: step % 5 === 3 ? from : undefined,
    }, { bus: 'music', gain: 0.44, echo: 0.1, reverb: 0.08 });
    from = pitch;
  });
}

/** Who sings the second tune of a long section. */
const SECOND_VOICE: Record<SceneId, SceneId> = { anthem: 'gate', pluck: 'choir', acid: 'pluck', choir: 'pluck', gate: 'anthem' };

// ---------------------------------------------------------------- sections

function writeWork(s: SectionWriter, part: Part): void {
  const full = s.section.isLastWork && s.workCount > 1;
  const phrases = s.phrases();
  dropHit(s, full ? 1.15 : 1);
  s.echo({ beats: 0.75, feedback: 0.4 });
  for (const phrase of phrases) {
    // A short hole every sixteen bars, a longer one every other time.
    const isBreak = phrase.role === 'strip';
    const hole = phrase.index % 4 === 2 ? 4 : 2;
    const useOther = phrase.index % 4 >= 2 && !phrase.isLast;
    const passage = useOther ? part.other : part.main;
    const peak = phrase.role === 'peak' || full;
    for (let at = 0; at < phrase.bars; at++) {
      const bar = phrase.bar + at;
      const thin = isBreak && at < hole;
      const u = at / 8;
      const turn = at === phrase.bars - 1;
      drums(s, bar, part, {
        kick: !thin, clap: !thin, open: !thin, closed: !thin || at >= 2,
        extra: phrase.role !== 'main' || full, ride: peak || (phrase.role === 'add' && at >= 4),
        turn: turn && !phrase.isLast,
      });
      if (!thin) bassline(s, bar, part, passage.bars, peak ? 1 : 0.5);
      if (part.scene === 'acid' && !thin) acidLine(s, bar, part, passage.bars, phrase.index % 2 ? 1 - u : u);
      // The chords open over the phrase, a step a bar.
      const cutoff = thin ? 1200 + 700 * at : (part.scene === 'gate' ? 3600 : 2400) + 350 * at + (peak ? 900 : 0);
      const gate = phrase.index % 2 ? of(GATES, GATES.indexOf(part.gate) + 2) : part.gate;
      chords(s, bar, { ...part, gate }, passage.bars, part.scene === 'gate' ? 1.25 : 0.9, cutoff);
      // One moving part at a time: the acid and gate scenes hold the arpeggio back.
      const holdsBack = part.scene === 'acid' || part.scene === 'gate';
      if (!holdsBack || phrase.role !== 'main') {
        arpeggio(s, bar, { ...part, arp: of(ARPS, ARPS.indexOf(part.arp) + phrase.index) }, passage.bars, thin ? 0.3 + at * 0.15 : 0.6 + 0.04 * at + (peak ? 0.2 : 0), (part.scene === 'pluck' ? 0.24 : 0.34) * (phrase.role === 'main' ? 0.8 : 1), roomAround(passage.tune, bar));
      }
      if (phrase.role === 'add' || (full && !phrase.isFirst)) choirLine(s, bar, passage.bars, 1);
      tune(s, bar, part, passage, { level: thin ? 0.75 : 1, big: part.scene === 'anthem' || peak, voice: useOther ? SECOND_VOICE[part.scene] : part.scene });
      if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.7 }, { bus: 'fx', gain: 0.34, reverb: 0.15 });
      if (isBreak && at === hole) dropHit(s, 0);
      if (turn && !phrase.isLast) fill(s, bar, (phrase.index + part.variant) % 3);
      if (isBreak && at === hole - 1) fill(s, bar, 0);
    }
  }
}

/** A soft beat under a breakdown. */
function pulse(s: SectionWriter, bar: number, level: number): void {
  s.pattern(bar, 'x...x...x...x...', kick, { lowpass: 160, click: 0 }, { gain: 0.42 * level, human: 0, duck: 0.6 });
  s.pattern(bar, '..x...x...x...x.', hat, { decay: 0.03 }, { gain: 0.13 * level, pan: 0.2 });
  s.pattern(bar, '4142414241424143', perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.1 * level, pan: -0.25 });
}

function softChords(s: SectionWriter, bar: number, bars: readonly Bar[], level: number, cutoff: number): void {
  const { notes, settled, root } = of(bars, bar);
  const held = { cutoff, cutoffEnd: cutoff * 1.3, attack: 0.05, release: 0.3 };
  s.at(bar, 0, pad, { note: notes, dur: s.bar / 2, ...held }, { gain: 0.32 * level, reverb: 0.5 });
  s.at(bar, 8, pad, { note: settled, dur: s.bar / 2, ...held }, { gain: 0.32 * level, reverb: 0.5 });
  s.at(bar, 0, sub, { note: fold(root, LOW), dur: s.bar * 0.92, grit: 0.3, punch: 0, decay: 2 }, { gain: 0.3 * level });
}

/** The tune heard from far away: `open` 0..1 brings the saws of the drop nearer. */
function softTune(s: SectionWriter, bar: number, at: number, part: Part, level: number, open = 0): void {
  const { tune: melody, bars, shift } = part.main;
  const now = of(bars, at);
  const bright = 900 + 2600 * Math.round(clamp(open, 0, 1) * 4) / 4;
  for (const note of melodyBar(melody, at)) {
    const pitch = pitchOver(part.key, note.degree, now.degree) + shift;
    const gain = level * note.level;
    s.at(bar, note.step, pluck, { note: pitch, dur: Math.min(note.length, 3) * s.step, cutoff: 900, env: 2200, decay: 0.2, sustain: 0.3, voices: 5 }, { gain, reverb: 0.5, echo: 0.4 });
    s.at(bar, note.step, superSaw, { note: pitch, dur: note.length * s.step * 0.95, bright, top: 0.3, detune: part.tone.detune }, { gain: 1.1 * gain, reverb: 0.5, echo: 0.25 });
  }
}

function writeRest(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  const build = Math.min(s.bars >= 16 ? 8 : 4, Math.max(2, Math.ceil(s.bars / 2)));
  const from = end - build;
  s.play(cymbal, { decay: 1 }, s.start, { bus: 'fx', gain: 0.24, reverb: 0.35 });
  s.echo({ beats: 0.75, feedback: 0.5 });
  for (let bar = 0; bar < s.bars; bar++) {
    // Count from the drop, so the last chord always leads into the first.
    const at = mod(bar - s.bars, 8);
    const u = clamp((bar - from) / build, 0, 1);
    const building = bar >= from;
    if (bar < s.bars - 1) pulse(s, bar, building ? 0.75 : 1);
    softChords(s, bar, shifted(part.main.bars, at - bar), 1.1 - 0.35 * u, 1500);
    arpeggio(s, bar, part, shifted(part.main.bars, at - bar), 0.12 + 0.75 * (bar / Math.max(1, s.bars - 1)), lerp(0.13, 0.22, u));
    if (bar >= 1 || s.bars < 5) softTune(s, bar, at, part, 0.3, u);
    if (building) chords(s, bar, part, shifted(part.main.bars, at - bar), 0.35 + 0.5 * u, 900 + Math.round(u * 4) * 700);
  }
  s.automate('music', 'highpass', [[from, 60], [end - 0.25, 520]]);
  s.automate('bass', 'gain', [[from, 1], [end - 1, 0.15]]);
  s.automate('master', 'gain', [[0, 0.85], [from, 0.78], [end - 1, 0.74], [end - 0.3, 0.6]]);
  buildUp(s, { bars: build, note: part.key.root, gain: 0.55, roll: 0.3, riser: { high: 13000 }, air: s.section.beats >= 8 ? 1 : 0.5 });
}

const shifted = (bars: readonly Bar[], by: number): Bar[] => bars.map((_, i) => of(bars, i + by));

function writeWarmup(s: SectionWriter, part: Part): void {
  const leads = s.next?.kind === 'work';
  const end = s.section.beats / 4;
  const build = leads ? Math.min(4, Math.floor(s.bars / 2)) : 0;
  for (let bar = 0; bar < s.bars; bar++) {
    // A new layer about every eighth of the way, on a four-bar line.
    const grown = Math.floor((Math.floor(bar / 4) * 32) / Math.max(8, s.bars));
    const building = leads && bar >= s.bars - build;
    const at = mod(bar - s.bars, 8);
    const bars = shifted(part.main.bars, at - bar);
    const u = bar / Math.max(1, s.bars - 1);
    if (grown < 1 || building) pulse(s, bar, 0.9);
    else drums(s, bar, part, { kick: true, clap: grown >= 3, open: grown >= 2, closed: grown >= 2, extra: grown >= 5, ride: false });
    softChords(s, bar, bars, 1 - 0.5 * u, 900);
    if (grown >= 2 && !building) bassline(s, bar, part, bars, 0.2);
    arpeggio(s, bar, part, bars, building ? 0.3 + 0.6 * ((bar - s.bars + build) / build) : 0.1 + 0.5 * u, 0.2);
    if (grown >= 4 && !building) chords(s, bar, part, bars, 0.6, 1600);
    if (grown >= 5 || (grown >= 2 && at % 8 >= 6) || building) softTune(s, bar, at, part, 0.28);
  }
  s.automate('music', 'lowpass', [[0, 900], [end * 0.6, 6000], [end, 14000]]);
  s.automate('master', 'gain', [[0, 0.5], [end * 0.7, 0.72], [end, leads ? 0.6 : 0.8]]);
  if (leads) {
    s.automate('music', 'highpass', [[end - build, 60], [end - 0.25, 500]]);
    buildUp(s, { bars: build, note: part.key.root, gain: 0.3, roll: 0.26 });
  }
}

function writeCooldown(s: SectionWriter, part: Part): void {
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.25, reverb: 0.3 });
  const end = s.section.beats / 4;
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.35) drums(s, bar, part, { kick: true, clap: u < 0.2, open: u < 0.3, closed: true, extra: false, ride: false });
    else if (u < 0.8) pulse(s, bar, 1 - u * 0.6);
    softChords(s, bar, part.main.bars, 1, 1300);
    if (u < 0.35) bassline(s, bar, part, part.main.bars, 0.2);
    arpeggio(s, bar, part, part.main.bars, 0.7 - 0.65 * u, 0.18 * (1 - 0.6 * u));
    if (bar % 16 < 8) softTune(s, bar, bar, part, 0.28);
  }
  s.automate('master', 'gain', [[0, 0.7], [end * 0.5, 0.55], [Math.max(end * 0.6, end - 8), 0.45], [end, 0]]);
}

export const trance: Style<TranceSong> = {
  id: 'trance',
  name: 'Trance',
  description: 'Rolling bass, opening arpeggios and big saw anthems',
  bpm: { min: 132, ideal: 137, max: 140 },
  mix: {
    buses: {
      kick: { gain: 1.12 },
      drums: { gain: 0.95, drive: 0.25 },
      bass: { gain: 0.92, duck: 0.96, duckBeats: 0.4, eq: [{ type: 'lowshelf', frequency: 75, gainDb: 3 }] },
      music: { gain: 0.8, duck: 0.7, duckBeats: 0.65, eq: [{ type: 'highpass', frequency: 170 }, { type: 'highshelf', frequency: 3500, gainDb: 2 }] },
    },
    reverb: { seconds: 2.6, damp: 6000 },
    glue: 0.6,
    level: -10.7,
    push: 2.5,
  },
  song: writeSong,
  compose(s, song) {
    const { section, nextWork } = s;
    const number = section.kind === 'work' ? section.workNumber : nextWork ? nextWork.workNumber : s.workCount;
    const part = song.parts[Math.max(0, number - 1)];
    if (section.kind === 'work') writeWork(s, part);
    else if (section.kind === 'warmup') writeWarmup(s, part);
    else if (section.kind === 'cooldown') writeCooldown(s, part);
    else writeRest(s, part);
  },
};
