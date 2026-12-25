/**
 * Techno: a rumbling kick, one synth line whose filter never stands still,
 * and small percussion that keeps turning.
 *
 * The seed picks a side. Peak-time tracks carry chords and a long melody;
 * hypnotic ones stay on one root and let short riffs drift across the bar.
 */

import {
  TAU, clamp, decay, drive, eq, fadeEnds, filter, hz, mixInto, noise, normalize, osc, shape, stack, stereo,
  type Rng, type Stereo,
} from '../dsp';
import { acid, bass, clap, cymbal, downlifter, fm, hat, impact, pad, perc, riser, sub, tom, vox } from '../instruments';
import { defineInstrument } from '../render';
import {
  degreeNote, develop, fold, melodyBar, progression, transpose,
  type Chord, type Key, type Melody, type MelodyNote, type Phrase, type SectionWriter, type SongContext, type Style,
} from '../style';

// ---------------------------------------------------------------- tunes and riffs

/**
 * A character per 16th: a degree starts a note, `-` holds it, `.` rests.
 * x y z are the three steps under the root, 7 is its octave, A to E carry on
 * from 9. Written against the chords, so nothing moves the notes later.
 */
const DEGREES = 'xyz0123456789ABCDE';

interface Tune {
  /** One chord a bar. */
  move: readonly number[];
  bars: readonly string[];
}

/** Long melodies for peak-time tracks. */
const TUNES: readonly Tune[] = [
  {
    move: [0, 0, 5, 6],
    bars: [
      '9-----8---7-4---', '4---------6-7-8-', '9-----8---7-5---', '6-----------6-8-',
      'B-----9---8-7---', '7---------6-4---', '7-----9---C-B---', 'A-----8---------',
    ],
  },
  {
    move: [0, 5, 3, 4],
    bars: [
      '7--7--9--7--4-6-', '7--7--9--C--9-7-', 'A--A--9--7--5-7-', '8--8--6--4------',
      '7--7--9--7--B-9-', '9--9--C--9--7-5-', '7--7--A--C--A-9-', 'B-----8---6-----',
    ],
  },
  {
    move: [0, 2, 5, 5],
    bars: [
      '7-7.4-7-..9-8-7-', '6-6.4-6-..9-8-6-', '7-7.5-7-..9-C-9-', '7-7.5-7-9---8---',
      '7-7.4-7-..9-8-7-', 'B-B.9-B-..D-B-9-', 'C-C.9-7-..9-7-5-', '7-----5-7-------',
    ],
  },
  {
    move: [5, 6, 0, 0],
    bars: [
      '7---7--7--8-9---', '8---8--6--4-6---', '7---------4-7-8-', '9-----8-7-------',
      '9---9--7--8-9---', 'A---A--8--6-8---', 'B---------9-7-9-', '7-------4-------',
    ],
  },
  {
    move: [0, 6, 3, 5],
    bars: [
      '4---7-----9-8---', '8-----6-----4-6-', '7---5-----7-A---', '9-----7---------',
      'B---9-----7-9---', 'A-----8-----6-8-', '7---A-----C-A---', '9-----C---------',
    ],
  },
];

/** Short riffs on one root. Lengths that are not 16 drift across the bar. */
const RIFFS: readonly string[] = [
  '7..7..7.9..7..6.7..7..7.B..9..8.',
  '0.....0.3.....2.0.....0.4...2.1.',
  '.7.7..9..7.7..6..7.7..B..9.7..6.',
  '7.4.9.7.4.8.',
  '0..7.0.3..',
  '4..4..7....4..6.4..4..8..7......',
  '7..4.7..9..8',
  '0.0.7..0.0.6..0.0.0.7..0.9.8.7..',
  '7.....6.7.........4...6.7.......',
  '9..7..9..7..A..7..8.',
];

function readLine(text: string): MelodyNote[] {
  const notes: MelodyNote[] = [];
  [...text].forEach((mark, step) => {
    if (mark === '-' && notes.length > 0) notes[notes.length - 1].length++;
    const at = DEGREES.indexOf(mark);
    if (at >= 0) notes.push({ step, length: 1, degree: at - 3, level: step % 4 === 0 ? 1 : 0.85 });
  });
  return notes;
}

/**
 * A riff that comes back: the first half stays, one or two notes near the end
 * move, and every other time a hole is filled or a note jumps an octave.
 */
function developRiff(rng: Rng, text: string, round: number): string {
  if (round === 0) return text;
  const marks = [...(text.length < 24 ? text + text : text)];
  const move = (at: number, by: number): void => {
    marks[at] = DEGREES[clamp(DEGREES.indexOf(marks[at]) + by, 3, DEGREES.length - 1)];
  };
  const late = marks.flatMap((mark, at) => (at >= marks.length / 2 && DEGREES.includes(mark) ? [at] : []));
  move(late[late.length - 1], [2, -2, 1, 4, -1][round % 5]);
  move(rng.pick(late.slice(0, -1)), rng.pick([1, 2, -1, -2]));
  if (round % 2 === 0) {
    const holes = marks.flatMap((mark, at) => (at >= marks.length / 2 && mark === '.' && at % 2 === 0 ? [at] : []));
    if (holes.length > 0) marks[rng.pick(holes)] = marks[0] === '.' ? '7' : marks[0];
  } else {
    const at = rng.pick(late);
    move(at, DEGREES.indexOf(marks[at]) > 9 ? -7 : 7);
  }
  return marks.join('');
}

const readTune = (tune: Tune): Melody => ({ bars: 8, notes: readLine(tune.bars.join('')) });

const of = <T,>(list: readonly T[], index: number): T => list[((index % list.length) + list.length) % list.length];

// ---------------------------------------------------------------- the song

type SceneId = 'anthem' | 'arp' | 'pulse' | 'acid' | 'dub' | 'rave';

interface Part {
  scene: SceneId;
  key: Key;
  chords: Chord[];
  melody: Melody;
  /** The riff, and the one a long round moves on to. */
  riffs: readonly [string, string];
  /** Scale degree of each chord. */
  move: readonly number[];
  isTheme: boolean;
  variant: number;
  /** Order in which the running line visits its chord. */
  order: number[];
  /** The acid line, sixteen steps. */
  line: (number | null)[];
  /** Sound of the riff. */
  voice: number;
  /** `rumble` under the kick, or a `roll` of short notes between kicks. */
  low: 'rumble' | 'roll';
}

interface TechnoSong {
  isMelodic: boolean;
  parts: Part[];
}

const LINES: readonly (readonly (number | null)[])[] = [
  [0, null, 0, 7, null, 0, 0, null, 2, 0, null, 7, 0, null, 6, 0],
  [0, 0, null, 0, 7, null, 0, 1, 0, null, 0, 9, null, 7, 0, null],
  [null, 0, 7, 0, null, 0, 6, 0, null, 0, 7, 0, 9, 8, 7, 0],
  [0, null, null, 7, 0, null, 4, null, 0, null, 7, null, 0, 2, null, 6],
];

const ORDERS: readonly number[][] = [
  [0, 1, 2, 3, 2, 1, 3, 2], [0, 2, 1, 3, 0, 3, 1, 2], [3, 2, 1, 0, 2, 1], [0, 2, 3, 1, 2, 3], [0, 3, 2, 3, 1, 3, 2, 3],
];

function writeSong({ rng, workCount }: SongContext): TechnoSong {
  const isMelodic = rng.chance(0.5);
  const key: Key = { root: rng.int(57, 63), scale: isMelodic ? 'minor' : rng.pick(['phrygian', 'minor', 'dorian']) };
  const tunes = rng.shuffle(TUNES);
  const riffs = rng.shuffle(RIFFS);
  const pool = rng.shuffle<SceneId>(isMelodic ? ['arp', 'acid', 'rave', 'pulse'] : ['acid', 'dub', 'rave', 'arp']);
  const themeOrder = rng.pick(ORDERS);
  const themeVoice = rng.int(0, 2);
  const firstVariant = rng.int(0, 4);
  let other = 0;
  let returns = 0;
  const parts = Array.from({ length: Math.max(1, workCount) }, (_, i): Part => {
    const own = rng.fork(`part ${i}`);
    const isLast = i === workCount - 1;
    const isTheme = i === 0 || isLast || i % 3 === 0;
    const scene: SceneId = isTheme ? (isMelodic ? 'anthem' : 'pulse') : of(pool, other);
    const partKey = transpose(key, isTheme ? (isLast && workCount > 1 ? 2 : 0) : own.pick([0, 0, -2, 3, 5]));
    const tune = isTheme ? tunes[0] : tunes[1 + (other % (tunes.length - 1))];
    const move = isMelodic ? tune.move : scene === 'arp' ? [0, 0, 5, 5] : scene === 'dub' ? [0, 0, 0, 3] : [0];
    const riff = isTheme ? riffs[0] : riffs[1 + (other % (riffs.length - 1))];
    // How often this tune and this riff have been here before. Each return is
    // developed a little further; the last theme comes home.
    const back = isTheme && !isLast ? returns++ : 0;
    const round = isTheme ? back : Math.floor(other / (tunes.length - 1));
    const riffRound = isTheme ? back : Math.floor(other / (riffs.length - 1));
    if (!isTheme) other++;
    const line = [...own.pick(LINES)];
    for (let k = 0; k < Math.min(3, round); k++) line[own.int(1, 7) * 2 - (k % 2)] = own.pick([0, 7, null, 6, 9, 4]);
    return {
      scene,
      key: partKey,
      chords: progression(partKey, move, scene === 'dub' ? 'seventh' : scene === 'rave' ? 'triad' : 'add9', 55, 76),
      melody: develop(own.fork('develop'), readTune(tune), round, tune.move),
      riffs: [developRiff(own.fork('riff'), riff, riffRound), of(riffs, i * 3 + 5)],
      move,
      isTheme,
      variant: isTheme ? round : firstVariant + other,
      order: isTheme ? of(ORDERS, ORDERS.indexOf(themeOrder) + (round >> 1)) : of(ORDERS, firstVariant + (other >> 2)),
      line,
      voice: isTheme ? themeVoice : (themeVoice + 1 + (other % 2)) % 3,
      low: scene === 'acid' || scene === 'pulse' || scene === 'dub' ? 'rumble' : i % 2 === 0 ? 'roll' : 'rumble',
    };
  });
  return { isMelodic, parts };
}

// ---------------------------------------------------------------- sounds

const mono = (seconds: number, sampleRate: number): Stereo => {
  const left = new Float32Array(Math.max(1, Math.round(seconds * sampleRate)));
  return { left, right: left };
};

/** Firm and round: a knock around 150 Hz over a long low body. */
const clubKick = defineInstrument<{ tone?: number; hold?: number }>('techno.kick', ({ tone = 49, hold = 0.075 }, { sampleRate, rng }) => {
  const sound = mono(0.36, sampleRate);
  const x = sound.left;
  for (let i = 0; i < x.length; i++) {
    const t = i / sampleRate;
    const phase = tone * t + 165 * 0.03 * (1 - Math.exp(-t / 0.03)) + 700 * 0.0045 * (1 - Math.exp(-t / 0.0045));
    x[i] = Math.sin(TAU * phase + 0.3) * decay(Math.max(0, t - hold), 0.075);
  }
  drive(sound, 3.4, 0.12);
  eq(sound, sampleRate, { type: 'peak', frequency: 150, gainDb: 2, q: 0.8 }, { type: 'peak', frequency: 330, gainDb: -4, q: 1 });
  const tick = mono(0.04, sampleRate);
  noise(tick, rng);
  filter(tick, sampleRate, 'bandpass', 4300, 0.5);
  shape(tick, sampleRate, (t) => decay(t, 0.004) * 0.9);
  mixInto(sound, tick);
  fadeEnds(sound, sampleRate, 0.0003, 0.05);
  return normalize(sound);
});

/** What a kick leaves in a dark room: three low swells before the next one. */
const rumble = defineInstrument<{ note: number; beat: number; take: number }>('techno.rumble', ({ note, beat, take }, { sampleRate, rng }) => {
  const sound = stereo(beat, sampleRate);
  const f = hz(note);
  osc(sound, sampleRate, f, { wave: 'sine' });
  osc(sound, sampleRate, f * 2.003, { wave: 'triangle', gainLeft: 0.35, gainRight: 0.25 });
  const dust = stereo(beat, sampleRate);
  noise(dust, rng);
  filter(dust, sampleRate, 'bandpass', f * 3, 1.2);
  mixInto(sound, dust, 0.55);
  const levels = [[0.8, 1, 0.85], [1, 0.75, 1], [0.7, 0.9, 1]][take];
  shape(sound, sampleRate, (t) => {
    const u = (t / beat) * 4;
    const n = Math.floor(u);
    if (n < 1) return 0.12 * u;
    return levels[Math.min(2, n - 1)] * Math.min(1, (u - n) * 7 + 0.15) * Math.exp(-(u - n) * 1.1);
  });
  drive(sound, 3.6, 0.2);
  filter(sound, sampleRate, 'lowpass', 420, 0.8);
  filter(sound, sampleRate, 'highpass', 34);
  fadeEnds(sound, sampleRate, 0.002, 0.012);
  return normalize(sound);
});

/** The line: two saws and a little FM into a filter that rings. */
const wire = defineInstrument<{ note: number; dur: number; cutoff: number; q?: number; metal?: number; wide?: number }>(
  'techno.wire',
  ({ note, dur, cutoff, q = 3.2, metal = 0, wide = 0.95 }, { sampleRate, rng }) => {
    const sound = stereo(dur + 0.09, sampleRate);
    stack(sound, sampleRate, hz(note), rng, { voices: 4, detune: 11, width: wide });
    osc(sound, sampleRate, hz(note - 12), { wave: 'square', gainLeft: 0.35, gainRight: 0.35 });
    if (metal > 0) {
      const f = hz(note);
      for (const x of [sound.left, sound.right]) {
        for (let i = 0; i < x.length; i++) {
          const t = i / sampleRate;
          x[i] += metal * Math.sin(TAU * f * 2 * t + 3.2 * decay(t, 0.05) * Math.sin(TAU * f * 3.01 * t));
        }
      }
    }
    filter(sound, sampleRate, 'lowpass', (t) => cutoff * (0.55 + 1.5 * decay(t, 0.07)), q, 4);
    drive(sound, 1.9);
    filter(sound, sampleRate, 'highpass', 160);
    shape(sound, sampleRate, (t) => (t < 0.0015 ? t / 0.0015 : 0.45 + 0.55 * decay(t, 0.09)) * (t < dur ? 1 : (1 - (t - dur) / 0.09) ** 2) * 0.75);
    fadeEnds(sound, sampleRate, 0.0005, 0.005);
    return sound;
  },
);

/** The peak-time lead: wide saws with a slow bloom inside each note. */
const beam = defineInstrument<{ note: readonly number[]; dur: number; cutoff: number }>(
  'techno.beam',
  ({ note, dur, cutoff }, { sampleRate, rng }) => {
    const sound = stereo(dur + 0.12, sampleRate);
    note.forEach((n, i) => stack(sound, sampleRate, hz(n), rng, { voices: i === 0 ? 7 : 5, detune: 17, width: 0.85, gain: i === 0 ? 1 : 0.55 }));
    osc(sound, sampleRate, hz(note[0]), { wave: 'square', gainLeft: 0.25, gainRight: 0.25 });
    filter(sound, sampleRate, 'lowpass', (t) => cutoff * (0.7 + 0.8 * decay(t, 0.12) + 0.35 * clamp(t / 0.4, 0, 1)), 1.6, 4);
    drive(sound, 1.6);
    filter(sound, sampleRate, 'highpass', 200);
    shape(sound, sampleRate, (t) => Math.min(1, t / 0.003) * (0.7 + 0.3 * decay(t, 0.1)) * (t < dur ? 1 : (1 - (t - dur) / 0.12) ** 2) * 0.6);
    fadeEnds(sound, sampleRate, 0.0005, 0.005);
    return sound;
  },
);

/** Warehouse chord: one recorded chord, dropped in pitch, gone in a blink. */
const raveStab = defineInstrument<{ note: readonly number[]; dur: number; cutoff: number }>(
  'techno.rave',
  ({ note, dur, cutoff }, { sampleRate, rng }) => {
    const sound = stereo(dur + 0.12, sampleRate);
    for (const n of note) {
      stack(sound, sampleRate, hz(n), rng, { voices: 4, detune: 19, width: 0.9, gain: 0.6 });
      osc(sound, sampleRate, hz(n - 12), { wave: 'square', width: 0.3, gainLeft: 0.3, gainRight: 0.3 });
    }
    noise(sound, rng, 0.12);
    filter(sound, sampleRate, 'lowpass', (t) => cutoff * (0.5 + 1.8 * decay(t, 0.06)), 1.8, 4);
    drive(sound, 2.4);
    filter(sound, sampleRate, 'highpass', 190);
    shape(sound, sampleRate, (t) => 0.75 * (0.4 + 0.6 * decay(t, 0.08)) * (t < dur ? 1 : (1 - (t - dur) / 0.12) ** 2));
    fadeEnds(sound, sampleRate, 0.0005, 0.005);
    return sound;
  },
);

/** Tuned metal and blips, a different object for every take. */
const bleep = defineInstrument<{ note: number; take: number }>('techno.bleep', ({ note, take }, { sampleRate }) => {
  const sound = stereo(0.22, sampleRate);
  const f = hz(note);
  const ratio = [1.41, 2.76, 0.5, 3.53][take % 4];
  for (const [side, x] of [sound.left, sound.right].entries()) {
    for (let i = 0; i < x.length; i++) {
      const t = i / sampleRate;
      const g = f * (1 + side * 0.004);
      x[i] = Math.sin(TAU * g * t + (4.5 * decay(t, 0.02) + 0.5) * Math.sin(TAU * g * ratio * t)) * decay(t, 0.045);
    }
  }
  filter(sound, sampleRate, 'highpass', 400);
  fadeEnds(sound, sampleRate, 0.0005, 0.05);
  return normalize(sound, 0.8);
});

/** A held tone of air and metal, for the space behind everything. */
const drone = defineInstrument<{ note: number; dur: number; bright: number }>('techno.drone', ({ note, dur, bright }, { sampleRate, rng }) => {
  const sound = stereo(dur, sampleRate);
  stack(sound, sampleRate, hz(note), rng, { voices: 5, detune: 26, width: 1, gain: 0.6 });
  stack(sound, sampleRate, hz(note + 7), rng, { voices: 3, detune: 22, width: 1, gain: 0.3 });
  noise(sound, rng, 0.25);
  filter(sound, sampleRate, 'bandpass', (t) => bright * 2 ** (0.8 * Math.sin((TAU * t) / dur)), 2.2);
  shape(sound, sampleRate, (t) => Math.sin(Math.PI * clamp(t / dur, 0, 1)) ** 0.5);
  fadeEnds(sound, sampleRate, 0.01, 0.02);
  return sound;
});

// ---------------------------------------------------------------- drums and low end

interface Layers {
  kick: boolean;
  clap: boolean;
  hats: boolean;
  open: boolean;
  extra: boolean;
  ride: boolean;
}

const CLOSED = ['.o-..o-..o-..o-o', 'x-o-x-o-x-o-x-oo', '..oo..oo..oo..ox'];
const TICKS = ['...x..x....x..x...x..x..x..x....', 'x..x..x..x..x..x..x..x..x.x.....', '.......x..x............x..x..xx.'];
const TOMS = ['..x..x....x..x..', '...x..x...x.....', '.x....x..x....x.'];

function drums(s: SectionWriter, bar: number, part: Part, on: Layers): void {
  // The small patterns move on every eight bars; the kick and clap stay.
  const { variant } = part;
  const turn = variant + Math.floor(bar / 8);
  if (on.kick) s.pattern(bar, 'x...x...x...x...', clubKick, { tone: part.low === 'rumble' ? 47 : 50 }, { bus: 'kick', gain: 0.95, human: 0, duck: 1 });
  if (on.clap) {
    s.pattern(bar, '....x.......x...', clap, { decay: 0.09 + (variant % 3) * 0.03, body: 0.15, tone: 1300 + 300 * (variant % 3) }, { gain: 0.36, human: 0.04, reverb: 0.24 });
    if (bar % 4 === 3) s.at(bar, 15, clap, { decay: 0.04, body: 0 }, { gain: 0.16, reverb: 0.3 });
  }
  if (on.hats) {
    s.pattern(bar, of(CLOSED, turn), hat, { decay: 0.018 + (turn % 3) * 0.006, take: bar % 3, metal: 0.65 }, { gain: 0.32, pan: 0.2, human: 0.3 });
    s.pattern(bar, '6242624262426242', perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.14, pan: -0.35, human: 0.2 });
  }
  if (on.open) s.pattern(bar, '..x...x...x...x.', hat, { decay: 0.085, metal: 0.5, bright: 6600 }, { gain: 0.46, human: 0.05 });
  if (on.extra) {
    s.pattern(bar, of(TICKS, turn + part.voice), bleep, { note: 79 + of([0, 5, 7], variant), take: (bar % 2) + (turn % 3) }, { bus: 'drums', gain: 0.13, pan: 0.5, reverb: 0.16, echo: 0.3 });
    s.pattern(bar, of(TOMS, turn), tom, { tone: bar % 4 === 3 ? 82 : 98, decay: 0.09, slap: 0.6 }, { gain: 0.24, pan: -0.25, reverb: 0.14 });
    s.pattern(bar, '....x..x....x...', perc, { kind: 'rim' }, { gain: 0.1, pan: 0.35, reverb: 0.2 });
  }
  if (on.ride) s.pattern(bar, 'x.x.x.x.x.x.x.x.', cymbal, { decay: 0.24, ping: 0.3, bright: 5200 }, { gain: 0.22, pan: 0.25, human: 0.12 });
}

function lowEnd(s: SectionWriter, bar: number, part: Part, level: number, open: number): void {
  const root = fold(of(part.chords, bar).root, 31);
  const next = fold(of(part.chords, bar + 1).root, 31);
  if (part.scene === 'acid') {
    let from: number | undefined;
    const cutoff = 240 + Math.round(open * 7) * 110;
    part.line.forEach((degree, step) => {
      if (degree === null) { from = undefined; return; }
      const under = of(part.move, bar);
      const note = fold(root, 36) + degreeNote(part.key, under + degree) - degreeNote(part.key, under);
      const isAccent = step % 5 === 3 || (bar % 2 === 1 && step === 14);
      s.at(bar, step, acid, {
        note, dur: s.step * (isAccent ? 1 : 0.75), cutoff, env: 1500 + Math.round(open * 4) * 500, q: 8, drive: 2.4, accent: isAccent,
        from: step % 7 === 3 ? from : undefined,
      }, { bus: 'music', gain: 0.62 * level, echo: 0.08, reverb: 0.06 });
      from = note;
    });
  }
  if (part.low === 'rumble') {
    // Kept in the octave where a room rumbles, whatever the chord.
    for (let beat = 0; beat < 4; beat++) s.at(bar, beat * 4, rumble, { note: fold(root, 28), beat: s.beat, take: (beat + bar) % 3 }, { bus: 'bass', gain: 0.72 * level });
    return;
  }
  const cutoff = 210 + Math.round(open * 5) * 60;
  for (let step = 0; step < 16; step++) {
    if (step % 4 === 0) continue;
    const turns = bar % 4 === 3 && step >= 14;
    const up = part.variant % 3 === 1 && step % 8 === 7 ? 12 : part.variant % 3 === 2 && step % 8 === 3 ? 12 : 0;
    s.at(bar, step, bass, {
      note: turns ? next : root + up, dur: s.step * 0.82, cutoff, env: 1300, decay: 0.05, drive: 2, q: 1.8, sub: up ? 0.35 : 0.85,
    }, { gain: (step % 4 === 2 ? 0.66 : 0.54) * (up ? 0.8 : 1) * level });
  }
}

// ---------------------------------------------------------------- the line, the chords, the tune

/** Cutoff in Hz for how open the filter is, in steps so sounds are reused. */
const opened = (open: number, low = 420, high = 5200): number => Math.round(low * (high / low) ** (Math.round(clamp(open, 0, 1) * 10) / 10));

const WET = { reverb: 0.2, echo: 0.3 };

/** Sixteenths through the chord. */
function running(s: SectionWriter, bar: number, part: Part, level: number, open: number): void {
  const { notes } = of(part.chords, bar);
  const { order } = part;
  for (let step = 0; step < 16; step++) {
    const index = bar * 16 + step;
    const pitch = notes[of(order, index) % notes.length] + (index % 12 === 7 || index % 16 === 14 ? 12 : 0);
    const accent = of([1, 0.55, 0.7, 0.85, 0.6, 0.95], index);
    s.at(bar, step, wire, { note: pitch, dur: s.step * 0.6, cutoff: opened(open), q: 2.6 }, { gain: 0.34 * level * accent, pan: step % 2 ? 0.45 : -0.45, ...WET });
  }
}

/** Long rounds move on to their second riff halfway. */
const later = (s: SectionWriter, bar: number): 0 | 1 => (s.bars > 40 && bar >= Math.floor(s.bars / 16) * 8 ? 1 : 0);

/** What another voice says back in the fourth bar. */
const ANSWERS: readonly string[] = [
  '........9--7--6-', '....B-..9...8-7-', '......7-6-..4---', '..........E-B-9-', '....9-9-..8-..7-', '......4-7---6---',
];

function answer(s: SectionWriter, bar: number, part: Part, level: number): void {
  if (bar % 4 !== 3) return;
  const base: Key = { ...part.key, root: fold(part.key.root, 53) };
  for (const note of readLine(of(ANSWERS, part.variant * 2 + (bar % 8 === 7 ? 1 : 0)))) {
    s.at(bar, note.step, vox, {
      note: degreeNote(base, note.degree), dur: note.length * s.step * 0.9, vowel: note.step % 8 < 4 ? 'o' : 'a', to: 'u', size: 0.9, scoop: 0.6,
    }, { gain: 0.42 * level, reverb: 0.4, echo: 0.5 });
  }
}

/** The riff, one voice a round. It wraps by its own length, not the bar's. */
function riff(s: SectionWriter, bar: number, part: Part, level: number, open: number, up = 0): void {
  const text = part.riffs[later(s, bar)];
  const { voice } = part;
  // A low riff goes up an octave; the tonic stays put while the bass moves.
  const base: Key = { ...part.key, root: fold(part.key.root, 50) + (/[7-9A-E]/.test(text) ? 0 : 12) };
  for (let step = 0; step < 16; step++) {
    const index = bar * 16 + step;
    const at = DEGREES.indexOf(text[index % text.length]);
    if (at < 0) continue;
    // Every fourth bar ends a step higher: a question mark on the loop.
    const twist = bar % 4 === 3 && step >= 12 ? 1 : 0;
    const note = degreeNote(base, at - 3 + twist) + up;
    const gain = level * (step % 4 === 0 ? 1 : 0.86);
    if (voice === 0) s.at(bar, step, wire, { note, dur: s.step * 1.1, cutoff: opened(open), q: 4, metal: 0.5 }, { gain: 0.5 * gain, ...WET });
    else if (voice === 1) s.at(bar, step, fm, { note: [note, note + 12], dur: s.step * 1.6, ratio: 1.5, index: 1 + Math.round(open * 6) * 0.8, indexDecay: 0.06, decay: 0.12 }, { gain: 0.62 * gain, ...WET });
    else s.at(bar, step, raveStab, { note: [note, note + 7], dur: s.step * 0.9, cutoff: opened(open, 500, 4200) }, { gain: 0.42 * gain, ...WET });
  }
}

function tune(s: SectionWriter, bar: number, part: Part, level: number, open: number): void {
  const { notes } = of(part.chords, bar);
  for (const note of melodyBar(part.melody, bar)) {
    const top = degreeNote(part.key, note.degree);
    const under = notes.map((tone) => fold(tone, top - 14)).filter((tone) => tone <= top - 3).slice(-1);
    s.at(bar, note.step, beam, { note: [top, top - 12, ...under], dur: note.length * s.step * 0.9, cutoff: opened(open, 900, 6500) }, { gain: 0.5 * level * note.level, reverb: 0.3, echo: 0.28 });
  }
}

function chords(s: SectionWriter, bar: number, part: Part, level: number, open: number): void {
  const { notes } = of(part.chords, bar);
  if (part.scene === 'dub') {
    s.pattern(bar, of(['..x.............', '......x.........', '...x......x.....'], part.variant + (bar % 4 === 3 ? 1 : 0)), raveStab, { note: notes, dur: s.step * 1.4, cutoff: opened(open, 500, 2800) }, { gain: 0.5 * level, reverb: 0.4, echo: 0.6 });
  } else if (part.scene === 'rave') {
    const rhythm = of(['x..x..x...x..x..', 'x.x..x....x.x...', '..x..x.x..x..x..', 'x...x..x..x.x...', '..x..x..x.x...x.'], part.variant);
    [...rhythm].forEach((mark, step) => {
      if (mark !== 'x') return;
      // The whole chord moves as one, the way a sampler plays it.
      const shift = bar % 4 === 3 && step >= 8 ? 3 : bar % 2 === 1 && step >= 10 ? -2 : 0;
      s.at(bar, step, raveStab, { note: notes.slice(0, 3).map((n) => n + shift), dur: s.step * 1.3, cutoff: opened(open, 900, 5200) }, { gain: 0.5 * level, reverb: 0.22, echo: 0.18 });
    });
  }
  if (part.scene === 'anthem' || part.scene === 'arp') s.at(bar, 0, pad, { note: notes, dur: s.bar, cutoff: 1000, cutoffEnd: 1600 }, { gain: 0.14 * level, reverb: 0.35 });
  else if (bar % 4 === 0) s.at(bar, 0, drone, { note: fold(part.key.root, 48), dur: Math.min(4, s.bars - bar) * s.bar, bright: 700 }, { gain: 0.2 * level, reverb: 0.3 });
}

// ---------------------------------------------------------------- sections

/** Filter position through a section: a long climb with waves on it. */
function openness(u: number, bar: number): number {
  return clamp(0.48 + 0.34 * u + 0.24 * Math.sin((TAU * bar) / 16 + 0.3) + 0.08 * Math.sin((TAU * bar) / 4), 0, 1);
}

function hit(s: SectionWriter, gain: number): void {
  s.play(impact, { tone: 42, bright: 0.45 }, s.start, { gain: 0.42 * gain, reverb: 0.2 });
  s.play(cymbal, { decay: 0.75, bright: 3800 }, s.start, { bus: 'fx', gain: 0.32 * gain, reverb: 0.2 });
  s.play(downlifter, { dur: 2 * s.bar, high: 6000 }, s.start, { gain: 0.1 * gain });
}

/** The last bar of a phrase: small, so the groove never stops to announce it. */
function turnaround(s: SectionWriter, bar: number, kind: number): void {
  if (kind === 0) s.pattern(bar, '........o.o.oxxX', tom, { tone: 110, decay: 0.08, slap: 0.7 }, { gain: 0.34, reverb: 0.2 });
  else if (kind === 1) s.at(bar, 12, clap, { decay: 0.2 }, { gain: 0.34, reverb: 0.7, echo: 0.5 });
  else if (kind === 2) s.pattern(bar, '........xxxxxxxx', hat, { decay: 0.03, metal: 0.8, bright: 5200 }, { gain: 0.3, pan: -0.2 });
  else s.endAt(riser, { dur: s.bar, low: 700, high: 6000 }, s.time(bar + 1), { gain: 0.16 });
}

function writeWork(s: SectionWriter, part: Part, song: TechnoSong): void {
  const full = s.section.isLastWork && s.workCount > 1;
  hit(s, full ? 1.15 : 1);
  s.echo({ beats: part.variant % 3 === 1 ? 0.5 : 0.75, feedback: 0.45 });
  const total = s.bars;
  const phrases = s.phrases();
  const writeBar = (phrase: Phrase, bar: number): void => {
    const at = bar - phrase.bar;
    const { role } = phrase;
    const open = clamp(openness(bar / total, bar) + (full ? 0.08 : 0), 0, 1);
    const peak = role === 'peak' || full;
    // Two bars without the kick: the line is left alone, then the floor returns.
    const hole = role === 'strip' && at < (phrase.index % 4 === 0 ? 4 : 2);
    const turn = at === phrase.bars - 1 && !phrase.isLast;
    drums(s, bar, part, {
      kick: !hole,
      clap: !hole && (role !== 'main' || part.scene !== 'pulse' || at >= 4),
      hats: true,
      open: !hole,
      extra: role !== 'main' || at >= 4,
      ride: peak || (role === 'add' && at >= 4 && phrase.index % 4 === 1),
    });
    if (!hole) lowEnd(s, bar, later(s, bar) ? { ...part, low: part.low === 'roll' ? 'rumble' : 'roll' } : part, 1, open);
    if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.6 }, { bus: 'fx', gain: 0.24, reverb: 0.2 });

    // Long rounds thin out and refill in a cycle, so there is always a next thing.
    const isDeep = phrases.length > 5 && phrase.index % 4 === 3;
    if (phrases.length > 5 && phrase.index % 4 === 2 && part.scene !== 'arp') running(s, bar, part, 0.55, open);
    if (isDeep) {
      s.at(bar, 0, drone, { note: fold(part.key.root, 60), dur: s.bar, bright: opened(open, 900, 3600) }, { gain: 0.26, reverb: 0.4 });
      answer(s, bar, part, 1);
    }
    chords(s, bar, part, 1, open);
    if (part.scene === 'anthem') {
      if (isDeep) {
        riff(s, bar, part, 0.8, open);
        return;
      }
      tune(s, bar, part, 1, open);
      running(s, bar, part, role === 'main' ? 0.45 : 0.62, open - 0.1);
    } else if (part.scene === 'arp') {
      running(s, bar, part, 1.05, open);
      if (song.isMelodic && role !== 'main') tune(s, bar, part, 0.6, open - 0.2);
      else if (role !== 'main') riff(s, bar, part, 0.6, open);
    } else if (part.scene === 'pulse') {
      riff(s, bar, part, 1, open);
      if (role !== 'main' || full) running(s, bar, part, full ? 0.55 : 0.42, open - 0.2);
      // A chord thrown into the echo every other bar gives the riff a room.
      if (bar % 2 === 1) s.at(bar, of([2, 6, 11], part.variant), raveStab, { note: of(part.chords, bar).notes, dur: s.step * 1.2, cutoff: opened(open, 500, 2600) }, { gain: 0.3, reverb: 0.45, echo: 0.6 });
      if (peak) riff(s, bar, part, 0.35, open, 12);
      answer(s, bar, part, 1);
    } else if (part.scene === 'acid') {
      if (role !== 'main') answer(s, bar, part, 0.9);
      if (role === 'add' || peak) riff(s, bar, part, 0.45, open - 0.2);
    } else if (part.scene === 'dub') {
      riff(s, bar, part, role === 'main' ? 0.65 : 0.9, open - 0.1);
      if (role !== 'main') answer(s, bar, part, 0.9);
    }
    else if (role !== 'main') running(s, bar, part, 0.5, open - 0.1);
    if (turn) turnaround(s, bar, (phrase.index + part.variant) % 4);
  };
  // On top of each note's own filter the whole synth bus breathes: it closes
  // slowly while drums come in, then opens over eight bars.
  const sweep: [number, number][] = [];
  for (const { bar, bars, role, isLast } of phrases) {
    const [from, to] = full || isLast ? [9000, 15000] : role === 'main' ? [9000, 3200] : role === 'add' ? [2600, 12000] : [1500, 8000];
    sweep.push([bar === 0 ? 0 : bar + 0.01, from], [bar + bars, to]);
  }
  s.automate('music', 'lowpass', sweep);
  for (const phrase of phrases) for (let bar = phrase.bar; bar < phrase.bar + phrase.bars; bar++) writeBar(phrase, bar);
}

/** The groove from the next room. */
function distant(s: SectionWriter, bar: number, part: Part, level: number): void {
  s.pattern(bar, 'x...x...x...x...', clubKick, { hold: 0.04 }, { bus: 'kick', gain: 0.55 * level, human: 0, duck: 0.7 });
  s.pattern(bar, of(CLOSED, part.variant), hat, { decay: 0.018, take: bar % 3 }, { gain: 0.12 * level, pan: 0.2, human: 0.3 });
  s.pattern(bar, of(TICKS, part.variant + part.voice), bleep, { note: 79, take: part.variant }, { bus: 'drums', gain: 0.08 * level, pan: -0.4, reverb: 0.3, echo: 0.4 });
}

/** The round ahead, seen through a closed filter. */
function preview(s: SectionWriter, bar: number, part: Part, at: number, open: number, level: number): void {
  const shifted = { ...part, chords: part.chords.map((_, i) => of(part.chords, i + at - bar)) };
  const { notes, root } = of(part.chords, at);
  s.at(bar, 0, pad, { note: notes, dur: s.bar, cutoff: 800, cutoffEnd: 1300 }, { gain: 0.22 * level, reverb: 0.5 });
  s.at(bar, 0, sub, { note: fold(root, 33), dur: s.bar * 0.9, grit: 0.35, punch: 0, decay: 1.5 }, { gain: 0.26 * level });
  if (part.scene === 'anthem') {
    for (const note of melodyBar(part.melody, at)) {
      const top = degreeNote(part.key, note.degree);
      s.at(bar, note.step, beam, { note: [top, top - 12], dur: note.length * s.step * 0.9, cutoff: opened(open, 700, 4200) }, { gain: 0.36 * level * note.level, reverb: 0.45, echo: 0.35 });
    }
  } else if (part.scene === 'pulse' || part.scene === 'dub' || part.scene === 'acid') riff(s, bar, part, 0.75 * level, open);
  else running(s, bar, shifted, 0.9 * level, open);
}

/** Pressure: the floor thins out, the line opens, noise climbs, then air. */
function tension(s: SectionWriter, part: Part, bars: number): void {
  const end = s.section.beats / 4;
  const from = end - bars;
  const air = s.section.beats >= 8 ? 1 : 0.5;
  const stop = s.end - air * s.beat;
  s.endAt(riser, { dur: bars * s.bar - air * s.beat, low: 300, high: 8000, curve: 2 }, stop, { gain: 0.32, reverb: 0.2 });
  s.endAt(drone, { note: fold(part.key.root, 60), dur: bars * s.bar - air * s.beat, bright: 1800 }, stop, { gain: 0.3, reverb: 0.3 });
  const steps = Math.round((Math.min(bars, 4) * 4 - air) * 4);
  for (let step = 0; step < steps; step++) {
    const u = step / steps;
    // A rolling three against four that tightens into straight sixteenths.
    if (u < 0.6 ? step % 3 !== 0 : u < 0.8 ? step % 2 !== 0 : false) continue;
    s.play(tom, { tone: 147, decay: 0.05, slap: 0.8 }, stop - (steps - step) * s.step, { gain: 0.06 + 0.2 * u * u, pan: step % 2 ? 0.3 : -0.3, reverb: 0.25 });
  }
  s.automate('music', 'highpass', [[from, 60], [end - 0.25, 600]]);
  s.automate('bass', 'gain', [[from, 1], [end - 1, 0.1]]);
  s.automate('kick', 'highpass', [[0, 30], [Math.max(0.01, from), 40], [end - 0.5, 260]]);
  s.air(air);
}

function writeRest(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  const bars = Math.min(s.bars >= 16 ? 8 : 4, Math.max(2, Math.ceil(s.bars / 2)));
  const from = end - bars;
  s.play(cymbal, { decay: 1 }, s.start, { bus: 'fx', gain: 0.18, reverb: 0.4 });
  for (let bar = 0; bar < s.bars; bar++) {
    // Counted back from the drop, so the line runs into its own beginning.
    const at = bar - s.bars + 800;
    const building = bar >= from;
    const u = building ? (bar - from + 1) / bars : 0;
    if (bar < s.bars - 1) distant(s, bar, part, building ? 0.85 : 1);
    preview(s, bar, part, at, building ? 0.25 + 0.5 * u : 0.2, building ? 0.95 : 1);
  }
  s.automate('kick', 'lowpass', [[0, 170], [end, 170]]);
  s.automate('master', 'gain', [[0, 0.72], [from, 0.72], [end - 1, 0.62], [end - 0.3, 0.5]]);
  tension(s, part, bars);
}

function writeWarmup(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  const leads = s.next?.kind === 'work';
  const bars = leads ? Math.min(4, Math.max(1, Math.floor(s.bars / 2))) : 0;
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / Math.max(1, s.bars);
    const grown = Math.floor((Math.floor(bar / 4) * 4 * 7) / Math.max(7, s.bars));
    const building = leads && bar >= end - bars;
    if (building || grown < 1) distant(s, bar, part, 1.2);
    else {
      drums(s, bar, part, { kick: true, clap: grown >= 4, hats: true, open: grown >= 3, extra: grown >= 2, ride: false });
      if (grown >= 1) lowEnd(s, bar, { ...part, scene: part.scene === 'acid' ? 'pulse' : part.scene }, 0.8, u);
    }
    preview(s, bar, part, bar - s.bars + 800, building ? 0.5 : 0.1 + 0.35 * u, grown < 2 ? 0.6 : 0.8);
  }
  s.automate('kick', 'lowpass', [[0, 150], [end * 0.35, 400], [end * 0.6, 9000]]);
  s.automate('master', 'gain', [[0, 0.5], [end * 0.7, 0.7], [end - 0.4, leads ? 0.58 : 0.8]]);
  if (leads) tension(s, part, bars);
}

function writeCooldown(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.22, reverb: 0.4 });
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.3) {
      drums(s, bar, part, { kick: true, clap: false, hats: true, open: false, extra: u < 0.15, ride: false });
      lowEnd(s, bar, { ...part, scene: 'pulse' }, 0.7, 0.2);
    } else if (u < 0.8) distant(s, bar, part, 1 - 0.5 * u);
    preview(s, bar, part, bar, 0.4 * (1 - u), 1 - 0.3 * u);
  }
  s.automate('master', 'gain', [[0, 0.72], [end * 0.5, 0.6], [Math.max(end * 0.6, end - 8), 0.5], [end, 0]]);
}

export const techno: Style<TechnoSong> = {
  id: 'techno',
  name: 'Techno',
  description: 'Rumbling kicks and a synth line that slowly opens',
  bpm: { min: 130, ideal: 135, max: 140 },
  mix: {
    buses: {
      kick: { gain: 1 },
      drums: { gain: 0.9, drive: 0.12 },
      bass: { gain: 0.9, duck: 0.9, duckBeats: 0.34 },
      music: { gain: 1.05, duck: 0.6, duckBeats: 0.6 },
    },
    reverb: { seconds: 2.6, damp: 4200 },
    echo: { feedback: 0.45 },
    glue: 0.45,
    level: -8.6,
    push: 2,
    eq: [{ type: 'highshelf', frequency: 3500, gainDb: 3 }],
  },
  song: writeSong,
  compose(s, song) {
    const { section, nextWork } = s;
    const number = section.kind === 'work' ? section.workNumber : nextWork ? nextWork.workNumber : s.workCount;
    const part = song.parts[Math.max(0, number - 1)];
    s.swing = 0.04;
    if (section.kind === 'work') writeWork(s, part, song);
    else if (section.kind === 'warmup') writeWarmup(s, part);
    else if (section.kind === 'cooldown') writeCooldown(s, song.parts[0]);
    else writeRest(s, part);
  },
};
