/**
 * Hardstyle: distorted kicks tuned to the chords, reverse bass, screeches and
 * a big detuned lead.
 *
 * The song has one theme, an anthem written by hand below. It opens the class,
 * comes back every third round and ends it a tone higher. The rounds between
 * have their own tune and their own way to hit: reverse bass, raw or rave.
 */

import {
  TAU, clamp, decay, drive, eq, fadeEnds, filter, hz, mixInto, noise, normalize, osc, shape, stack, stereo,
  type Rng, type Stereo,
} from '../dsp';
import { clap, cymbal, hat, impact, kick, pad, perc, piano, pluck, snare, sub } from '../instruments';
import { defineInstrument } from '../render';
import {
  buildUp, chord, degreeNote, develop, dropHit, fold, melodyBar, progression, transpose,
  type Chord, type Key, type Melody, type MelodyNote, type Phrase, type SectionWriter, type SongContext, type Style,
} from '../style';

// ---------------------------------------------------------------- tunes

/**
 * Eight bars of tune over eight chords, a character per 16th: a degree starts
 * a note, `-` holds it, `.` rests. x y z are the three steps under the root,
 * 7 is its octave, and A to E carry on from 9. The notes were written against
 * the chords, passing tones included, so nothing moves them later.
 */
interface Tune {
  move: readonly number[];
  bars: readonly string[];
}

const TUNES: readonly Tune[] = [
  {
    move: [5, 6, 0, 0, 5, 6, 2, 0],
    bars: [
      '9--8--7---4-7---', '8--7--6---6-8---', '9--8--9---B---9-', '7-------4-6-7---',
      '9--8--7---4-7---', '8--7--8---A-8---', 'B--A--9---8-9---', '7-----------4-7-',
    ],
  },
  {
    move: [0, 5, 2, 6],
    bars: [
      '4---7-----8-9---', '9-----8-7---5---', '6---9-----A-B---', 'A-----9-8-------',
      '4---7-----8-9---', 'C-----B-9---7---', 'B---9-----8-9---', '8-----6-8---A---',
    ],
  },
  {
    move: [0, 0, 5, 6],
    bars: [
      '7-7--7-4-7--9-8-', '7-7--7-4-----4-6', '7-7--7-5-7--9-8-', '6-6--6-8-------.',
      '7-7--7-4-7--9-8-', 'B-B--9-7-----7-8', '9-9--8-7-5--7---', '8-8--6-8---A-8--',
    ],
  },
  {
    move: [0, 2, 6, 5],
    bars: [
      '7--.7-9-8--.7-4-', '6--.6-9-B--.9-6-', '8--.8-A-8--.6-8-', '7-----5-7---9---',
      '7--.7-9-8--.7-4-', 'B--.B-D-B--.9-B-', 'A--.A-8-A--.8-6-', '7---8---9-------',
    ],
  },
  {
    move: [5, 3, 0, 4],
    bars: [
      '5---7--9---8-7--', 'A---9--7---5-7--', 'B-----9-7-----9-', '8-------6-7-8---',
      '5---7--9---8-7--', 'A---C--A---9-7--', '9-----B-E-------', 'B---8---6---8---',
    ],
  },
  {
    move: [0, 6, 5, 6],
    bars: [
      '9-------7---8---', '8-----6---4-6---', '7-------5---7---', '8---------6-8-A-',
      'B-------9---A---', 'A-----8---6-8---', '9-----8-7-----5-', '6---8---A---8---',
    ],
  },
  {
    move: [0, 5, 6, 0, 3, 5, 6, 6],
    bars: [
      '7-4-7-9--8-7----', '7-5-7-9--C-9----', '8-6-8-A--9-8----', '9--8--7-----4---',
      'A-7-A-C--B-A----', '9-7-9-C--B-9----', 'A--9--8--9--A---', 'B--A--8---------',
    ],
  },
  {
    move: [5, 5, 6, 0, 5, 5, 6, 4],
    bars: [
      '9---7--5----7-8-', '9---C--9----8-7-', '8---6--8----8-9-', 'B-----9-7-------',
      '9---7--5----7-8-', '9---C--E----C-9-', 'A---8--6----8-A-', 'B---------8-6---',
    ],
  },
];

const DEGREES = 'xyz0123456789ABCDE';

function readTune(tune: Tune): Melody {
  const notes: MelodyNote[] = [];
  tune.bars.forEach((text, bar) => {
    [...text].forEach((mark, step) => {
      if (mark === '-' && notes.length > 0) notes[notes.length - 1].length++;
      const at = DEGREES.indexOf(mark);
      if (at >= 0) notes.push({ step: bar * 16 + step, length: 1, degree: at - 3, level: step % 4 === 0 ? 1 : 0.88 });
    });
  });
  return { bars: 8, notes };
}

/** Ways to play a tune again without losing it. */
function varyTune(rng: Rng, melody: Melody, kind: number): Melody {
  if (kind === 0) return melody;
  const out: MelodyNote[] = [];
  melody.notes.forEach((note, i) => {
    const next = melody.notes[i + 1];
    const step = next ? next.degree - note.degree : 0;
    if (kind === 1 && note.length >= 4) {
      // Hammered: long notes are struck again, on the off-beat.
      out.push({ ...note, length: 2 }, { ...note, step: note.step + 2, length: note.length - 2, level: 0.8 });
    } else if (kind === 2 && note.length >= 4 && Math.abs(step) >= 2 && rng.chance(0.7)) {
      // Walks into the next note.
      out.push({ ...note, length: note.length - 2 }, { ...note, step: note.step + note.length - 2, length: 2, degree: note.degree + Math.sign(step), level: 0.75 });
    } else out.push(note);
  });
  return { bars: melody.bars, notes: out };
}

// ---------------------------------------------------------------- the song

type SceneId = 'anthem' | 'reverse' | 'raw' | 'rave';

interface Part {
  scene: SceneId;
  key: Key;
  chords: Chord[];
  melody: Melody;
  /** The same tune, played another way in later phrases. */
  again: Melody;
  isTheme: boolean;
  variant: number;
  /** Kick character: 0 round, 1 biting, 2 hollow. */
  kick: number;
  /** Cents between the lead's voices. */
  detune: number;
  base: number;
}

interface HardstyleSong {
  parts: Part[];
}

const of = <T,>(list: readonly T[], index: number): T => list[((index % list.length) + list.length) % list.length];

function writeSong({ rng, workCount }: SongContext): HardstyleSong {
  const key: Key = { root: rng.int(52, 57), scale: 'minor' };
  const tunes = rng.shuffle(TUNES);
  const scenes = rng.shuffle<SceneId>(['reverse', 'raw', 'rave']);
  const themeWay = rng.int(0, 2);
  const themeKick = rng.int(0, 2);
  const detune = rng.pick([20, 25, 30]);
  let other = 0;
  let returns = 0;
  const parts = Array.from({ length: Math.max(1, workCount) }, (_, i): Part => {
    const own = rng.fork(`part ${i}`);
    const isLast = i === workCount - 1;
    const isTheme = i === 0 || isLast || i % 3 === 0;
    const lift = isLast && workCount > 1 ? 2 : 0;
    const partKey = transpose(key, isTheme ? lift : own.pick([0, 0, -2, 3, 1]));
    const tune = isTheme ? tunes[0] : tunes[1 + (other % (tunes.length - 1))];
    // How often this tune has been here before. The last theme comes home.
    const round = isTheme ? (isLast ? 0 : returns++) : Math.floor(other / (tunes.length - 1));
    const scene = isTheme ? 'anthem' : of(scenes, other);
    if (!isTheme) other++;
    const plain = develop(own.fork('develop'), readTune(tune), round, tune.move);
    const chords = progression(partKey, tune.move, 'triad', 52, 72);
    const way = isTheme ? themeWay : own.int(0, 2);
    return {
      scene,
      key: partKey,
      chords,
      base: lowestNote(chords),
      melody: varyTune(own, plain, way),
      again: varyTune(own, plain, (way + 1 + own.int(0, 1)) % 3),
      isTheme,
      variant: own.int(0, 2) + round,
      kick: isTheme ? themeKick : (themeKick + 1 + (other % 2)) % 3,
      detune,
    };
  });
  return { parts };
}

// ---------------------------------------------------------------- sounds

const mono = (seconds: number, sampleRate: number): Stereo => {
  const left = new Float32Array(Math.max(1, Math.round(seconds * sampleRate)));
  return { left, right: left };
};

/** Hits hard, then a tail in key that is driven, coloured and driven again. */
const hardKick = defineInstrument<{ note: number; dur: number; kind?: number; punch?: number }>(
  'hardstyle.kick',
  ({ note, dur, kind = 0, punch = 1 }, { sampleRate, rng }) => {
    const f = hz(note);
    const sound = mono(dur + 0.02, sampleRate);
    const x = sound.left;
    const fall = [0.021, 0.017, 0.025][kind];
    const phaseAt = (t: number): number =>
      f * t + 250 * fall * (1 - Math.exp(-t / fall)) + 950 * 0.0042 * (1 - Math.exp(-t / 0.0042));
    for (let i = 0; i < x.length; i++) {
      const t = i / sampleRate;
      x[i] = Math.sin(TAU * phaseAt(t) + 0.25);
    }
    drive(sound, [3.2, 5.5, 4][kind], [0.25, 0.5, 0.8][kind]);
    filter(sound, sampleRate, 'highpass', 38);
    // The colour of the tail sinks as it rings: that is its growl.
    const colour: Stereo = mono(dur + 0.02, sampleRate);
    colour.left.set(x);
    const top = [900, 1500, 1150][kind];
    filter(colour, sampleRate, 'bandpass', (t) => top * Math.exp(-t / 0.16) + [260, 420, 330][kind], [1.1, 1.6, 2.6][kind]);
    mixInto(sound, colour, [1.1, 1.7, 1.8][kind]);
    drive(sound, [2, 2.6, 2.2][kind], 0.1);
    eq(
      sound, sampleRate,
      { type: 'peak', frequency: f * 2.1, gainDb: 3, q: 0.9 },
      { type: 'peak', frequency: 420, gainDb: -3, q: 1 },
      { type: 'peak', frequency: 2600, gainDb: 3, q: 0.8 },
    );
    filter(sound, sampleRate, 'lowpass', (t) => 9000 * decay(t, 0.05) + 3600, 0.7);
    shape(sound, sampleRate, (t) => (0.72 + 0.28 * decay(t, 0.05)) * clamp((dur - t) / 0.03, 0, 1));
    // A clean bottom in step with the dirt, for weight.
    const low = mono(dur + 0.02, sampleRate);
    for (let i = 0; i < low.left.length; i++) {
      const t = i / sampleRate;
      low.left[i] = Math.sin(TAU * phaseAt(t) + 0.25) * clamp((dur - t) / 0.04, 0, 1);
    }
    filter(low, sampleRate, 'lowpass', 150);
    mixInto(sound, low, 0.75);
    const tick = mono(0.05, sampleRate);
    noise(tick, rng, 0.8);
    osc(tick, sampleRate, 1900, { wave: 'triangle', bend: (t) => 0.3 + decay(t, 0.006) });
    filter(tick, sampleRate, 'bandpass', 3000, 0.6);
    shape(tick, sampleRate, (t) => decay(t, 0.007) * punch);
    mixInto(sound, tick);
    fadeEnds(sound, sampleRate, 0.0003, 0.012);
    return normalize(sound);
  },
);

/** Swells from nothing between two kicks, and stops dead for the next. */
const reverseBass = defineInstrument<{ note: number; dur: number; bite?: number }>(
  'hardstyle.reverse',
  ({ note, dur, bite = 1 }, { sampleRate }) => {
    const f = hz(note);
    const sound = mono(dur, sampleRate);
    osc(sound, sampleRate, f, { wave: 'saw', phase: 0.5 });
    osc(sound, sampleRate, f * 1.004, { wave: 'square', phase: 0.1, gainLeft: 0.6 });
    osc(sound, sampleRate, f * 2, { wave: 'saw', gainLeft: 0.5 });
    filter(sound, sampleRate, 'lowpass', (t) => 260 + 1500 * bite * (t / dur) ** 1.6, 2, 4);
    shape(sound, sampleRate, (t) => Math.min(1, t / dur * 1.25) ** 0.9);
    drive(sound, 4, 0.2);
    filter(sound, sampleRate, 'highpass', 95);
    const low = mono(dur, sampleRate);
    osc(low, sampleRate, f, { wave: 'sine' });
    shape(low, sampleRate, (t) => Math.min(1, (t / dur) * 1.3));
    mixInto(sound, low, 1.15);
    fadeEnds(sound, sampleRate, 0.002, 0.008);
    return normalize(sound);
  },
);

/** The anthem sound: a wall of saws, with a bite at the start of each note. */
const anthemLead = defineInstrument<{ note: readonly number[]; dur: number; detune?: number; cutoff?: number; from?: number }>(
  'hardstyle.lead',
  ({ note, dur, detune = 25, cutoff = 7000, from }, { sampleRate, rng }) => {
    const sound = stereo(dur + 0.07, sampleRate);
    note.forEach((n, i) => {
      const slide = i === 0 && from !== undefined ? from - n : 0;
      const bend = (t: number): number => 2 ** ((slide * decay(t, 0.018) + 0.35 * decay(t, 0.008)) / 12);
      const top = i === 0;
      stack(sound, sampleRate, hz(n), rng, { voices: top ? 7 : 4, detune, width: top ? 0.75 : 1, gain: top ? 1 : 0.5, bend });
      if (top) {
        stack(sound, sampleRate, hz(n + 12), rng, { voices: 4, detune: detune * 0.8, width: 1, gain: 0.42, bend });
        osc(sound, sampleRate, hz(n), { wave: 'square', gainLeft: 0.22, gainRight: 0.22, bend });
      }
    });
    filter(sound, sampleRate, 'lowpass', (t) => cutoff * (0.75 + 0.6 * decay(t, 0.06)), 0.9);
    filter(sound, sampleRate, 'highpass', 230);
    shape(sound, sampleRate, (t) => (t < 0.002 ? t / 0.002 : 0.78 + 0.22 * decay(t, 0.09)) * (t < dur ? 1 : (1 - (t - dur) / 0.07) ** 2) * 0.6);
    drive(sound, 1.7);
    eq(sound, sampleRate, { type: 'peak', frequency: 2800, gainDb: 2.5, q: 0.7 });
    fadeEnds(sound, sampleRate, 0.0005, 0.005);
    return sound;
  },
);

/** A saw forced through a whistling filter and torn up. */
const screech = defineInstrument<{ note: number; dur: number; low?: number; high?: number; bend?: number; rate?: number }>(
  'hardstyle.screech',
  ({ note, dur, low = 700, high = 2600, bend = 0, rate = 0 }, { sampleRate, rng }) => {
    const sound = stereo(dur + 0.03, sampleRate);
    const curve = (t: number): number => 2 ** ((bend * clamp(t / dur, 0, 1) ** 1.5) / 12);
    stack(sound, sampleRate, hz(note), rng, { voices: 3, detune: 14, width: 0.5, bend: curve });
    osc(sound, sampleRate, hz(note) * 1.5, { wave: 'square', gainLeft: 0.4, gainRight: 0.4, bend: curve });
    drive(sound, 3);
    const mouth = (t: number): number => {
      const u = clamp(t / dur, 0, 1);
      const open = rate > 0 ? 0.5 - 0.5 * Math.cos(TAU * rate * u) : Math.sin(Math.PI * u ** 0.6);
      return low * (high / low) ** open;
    };
    const whistle: Stereo = { left: sound.left.slice(), right: sound.right.slice() };
    filter(whistle, sampleRate, 'bandpass', mouth, 7);
    filter(sound, sampleRate, 'bandpass', (t) => mouth(t) * 1.9, 2.4);
    mixInto(sound, whistle, 2.2);
    drive(sound, 3.4, 0.15);
    filter(sound, sampleRate, 'highpass', 300);
    filter(sound, sampleRate, 'lowpass', 8500);
    shape(sound, sampleRate, (t) => (t < dur ? Math.min(1, t / 0.003) : (1 - (t - dur) / 0.03) ** 2));
    fadeEnds(sound, sampleRate, 0.001, 0.005);
    return normalize(sound, 0.8);
  },
);

/** Rave stab: pulses that dive into the note, with an octave under them. */
const hoover = defineInstrument<{ note: number; dur: number; dive?: number }>(
  'hardstyle.hoover',
  ({ note, dur, dive = 5 }, { sampleRate, rng }) => {
    const sound = stereo(dur + 0.05, sampleRate);
    const bend = (t: number): number => 2 ** ((dive * decay(t, 0.03) + 0.25 * Math.sin(TAU * 6.5 * t) * clamp(t * 4, 0, 1)) / 12);
    stack(sound, sampleRate, hz(note), rng, { voices: 5, detune: 28, width: 0.9, bend });
    stack(sound, sampleRate, hz(note + 7), rng, { voices: 3, detune: 20, width: 0.8, gain: 0.45, bend });
    stack(sound, sampleRate, hz(note - 12), rng, { wave: 'square', voices: 3, detune: 16, width: 0.4, gain: 0.7, bend });
    filter(sound, sampleRate, 'lowpass', (t) => 2600 + 4200 * decay(t, 0.12), 1.2);
    filter(sound, sampleRate, 'highpass', 180);
    drive(sound, 1.8);
    shape(sound, sampleRate, (t) => 0.7 * Math.min(1, t / 0.002) * (t < dur ? 1 : (1 - (t - dur) / 0.05) ** 2));
    fadeEnds(sound, sampleRate, 0.0005, 0.005);
    return sound;
  },
);

// ---------------------------------------------------------------- drums and low end

/** The octave of the kicks: wherever these chords weigh most, near 50 Hz. */
function lowestNote(chords: readonly Chord[]): number {
  const strain = (base: number): number => chords.reduce((sum, { root }) => sum + Math.abs(fold(root, base) - 32), 0);
  return [26, 27, 28, 29, 30].reduce((best, base) => (strain(base) < strain(best) ? base : best));
}

/** Kick patterns: straight, and broken ones for raw rounds. */
const STRAIGHT = 'x...x...x...x...';
const BROKEN = ['x...x...x..x..x.', 'x..x..x.x...x...', 'x...x.x.x...x.x.'];

function kicks(s: SectionWriter, bar: number, part: Part, pattern: string): void {
  const low = fold(of(part.chords, bar).root, part.base);
  const hits = [...pattern].flatMap((mark, step) => (mark === 'x' ? [step] : []));
  hits.forEach((step, i) => {
    const room = (hits[i + 1] ?? 16) - step;
    const dur = Math.min(room, 4) * s.step * (room >= 4 ? 0.9 : 0.94);
    s.at(bar, step, hardKick, { note: low, dur, kind: part.kick }, { bus: 'kick', gain: 0.92, duck: 1 });
  });
}

/** Kicks that climb through the chord into the next phrase. */
function kickRoll(s: SectionWriter, bar: number, part: Part, kind: number, gain = 0.92): void {
  const low = fold(of(part.chords, bar).root, part.base);
  const rolls: readonly (readonly (readonly [step: number, up: number])[])[] = [
    [[0, 0], [4, 0], [8, 0], [10, 3], [12, 7], [13, 7], [14, 12], [15, 12]],
    [[0, 0], [3, 0], [6, 0], [8, 5], [10, 5], [12, 7], [13, 7], [14, 10], [15, 12]],
    [[0, 0], [4, 0], [8, 12], [9, 12], [10, 7], [11, 7], [12, 5], [13, 3], [14, 0]],
  ];
  const roll = of(rolls, kind);
  roll.forEach(([step, up], i) => {
    const room = (roll[i + 1]?.[0] ?? 16) - step;
    s.at(bar, step, hardKick, { note: low + up, dur: room * s.step * 0.92, kind: part.kick }, { bus: 'kick', gain, duck: 1 });
  });
}

function reverse(s: SectionWriter, bar: number, part: Part): void {
  const low = fold(of(part.chords, bar).root, part.base);
  const next = fold(of(part.chords, bar + 1).root, part.base);
  const shapes = [[0, 0, 0, 0], [0, 0, 12, 0], [0, 7, 0, 12]];
  const ups = of(shapes, part.variant + (bar % 2));
  for (let beat = 0; beat < 4; beat++) {
    s.at(bar, beat * 4, hardKick, { note: low, dur: s.step * 1.3, kind: part.kick, punch: 1.2 }, { bus: 'kick', gain: 0.95, duck: 1 });
    const note = beat === 3 && bar % 4 === 3 ? next : low + ups[beat];
    s.play(reverseBass, { note, dur: s.step * 2.7 }, s.time(bar, beat * 4) + s.step * 1.25, { bus: 'bass', gain: 0.86 });
  }
}

function tops(s: SectionWriter, bar: number, part: Part, full: boolean): void {
  s.pattern(bar, '..x...x...x...x.', hat, { decay: 0.1, bright: 6200, metal: 0.35 }, { gain: 0.42, human: 0.05 });
  s.pattern(bar, '....x.......x...', clap, { decay: 0.1, body: 0.2, tone: 2100 }, { gain: 0.42, human: 0.03, reverb: 0.15 });
  s.pattern(bar, of(['o-.-o-.-o-.-o-.-', '-.o--.o--.o--.oo', '.o.o.o.o.o.o.o.o'], part.variant), hat, { decay: 0.02, take: bar % 3 }, { gain: 0.2, pan: 0.2, human: 0.25 });
  if (!full) return;
  s.pattern(bar, 'x.x.x.x.x.x.x.x.', cymbal, { decay: 0.22, ping: 0.6, bright: 5000 }, { gain: 0.17, pan: -0.2 });
  s.pattern(bar, '7363736373637363', perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.14, pan: -0.35 });
}

// ---------------------------------------------------------------- tunes in their sounds

const WET = { reverb: 0.26, echo: 0.2 };

/** The note itself, two chord tones under it, and its octave below. */
function harmonised(top: number, over: Chord): number[] {
  const under: number[] = [];
  for (const tone of over.notes) {
    const near = fold(tone, top - 14);
    if (near <= top - 3) under.push(near);
  }
  return [top, ...new Set([...under.sort((a, b) => b - a).slice(0, 2), top - 12])];
}

function anthem(s: SectionWriter, bar: number, part: Part, tune: Melody, level: number, cutoff = 7000): void {
  const over = of(part.chords, bar);
  let from: number | undefined;
  for (const note of melodyBar(tune, bar)) {
    const top = degreeNote(part.key, note.degree);
    const slides = from !== undefined && note.length >= 4 && Math.abs(from - top) <= 5 ? from : undefined;
    s.at(bar, note.step, anthemLead, {
      note: harmonised(top, over), dur: note.length * s.step * 0.92, detune: part.detune, cutoff, from: slides,
    }, { gain: 0.5 * level * note.level, ...WET });
    from = top;
  }
}

/** Off-beat chords and a running arpeggio: movement around the tune. */
function sparkle(s: SectionWriter, bar: number, part: Part, level: number): void {
  const { notes } = of(part.chords, bar);
  const order = of([[0, 1, 2, 1], [2, 1, 0, 1], [0, 2, 1, 2]], part.variant);
  for (let step = 0; step < 16; step++) {
    if (step % 4 === 0) continue;
    const note = notes[order[step % 4] % notes.length] + (step % 8 > 4 ? 24 : 12);
    s.at(bar, step, pluck, { note, dur: s.step * 0.7, voices: 5, cutoff: 1800, env: 5000, decay: 0.07 }, { gain: 0.17 * level, pan: step % 2 ? 0.45 : -0.45, reverb: 0.2, echo: 0.25 });
  }
}

/** The tune as short stabs, for the space reverse bass leaves. */
function stabs(s: SectionWriter, bar: number, part: Part, tune: Melody, level: number): void {
  for (const note of melodyBar(tune, bar)) {
    const top = degreeNote(part.key, note.degree);
    s.at(bar, note.step, pluck, {
      note: [top, top - 12], dur: Math.min(note.length, 3) * s.step * 0.8, voices: 7, detune: 22, cutoff: 2400, env: 6000, sustain: 0.5, drive: 1.5,
    }, { gain: 0.55 * level * note.level, ...WET });
  }
}

function hoovers(s: SectionWriter, bar: number, part: Part, tune: Melody, level: number): void {
  for (const note of melodyBar(tune, bar)) {
    const top = degreeNote(part.key, note.degree);
    s.at(bar, note.step, hoover, { note: top - 12, dur: Math.min(note.length, 4) * s.step * 0.9, dive: note.step % 8 === 0 ? 7 : 3 }, { gain: 0.42 * level * note.level, reverb: 0.2, echo: 0.12 });
  }
}

/** Two bars of question, two of answer: [step, steps long, semitones up, shape]. */
const SCREECHES: readonly (readonly (readonly (readonly [number, number, number, number])[])[])[] = [
  [
    [[2, 2, 0, 0], [6, 2, 0, 0], [10, 1, 0, 0], [11, 1, 3, 0], [14, 2, 0, 1]],
    [[2, 2, 0, 0], [6, 2, 0, 0], [8, 8, 7, 2]],
    [[2, 2, 0, 0], [6, 2, 0, 0], [10, 1, 0, 0], [11, 1, 3, 0], [14, 2, 5, 1]],
    [[0, 3, 7, 1], [3, 3, 5, 1], [6, 2, 3, 0], [8, 6, 0, 3]],
  ],
  [
    [[0, 3, 0, 1], [3, 3, 0, 1], [6, 2, 3, 0], [10, 2, 1, 0], [12, 3, 0, 1]],
    [[0, 3, 0, 1], [3, 3, 0, 1], [6, 2, 7, 0], [8, 7, 5, 3]],
    [[0, 3, 0, 1], [3, 3, 0, 1], [6, 2, 3, 0], [10, 2, 1, 0], [12, 3, 0, 1]],
    [[0, 1, 12, 0], [2, 1, 12, 0], [4, 1, 10, 0], [6, 1, 7, 0], [8, 8, 0, 2]],
  ],
  [
    [[2, 1, 0, 0], [3, 1, 0, 0], [6, 2, 0, 1], [10, 1, 7, 0], [11, 1, 7, 0], [14, 2, 5, 1]],
    [[2, 1, 0, 0], [3, 1, 0, 0], [6, 2, 0, 1], [8, 4, 3, 2], [12, 4, 1, 2]],
    [[2, 1, 0, 0], [3, 1, 0, 0], [6, 2, 0, 1], [10, 1, 7, 0], [11, 1, 7, 0], [14, 2, 8, 1]],
    [[0, 6, 7, 3], [8, 2, 5, 0], [10, 2, 3, 0], [12, 4, 0, 1]],
  ],
];

function screeches(s: SectionWriter, bar: number, part: Part, level: number): void {
  const root = fold(part.key.root, 52);
  for (const [step, length, up, form] of of(of(SCREECHES, part.variant), bar)) {
    const shapeOf = [{ low: 900, high: 2300 }, { low: 600, high: 3000 }, { low: 500, high: 3400, rate: 3 }, { low: 700, high: 3200, bend: 12 }][form];
    s.at(bar, step, screech, { note: root + up, dur: length * s.step * 0.9, ...shapeOf }, { gain: 0.5 * level, pan: (bar % 2 ? 0.12 : -0.12), reverb: 0.14, echo: 0.12 });
  }
}

// ---------------------------------------------------------------- sections

type Mode = 'anthem' | 'reverse' | 'raw' | 'rave' | 'break';

/** What each phrase of a round does: its first half and its second. */
function modesOf(part: Part, phrase: Phrase, isLong: boolean): [Mode, Mode] {
  const { role, index } = phrase;
  if (isLong && index % 5 === 4 && !phrase.isLast) return ['break', 'anthem'];
  if (isLong && index % 5 === 3 && !phrase.isLast) return [part.scene === 'raw' ? 'reverse' : 'raw', 'raw'];
  if (part.scene === 'anthem') return role === 'strip' ? ['reverse', 'anthem'] : ['anthem', 'anthem'];
  if (part.scene === 'reverse') return role === 'peak' || role === 'strip' ? ['anthem', 'anthem'] : ['reverse', 'reverse'];
  if (part.scene === 'raw') return role === 'peak' ? ['raw', 'anthem'] : role === 'strip' ? ['reverse', 'raw'] : ['raw', 'raw'];
  return role === 'strip' ? ['reverse', 'rave'] : ['rave', role === 'peak' ? 'anthem' : 'rave'];
}

function writeWork(s: SectionWriter, part: Part): void {
  const full = s.section.isLastWork && s.workCount > 1;
  dropHit(s, full ? 1.2 : 1);
  s.echo({ beats: 0.75, feedback: 0.34 });
  const phrases = s.phrases();
  const isLong = phrases.length > 5;
  for (const phrase of phrases) {
    const modes = modesOf(part, phrase, isLong);
    const peak = phrase.role === 'peak' || full;
    const tune = phrase.index % 2 === 1 ? part.again : part.melody;
    for (let bar = phrase.bar; bar < phrase.bar + phrase.bars; bar++) {
      const at = bar - phrase.bar;
      const mode = modes[at < 4 ? 0 : 1];
      const turn = at === phrase.bars - 1 && !phrase.isLast;
      if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.7 }, { bus: 'fx', gain: 0.34, reverb: 0.1 });
      if (mode === 'break') {
        // The tune alone for four bars, so the kick can come back.
        anthem(s, bar, part, tune, 0.8, 4200);
        s.at(bar, 0, sub, { note: fold(of(part.chords, bar).root, part.base), dur: s.bar * 0.9, grit: 0.6, punch: 0, decay: 1.4 }, { gain: 0.36 });
        s.pattern(bar, '....x.......x...', clap, { decay: 0.12 }, { gain: 0.3, reverb: 0.3 });
        if (at === 3) kickRoll(s, bar, part, 1, 0.7);
        continue;
      }
      // Screeches live on the tonic, so the kicks wait there with them.
      const calls = mode === 'raw' && (phrase.role === 'main' || at % 4 < 2);
      const floor = calls ? { ...part, chords: [chord(part.key, 0, 'triad')] } : part;
      if (turn) kickRoll(s, bar, floor, phrase.index + part.variant);
      else if (mode === 'reverse' || mode === 'rave') reverse(s, bar, part);
      else if (mode === 'raw') kicks(s, bar, floor, at % 4 === 3 ? of(BROKEN, part.variant) : STRAIGHT);
      else kicks(s, bar, part, at % 4 === 3 && phrase.role !== 'main' ? BROKEN[0] : STRAIGHT);
      tops(s, bar, part, peak || (phrase.role === 'add' && at >= 4));

      if (mode === 'anthem') {
        anthem(s, bar, part, tune, 1);
        if (peak || phrase.role === 'add') sparkle(s, bar, part, 1);
        // Answers the tune where it takes a breath.
        if (part.variant > 0 && at % 4 === 3 && !turn) s.at(bar, 12, screech, { note: fold(part.key.root, 52) + 12, dur: s.step * 3.6, low: 700, high: 3000, bend: -5 }, { gain: 0.26, ...WET });
      } else if (mode === 'reverse') {
        stabs(s, bar, part, tune, 1);
        if (phrase.role === 'add') sparkle(s, bar, part, 1);
        s.at(bar, 0, pad, { note: of(part.chords, bar).notes, dur: s.bar, cutoff: 2200, cutoffEnd: 3200 }, { gain: 0.15, reverb: 0.3 });
      } else if (mode === 'rave') {
        hoovers(s, bar, part, tune, 1);
        if (phrase.role !== 'main') s.pattern(bar, '..x...x...x...x.', pluck, { note: of(part.chords, bar).notes.map((n) => n + 12), dur: s.step, cutoff: 1500, env: 5000 }, { gain: 0.3, reverb: 0.15 });
      } else if (calls) screeches(s, bar, part, 1);
      else anthem(s, bar, part, tune, 1);
    }
  }
}

/** The tune on its own before anyone hits anything. */
function quietTune(s: SectionWriter, bar: number, part: Part, at: number, level: number, bright: number): void {
  for (const note of melodyBar(part.melody, at)) {
    const top = degreeNote(part.key, note.degree);
    s.at(bar, note.step, piano, { note: top, dur: note.length * s.step * 1.3, hard: 0.45, octave: 0.35 }, { gain: 0.34 * level * note.level, reverb: 0.42, echo: 0.28 });
    if (bright > 0) s.at(bar, note.step, anthemLead, { note: [top, top - 12], dur: note.length * s.step * 0.9, detune: part.detune, cutoff: 500 + 500 * bright }, { gain: 0.24 * level * note.level, reverb: 0.4, echo: 0.25 });
  }
}

function bed(s: SectionWriter, bar: number, part: Part, at: number, level: number): void {
  const { notes, root } = of(part.chords, at);
  s.at(bar, 0, pad, { note: notes, dur: s.bar, voices: 7, cutoff: 1300, cutoffEnd: 1900 }, { gain: 0.3 * level, reverb: 0.5 });
  s.at(bar, 0, sub, { note: fold(root, 33), dur: s.bar * 0.92, grit: 0.4, punch: 0, decay: 1.6 }, { gain: 0.24 * level });
}

function pulse(s: SectionWriter, bar: number, level: number): void {
  s.pattern(bar, STRAIGHT, kick, { lowpass: 190, click: 0 }, { gain: 0.42 * level, human: 0, duck: 0.6 });
  s.pattern(bar, '..x...x...x...x.', hat, { decay: 0.05 }, { gain: 0.11 * level, pan: 0.2 });
  s.pattern(bar, '....x.......x...', clap, { decay: 0.12, body: 0 }, { gain: 0.13 * level, reverb: 0.4 });
}

/** Riser, snares and thin kicks that climb, then a beat of nothing. */
function build(s: SectionWriter, part: Part, bars: number): void {
  const end = s.section.beats / 4;
  const from = end - bars;
  const low = fold(part.key.root, part.base);
  const air = s.section.beats >= 8 ? 1 : 0.5;
  buildUp(s, { bars, note: part.key.root + 12, gain: 0.3, roll: 0.22, rollWith: snare, rollArgs: { decay: 0.06, bright: 1500 }, air });
  // The roll every raver knows, here without its bottom.
  const last = Math.min(2, bars) * 4 - air;
  for (let step = 0; step < last * 4; step++) {
    const u = step / (last * 4);
    if (u < 0.5 && step % 4 !== 0) continue;
    if (u < 0.75 && step % 2 !== 0) continue;
    const time = s.end - (air + last) * s.beat + step * s.step;
    s.play(hardKick, { note: low + 12 + of([0, 0, 3, 5, 7, 12], Math.floor(u * 6)), dur: s.step * 0.9, kind: part.kick }, time, { bus: 'music', gain: 0.1 + 0.16 * u, duck: 0 });
  }
  s.automate('music', 'highpass', [[from, 60], [end - 0.25, 520]]);
  s.automate('bass', 'gain', [[from, 1], [end - 1, 0.15]]);
}

function writeRest(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  const bars = Math.min(s.bars >= 16 ? 8 : 4, Math.max(2, Math.ceil(s.bars / 2)));
  const from = end - bars;
  s.play(cymbal, { decay: 1 }, s.start, { bus: 'fx', gain: 0.22, reverb: 0.35 });
  s.play(impact, { bright: 0.2 }, s.start, { gain: 0.3, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    // Counted back from the drop, so the tune leads into its own beginning.
    const at = bar - s.bars + 800;
    const building = bar >= from;
    // One or two bars to breathe before the soft kick comes back.
    if (bar >= (s.bars > 8 ? 2 : 1) && bar < s.bars - 1) pulse(s, bar, building ? 0.6 : 1);
    bed(s, bar, part, at, building ? 0.8 : 1);
    if (bar >= 1 || s.bars < 6) quietTune(s, bar, part, at, building ? 0.85 : 1, building ? 1 + Math.floor(((bar - from) / bars) * 5) : 0);
  }
  s.automate('master', 'gain', [[0, 0.62], [from, 0.68], [end - 1, 0.54], [end - 0.3, 0.42]]);
  build(s, part, bars);
}

function writeWarmup(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  const leads = s.next?.kind === 'work';
  const bars = leads ? Math.min(4, Math.max(1, Math.floor(s.bars / 2))) : 0;
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / Math.max(1, s.bars);
    const at = bar - s.bars + 800;
    const building = leads && bar >= end - bars;
    const grown = Math.floor((Math.floor(bar / 4) * 4 * 5) / Math.max(5, s.bars));
    bed(s, bar, part, at, 1);
    if (grown < 2 || building) pulse(s, bar, 1);
    else {
      reverse(s, bar, part);
      if (grown >= 3) tops(s, bar, part, false);
    }
    if (grown >= 1) quietTune(s, bar, part, at, 0.75, building ? 4 : Math.floor(u * 5));
    if (grown >= 3 && !building) sparkle(s, bar, part, 0.8);
  }
  s.automate('bass', 'lowpass', [[0, 250], [end * 0.8, 3000]]);
  s.automate('kick', 'lowpass', [[0, 180], [end * 0.45, 500], [end * 0.8, 6000]]);
  s.automate('master', 'gain', [[0, 0.5], [end * 0.7, 0.66], [end - 0.4, leads ? 0.42 : 0.75]]);
  if (leads) build(s, part, bars);
}

function writeCooldown(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.25, reverb: 0.35 });
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.75) pulse(s, bar, 1 - 0.6 * u);
    bed(s, bar, part, bar, 1);
    if (bar % 16 < 8 || u > 0.6) quietTune(s, bar, part, bar, 1 - 0.3 * u, u < 0.3 ? 3 : 0);
  }
  s.automate('music', 'lowpass', [[0, 6000], [end, 1300]]);
  s.automate('master', 'gain', [[0, 0.75], [end * 0.5, 0.6], [Math.max(end * 0.6, end - 8), 0.5], [end, 0]]);
}

export const hardstyle: Style<HardstyleSong> = {
  id: 'hardstyle',
  name: 'Hardstyle',
  description: 'Distorted kicks, reverse bass and a lead to sing along to',
  bpm: { min: 148, ideal: 151, max: 156 },
  mix: {
    buses: {
      kick: { gain: 1 },
      drums: { gain: 0.9, duck: 0.05 },
      bass: { gain: 0.95, duck: 0.7, duckBeats: 0.3 },
      music: { gain: 1.1, duck: 0.62, duckBeats: 0.6 },
    },
    reverb: { seconds: 2.1, gain: 0.9 },
    glue: 0.4,
    level: -7.8,
    push: 3,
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
