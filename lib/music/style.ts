/**
 * What a style is, and the musical tools to write one.
 *
 * A style makes one `Song` per track (key, chords, theme: whatever returns),
 * then writes each section on its own through a `SectionWriter`. Sections are
 * composed on demand and may be composed twice or out of order, so everything
 * a section needs has to come from the song and the section itself.
 * STYLES.md is the short guide.
 */

import { clamp, type EchoSettings, type Rng } from './dsp';
import type { TempoRange } from './grid';
import { beep, cymbal, downlifter, impact, riser, snare, type RiserArgs } from './instruments';
import type { BusId, Instrument, LaneParam, LaneTarget, MixInput, MusicEvent, Score } from './render';
import type { Grid, GridSection, SegmentKind, StyleId } from './types';

// ---------------------------------------------------------------- styles

export interface SongContext {
  rng: Rng;
  grid: Grid;
  /** Number of work sections. */
  workCount: number;
}

export interface Style<Song = unknown> {
  id: StyleId;
  name: string;
  /** One line for the style picker. */
  description: string;
  /** A function lets the seed choose between tempo families. */
  bpm: TempoRange | ((rng: Rng) => TempoRange);
  mix?: MixInput;
  /** Everything that lasts the whole track. Called once. */
  song(context: SongContext): Song;
  /** Write one section. Use only `s`, `song` and `s.rng`. */
  compose(s: SectionWriter, song: Song): void;
}

// ---------------------------------------------------------------- writing a section

export interface PlayOptions {
  bus?: BusId;
  gain?: number;
  pan?: number;
  reverb?: number;
  echo?: number;
  /** How hard it ducks bass and music. 1 for a kick, else 0. */
  duck?: number;
  /** Ring on into the next section. Effects do, everything else stops. */
  ring?: boolean;
  /** Stop by this time in seconds. */
  until?: number;
}

export interface PatternOptions extends PlayOptions {
  /** Random share of the level, 0..1. */
  human?: number;
  /** Only play steps from here (0..15) or before there, for fills. */
  from?: number;
  to?: number;
}

const DEFAULT_BUS: Record<string, BusId> = {
  kick: 'kick', snare: 'drums', clap: 'drums', hat: 'drums', cymbal: 'drums', tom: 'drums', perc: 'drums',
  bass: 'bass', reese: 'bass', sub: 'bass', acid: 'bass',
  riser: 'fx', downlifter: 'fx', impact: 'fx', beep: 'voice',
};

/** Level of each character in a drum pattern. Digits 1..9 are ninths. */
const PATTERN_LEVELS: Record<string, number> = { X: 1.15, x: 1, o: 0.6, '-': 0.3 };

/** Eight bars with a job, so a long section keeps moving. */
export interface Phrase {
  index: number;
  /** First bar, and how many (the last phrase may be shorter). */
  bar: number;
  bars: number;
  /**
   * `main` the idea in full, `add` one more layer, `strip` something taken
   * away, `peak` everything. The first is main and the last is peak.
   */
  role: 'main' | 'add' | 'strip' | 'peak';
  isFirst: boolean;
  isLast: boolean;
}

export class SectionWriter {
  readonly events: MusicEvent[] = [];
  readonly lanes: Score['lanes'] = new Map();
  readonly kind: SegmentKind;
  readonly start: number;
  readonly end: number;
  readonly bpm: number;
  /** Lengths in seconds. */
  readonly beat: number;
  readonly step: number;
  readonly bar: number;
  /** Number of bars, counting a short last one. */
  readonly bars: number;
  readonly next: GridSection | null;
  readonly previous: GridSection | null;
  /** The work section ahead, for a rest that leads into its chords. */
  readonly nextWork: GridSection | null;
  readonly workCount: number;
  /** Share of a 16th by which every second 16th comes late, 0..0.5. */
  swing = 0;
  private echoSettings: Partial<EchoSettings> = {};
  private hasAir = false;

  constructor(readonly section: GridSection, readonly grid: Grid, readonly rng: Rng) {
    this.kind = section.kind;
    this.start = section.startSec;
    this.end = section.endSec;
    this.bpm = section.bpm;
    this.beat = 60 / section.bpm;
    this.step = this.beat / 4;
    this.bar = this.beat * 4;
    this.bars = Math.ceil(section.beats / 4);
    this.next = grid.sections[section.index + 1] ?? null;
    this.previous = grid.sections[section.index - 1] ?? null;
    this.nextWork = grid.sections.slice(section.index + 1).find((s) => s.kind === 'work') ?? null;
    this.workCount = grid.drops.length;
  }

  /** Seconds at a bar and 16th step, with swing. Both may be fractions. */
  time(bar: number, step = 0): number {
    const late = Number.isInteger(step) && step % 2 !== 0 ? this.swing : 0;
    return this.start + bar * this.bar + (step + late) * this.step;
  }

  /** Place a one-shot. Anything outside the section is left out. */
  play<Args extends object>(instrument: Instrument<Args>, args: Args, time: number, options: PlayOptions = {}): void {
    if (time < this.start - 1e-6 || time >= this.end - 1e-3) return;
    const bus = options.bus ?? DEFAULT_BUS[instrument.id] ?? 'music';
    const ring = options.ring ?? (bus === 'fx' || bus === 'voice');
    this.events.push({
      time,
      instrument: instrument as Instrument,
      args,
      bus,
      gain: options.gain ?? 1,
      pan: options.pan ?? 0,
      reverb: options.reverb ?? 0,
      echo: options.echo ?? 0,
      duck: options.duck ?? (bus === 'kick' || bus === 'voice' ? 1 : 0),
      until: Math.min(options.until ?? Infinity, ring ? Infinity : this.end),
    });
  }

  /** Place a one-shot at a bar and 16th step. */
  at<Args extends object>(
    bar: number, step: number, instrument: Instrument<Args>, args: Args, options?: PlayOptions,
  ): void {
    this.play(instrument, args, this.time(bar, step), options);
  }

  /**
   * One bar of drums, a character per 16th: `x` full, `X` accent, `o` soft,
   * `-` ghost, `1`-`9` ninths, `.` nothing. Spaces are ignored. Longer
   * patterns run on over the following bars, a bar each call.
   */
  pattern<Args extends object>(
    bar: number, pattern: string, instrument: Instrument<Args>, args: Args, options: PatternOptions = {},
  ): void {
    const steps = pattern.replace(/[\s|]/g, '');
    const { human = 0.1, from = 0, to = 16, gain = 1, ...rest } = options;
    for (let step = from; step < to; step++) {
      const mark = steps[(bar * 16 + step) % steps.length];
      const level = PATTERN_LEVELS[mark] ?? Number(mark) / 9;
      if (!(level > 0)) continue;
      const loose = 1 + human * (this.rng() * 2 - 1);
      this.at(bar, step, instrument, args, { ...rest, gain: gain * level * loose });
    }
  }

  /** Place a sound so that it ends at `end`: risers, reversed cymbals. */
  endAt<Args extends { dur: number }>(instrument: Instrument<Args>, args: Args, end: number, options?: PlayOptions): void {
    const dur = Math.min(args.dur, end - this.start);
    if (dur > 0.05) this.play(instrument, { ...args, dur }, end - dur, { until: end, ...options });
  }

  /**
   * Automate a bus: points of [bar, value], held after the last. `gain` is a
   * factor, `lowpass` and `highpass` are Hz. Back to normal next section.
   */
  automate(target: LaneTarget, param: LaneParam, points: readonly (readonly [bar: number, value: number])[]): void {
    const key = `${target}.${param}`;
    const lane = this.lanes.get(key) ?? [];
    lane.push(...points.map(([bar, value]): [number, number] => [this.time(bar), value]));
    this.lanes.set(key, lane.sort((a, b) => a[0] - b[0]));
  }

  /** Echo time and feedback for this section. */
  echo(settings: Partial<EchoSettings>): void {
    this.echoSettings = { ...this.echoSettings, ...settings };
  }

  /** Cut everything for the last beats, so the drop lands out of nothing. */
  air(beats = 1, floor = 0): void {
    const lane = this.lanes.get('master.gain') ?? [[this.start, 1]];
    const from = this.end - beats * this.beat;
    const kept = lane.filter(([time]) => time < from - 0.012);
    const level = kept.length > 0 ? kept[kept.length - 1][1] : 1;
    this.lanes.set('master.gain', [...kept, [from - 0.012, level], [from, floor]]);
    this.hasAir = floor < 0.1;
  }

  /** Whether `bar` exists and is a full one. */
  isFullBar(bar: number): boolean {
    return (bar + 1) * 4 <= this.section.beats;
  }

  /** The section in groups of `size` bars, each with a role. */
  phrases(size = 8): Phrase[] {
    // A stub of one or two bars joins the phrase before it.
    const count = Math.max(1, Math.round((this.bars - 1) / size + 0.25));
    return Array.from({ length: count }, (_, index) => {
      const isLast = index === count - 1;
      const role = index === 0 ? 'main' : isLast ? 'peak' : index % 2 === 1 ? 'add' : 'strip';
      return { index, bar: index * size, bars: isLast ? this.bars - index * size : size, role, isFirst: index === 0, isLast };
    });
  }

  finish(): Score {
    return { section: this.section, events: this.events, lanes: this.lanes, echo: this.echoSettings, air: this.hasAir };
  }
}

// ---------------------------------------------------------------- harmony

export const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  phrygianDominant: [0, 1, 4, 5, 7, 8, 10],
  minorPentatonic: [0, 3, 5, 7, 10],
  majorPentatonic: [0, 2, 4, 7, 9],
} as const;

export interface Key {
  /** MIDI note of the tonic, about 60. */
  root: number;
  scale: keyof typeof SCALES;
}

/** MIDI note of a scale degree. 0 is the root, 7 the octave, -1 one below. */
export function degreeNote(key: Key, degree: number): number {
  const scale = SCALES[key.scale];
  const octave = Math.floor(degree / scale.length);
  return key.root + 12 * octave + scale[degree - octave * scale.length];
}

export const transpose = (key: Key, semitones: number): Key => ({ ...key, root: key.root + semitones });

export interface Chord {
  /** MIDI note of its root, near the key's root. */
  root: number;
  /** Voiced notes, low to high. */
  notes: number[];
}

/** Scale steps stacked on the root. */
export const CHORD_SHAPES = {
  triad: [0, 2, 4],
  seventh: [0, 2, 4, 6],
  ninth: [0, 2, 4, 6, 8],
  add9: [0, 2, 4, 8],
  sus2: [0, 1, 4],
  sus4: [0, 3, 4],
  sixth: [0, 2, 4, 5],
  power: [0, 4],
} as const;

export type ChordShape = keyof typeof CHORD_SHAPES;

/** Chord on a scale degree (0-based). Seven-note scales only. */
export function chord(key: Key, degree: number, shape: ChordShape = 'seventh'): Chord {
  return {
    root: degreeNote(key, degree),
    notes: CHORD_SHAPES[shape].map((step) => degreeNote(key, degree + step)),
  };
}

/** Move a note by octaves into low..low+11. */
export const fold = (note: number, low: number): number => low + ((((note - low) % 12) + 12) % 12);

/**
 * Re-voice a run of chords inside `low`..`high` so each voice moves as little
 * as it can. This is what makes a progression sound played, not typed.
 */
export function voiceLead(chords: readonly Chord[], low = 53, high = 74): Chord[] {
  let last: number[] | null = null;
  return chords.map((item) => {
    const classes = [...new Set(item.notes.map((note) => ((note % 12) + 12) % 12))];
    let best: number[] = item.notes;
    let bestCost = Infinity;
    for (let base = low; base < low + 12; base++) {
      const notes = classes.map((pitch) => fold(pitch, base)).sort((a, b) => a - b);
      if (notes[notes.length - 1] > high) continue;
      let cost = 0;
      if (last) {
        const before: number[] = last;
        cost = notes.reduce((sum, note) => sum + Math.min(...before.map((old) => Math.abs(old - note))), 0)
          + Math.abs(notes[notes.length - 1] - before[before.length - 1]) * 1.5;
      } else cost = Math.abs(notes.reduce((a, b) => a + b, 0) / notes.length - (low + high) / 2);
      // Two low notes a semitone or tone apart turn to mud.
      if (notes.length > 1 && notes[1] - notes[0] < 3 && notes[0] < 58) cost += 4;
      if (cost < bestCost) {
        bestCost = cost;
        best = notes;
      }
    }
    last = best;
    return { root: item.root, notes: best };
  });
}

/** Degrees to voiced chords. */
export function progression(
  key: Key, degrees: readonly number[], shape: ChordShape = 'seventh', low?: number, high?: number,
): Chord[] {
  return voiceLead(degrees.map((degree) => chord(key, degree, shape)), low, high);
}

// ---------------------------------------------------------------- melody

export interface MelodyNote {
  /** 16ths from the start of the phrase. */
  step: number;
  length: number;
  /** Scale degree, 0 = root. */
  degree: number;
  /** 0..1. */
  level: number;
}

/** A phrase in scale degrees, so it can follow any key or chord. */
export interface Melody {
  bars: number;
  notes: MelodyNote[];
}

/** Rhythms that sit well over a steady beat, as 16ths of a bar. */
const HOOK_RHYTHMS: readonly (readonly number[])[] = [
  [0, 3, 6, 8, 11, 14], [0, 3, 6, 10, 12], [0, 3, 6, 9, 12, 14], [0, 2, 3, 6, 8, 11], [2, 3, 6, 8, 11, 14],
  [0, 4, 6, 7, 10, 12], [0, 3, 4, 7, 10, 12], [0, 6, 8, 11, 14], [0, 2, 6, 8, 10, 14], [4, 6, 7, 10, 12, 14],
  [0, 3, 8, 11], [0, 3, 6, 12], [0, 6, 10, 12], [0, 8, 11, 14],
];

/** One bar: mostly steps, one leap that turns back, notes near `around`. */
function hookBar(rng: Rng, rhythm: readonly number[], around: number, span: number): MelodyNote[] {
  const chordTones = [0, 2, 4, 7, 9];
  let degree = around + rng.pick([0, 0, 2, 4]);
  let direction = rng.chance(0.5) ? 1 : -1;
  const leapAt = rng.int(1, Math.max(1, rhythm.length - 2));
  return rhythm.map((step, i) => {
    if (i === leapAt) {
      degree += direction * rng.int(2, 4);
      direction = -direction;
    } else if (i > 0 && !rng.chance(0.3)) degree += direction;
    if (degree > around + span) { degree = around + span - 1; direction = -1; }
    if (degree < around - 2) { degree = around - 1; direction = 1; }
    if (step % 8 === 0 && !chordTones.includes(((degree % 7) + 7) % 7)) degree += direction;
    const until = rhythm[i + 1] ?? 16;
    return { step, length: Math.min(until - step, 4), degree, level: step % 4 === 0 ? 1 : 0.85 };
  });
}

export interface MelodyOptions {
  /** 0 sparse .. 1 busy. */
  density?: number;
  /** Lowest home degree and how far it climbs. */
  around?: number;
  span?: number;
}

/**
 * An eight-bar tune from a one-bar hook: call, answer, call, turn; then the
 * same again with a higher answer and an ending that comes home.
 */
export function makeMelody(rng: Rng, options: MelodyOptions = {}): Melody {
  const { density = 0.5, around = 0, span = 6 } = options;
  const byDensity = [...HOOK_RHYTHMS].sort((a, b) => a.length - b.length);
  const centre = density * (byDensity.length - 1);
  const rhythm = (): readonly number[] => byDensity[clamp(Math.round(centre + rng.range(-3, 3)), 0, byDensity.length - 1)];
  const call = hookBar(rng, rhythm(), around, span);
  const answer = hookBar(rng, rhythm(), around, span);
  const moved = (notes: MelodyNote[], by: number): MelodyNote[] => notes.map((n) => ({ ...n, degree: n.degree + by }));
  const endOn = (notes: MelodyNote[], degree: number): MelodyNote[] => {
    const kept = notes.filter((note) => note.step < 12);
    const last = kept[kept.length - 1];
    return kept.map((note) => (note === last ? { ...note, degree: around + degree, length: 16 - note.step } : note));
  };
  // Same rhythm, new tail: the ear knows it and still gets something new.
  const twist = call.map((note, i) => (i >= call.length - 2 ? { ...note, degree: note.degree + rng.pick([1, 2, -1]) } : note));
  const lift = rng.pick([1, 2]);
  const bars = [call, answer, twist, endOn(answer, 4), call, moved(answer, lift), moved(twist, lift), endOn(call, rng.pick([0, 0, 2]))];
  return { bars: 8, notes: bars.flatMap((notes, bar) => notes.map((note) => ({ ...note, step: note.step + bar * 16 }))) };
}

/** The nearest of a chord's three notes, all in scale degrees. */
function nearChord(degree: number, chordDegree: number): number {
  const above = (((degree - chordDegree) % 7) + 7) % 7;
  return degree + [0, -1, 0, -1, 0, -1, 1][above];
}

/**
 * A tune that comes back, played as a band would the next time round. The call
 * and the last note stay, so everybody knows it; the answer finds a new way
 * out, and in turn the tune gets passing notes, moves its second call by an
 * octave, or answers from another octave. `round` counts the returns: 0 is the
 * tune as written. `move` is the chord degree of each bar, so what changes
 * still fits the harmony. Eight bars and seven-note scales only.
 */
export function develop(rng: Rng, melody: Melody, round: number, move: readonly number[]): Melody {
  if (round <= 0) return melody;
  const barOf = (note: MelodyNote): number => Math.floor(note.step / 16);
  const fit = (note: MelodyNote, degree: number): number =>
    note.step % 4 === 0 || note.length >= 3 ? nearChord(degree, move[barOf(note) % move.length]) : degree;
  const mean = melody.notes.reduce((sum, note) => sum + note.degree, 0) / Math.max(1, melody.notes.length);

  let notes = melody.notes.map((note) => ({ ...note }));
  const target = (index: number): number => {
    const tone = [4, 2, 7, 0, 5][index % 5];
    return tone + 7 * Math.round((mean - tone) / 7);
  };
  // Walk from the note before to a new resting place.
  const newTail = (bar: number, count: number, goal: number): void => {
    const phrase = notes.filter((note) => barOf(note) === bar || barOf(note) === bar - 1);
    const tail = phrase.slice(-Math.min(count, phrase.length - 1));
    const start = phrase[phrase.length - tail.length - 1]?.degree ?? goal;
    tail.forEach((note, i) => {
      note.degree = fit(note, Math.round(start + ((goal - start) * (i + 1)) / tail.length));
    });
  };
  newTail(3, 2 + ((round + Math.floor(round / 4)) % 3), target(round));
  newTail(6, 2, target(round + 1 + Math.floor(round / 5)) + 1);

  /** Move two bars an octave if they stay where a tune can be sung. */
  const jump = (from: number): boolean => {
    const own = notes.filter((note) => barOf(note) === from || barOf(note) === from + 1);
    const degrees = own.map((note) => note.degree);
    const by = Math.max(...degrees) <= 6 ? 7 : Math.min(...degrees) >= 4 ? -7 : 0;
    for (const note of own) note.degree += by;
    return by !== 0;
  };
  const way = round % 4;
  if (way === 1 || (way === 3 && !jump(4)) || (way === 0 && !jump(2))) {
    // Long notes walk into the next one.
    notes = notes.flatMap((note, i) => {
      const next = notes[i + 1];
      const gap = next ? next.step - note.step : 0;
      if (gap < 4 || note.length < 3 || barOf(note) % 4 === 0 || rng.chance(0.25)) return [note];
      const step = next.degree - note.degree;
      const between = note.degree + (Math.abs(step) > 1 ? Math.round(step / 2) : step >= 0 ? 1 : -1);
      return [{ ...note, length: Math.min(note.length, gap - 2) }, { step: next.step - 2, length: 2, degree: between, level: 0.75 }];
    });
  }
  return { bars: melody.bars, notes };
}

/** The notes of one bar (wrapping), with `step` counted from that bar. */
export function melodyBar(melody: Melody, bar: number): MelodyNote[] {
  const from = (bar % melody.bars) * 16;
  return melody.notes.filter((n) => n.step >= from && n.step < from + 16).map((n) => ({ ...n, step: n.step - from }));
}

/**
 * MIDI note for a melody note over a chord. On the beat, or when held, it
 * moves to the nearest chord tone; in passing it keeps its scale degree.
 */
export function noteOver(key: Key, note: MelodyNote, over: Chord): number {
  const plain = degreeNote(key, note.degree);
  if (note.step % 4 !== 0 && note.length < 3) return plain;
  let best = plain;
  let distance = 3;
  for (const tone of [over.root, ...over.notes]) {
    const near = fold(tone, plain - 5);
    if (Math.abs(near - plain) < distance) {
      distance = Math.abs(near - plain);
      best = near;
    }
  }
  return best;
}

// ---------------------------------------------------------------- arrangement

export interface BuildOptions {
  /** Bars from the start of the build to the drop. */
  bars?: number;
  /** Beats of silence before the drop, and what is left in them. */
  air?: number;
  floor?: number;
  /** Tone the riser climbs to, usually the root of the drop. */
  note?: number;
  gain?: number;
  /** Level of the snare roll, 0 for none, and the sound to roll. */
  roll?: number;
  rollWith?: Instrument;
  rollArgs?: object;
  riser?: Partial<RiserArgs>;
}

/** The end of a rest: riser, a roll that doubles its speed, then air. */
export function buildUp(s: SectionWriter, options: BuildOptions = {}): void {
  const { air = 1, floor = 0, note, gain = 0.4, roll = 0.3, rollWith = snare, rollArgs = { decay: 0.05, bright: 1800 } } = options;
  const bars = Math.min(options.bars ?? 4, s.section.beats / 4);
  const stop = s.end - air * s.beat;
  s.endAt(riser, { dur: bars * s.bar - air * s.beat, note, ...options.riser }, stop, { gain, reverb: 0.15 });
  if (roll > 0) {
    const length = Math.min(bars, 4) * s.bar - air * s.beat;
    let time = stop - length;
    while (time < stop - 1e-3) {
      const u = (time - (stop - length)) / length;
      s.play(rollWith, rollArgs, time, { bus: 'drums', gain: roll * (0.25 + 0.75 * u * u), reverb: 0.12 });
      time += s.beat * (u < 0.5 - 1e-6 ? 1 : u < 0.75 - 1e-6 ? 0.5 : 0.25);
    }
  }
  if (air > 0) s.air(air, floor);
}

/** The first beat of a section: boom, crash and a falling sweep. */
export function dropHit(s: SectionWriter, gain = 1, options: { tone?: number; bright?: number } = {}): void {
  s.play(impact, options, s.start, { gain: 0.5 * gain, reverb: 0.1 });
  s.play(cymbal, { decay: 0.7 }, s.start, { bus: 'fx', gain: 0.4 * gain, reverb: 0.15 });
  s.play(downlifter, { dur: 2 * s.bar }, s.start, { gain: 0.14 * gain });
}

/** Three beeps before each work section, and a lower one as it ends. */
export function addCountdown(s: SectionWriter): void {
  for (const drop of s.grid.drops) {
    for (const before of [3, 2, 1]) s.play(beep, {}, drop - before, { gain: 0.4 });
  }
  if (s.previous?.kind === 'work') s.play(beep, { tone: 587, dur: 0.3 }, s.start, { gain: 0.4 });
}
