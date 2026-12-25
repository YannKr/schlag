/**
 * Synthwave: a gated snare, a driving octave bass, wide chorus pads, brass,
 * arpeggios and a gliding solo line.
 *
 * Tunes come from hand-made cells like the ones in trance, but they breathe
 * slower: long notes, pick-ups into the bar, and room for the brass to answer.
 */

import { TAU, adsr, clamp, decay, drive, eq, fadeEnds, filter, hz, lerp, noise, normalize, osc, shape, stereo, type Rng } from '../dsp';
import { bass, clap, cymbal, fm, hat, kick, lead, perc, pluck, sub, tom } from '../instruments';
import { defineInstrument } from '../render';
import {
  buildUp, dropHit, fold, melodyBar, transpose, type Key, type Melody, type PlayOptions, type SectionWriter, type SongContext, type Style,
} from '../style';
import { harmonise, mod, of, pitchOver, register, roomAround, writeTune, type Bar, type Cell, type TuneCells } from './trance';

const CALLS: readonly Cell[] = [
  [[0, 6, 0], [6, 2, 1], [8, 6, 2], [14, 2, 1]],
  [[0, 3, 0], [3, 3, 1], [6, 6, 2], [12, 4, 0]],
  [[0, 4, 4], [4, 4, 2], [8, 6, 1], [14, 2, 0]],
  [[0, 2, 0], [2, 2, 0], [4, 4, 2], [8, 2, 1], [10, 6, 0]],
  [[0, 8, 0], [8, 4, 2], [12, 2, 4], [14, 2, 3]],
  [[0, 3, 2], [3, 3, 2], [6, 2, 1], [8, 4, 0], [12, 4, 2]],
  [[0, 6, 2], [6, 4, 4], [10, 2, 3], [12, 4, 2]],
  [[0, 3, 0], [4, 2, -1], [6, 4, 0], [10, 2, 1], [12, 3, 2], [15, 1, 1]],
];
const REPLIES: readonly Cell[] = [
  [[0, 12, 0]],
  [[0, 6, 1], [6, 8, 0]],
  [[0, 4, 0], [4, 6, -1], [12, 2, 0], [14, 2, 1]],
  [[0, 3, 2], [3, 3, 1], [6, 6, 0]],
  [[2, 2, 2], [4, 2, 1], [6, 8, 0]],
];
const TURNS: readonly Cell[] = [
  [[0, 8, 0], [8, 4, 1], [12, 4, 2]],
  [[0, 10, 0], [10, 2, 2], [12, 2, 1], [14, 2, 0]],
  [[0, 6, 2], [6, 6, 1], [12, 2, 0], [14, 2, 1]],
];
const CLOSES: readonly Cell[] = [
  [[0, 6, 1], [6, 10, 0]],
  [[0, 4, 2], [4, 4, 1], [8, 8, 0]],
  [[0, 14, 0]],
];

/** Anchor targets over eight bars; 7 is the tonic an octave up. */
const CONTOURS: readonly (readonly number[])[] = [
  [4, 5, 6, 6, 4, 5, 8, 6], [7, 6, 5, 4, 7, 6, 9, 8], [2, 4, 5, 6, 4, 6, 7, 8], [7, 5, 4, 6, 7, 8, 9, 6], [4, 4, 2, 3, 4, 7, 9, 8],
];

const MOVES: readonly (readonly number[])[] = [
  [0, 5, 2, 6, 0, 5, 3, 4], [0, 6, 5, 6, 0, 6, 5, 4], [5, 6, 0, 0, 5, 6, 2, 6], [0, 2, 6, 3, 0, 2, 5, 6],
  [5, 2, 6, 0, 5, 2, 3, 4], [0, 0, 5, 6, 0, 0, 3, 4], [3, 6, 2, 5, 3, 6, 0, 0],
  [0, 0, 5, 5, 3, 3, 6, 4], [5, 5, 6, 6, 0, 0, 2, 4],
];

const writeCells = (rng: Rng): TuneCells => ({
  call: rng.pick(CALLS), reply: rng.pick(REPLIES), turn: rng.pick(TURNS), close: rng.pick(CLOSES),
});

// ---------------------------------------------------------------- sounds

/** The big snare of the decade: a room that is slammed shut. */
const gatedSnare = defineInstrument<{ tone?: number; hold?: number; bright?: number }>(
  'synthwave.snare',
  ({ tone = 178, hold = 0.17, bright = 5200 }, { sampleRate, rng }) => {
    const sound = stereo(hold + 0.09, sampleRate);
    noise(sound, rng);
    filter(sound, sampleRate, 'highpass', 420);
    eq(sound, sampleRate, { type: 'peak', frequency: 1900, gainDb: 5, q: 0.7 }, { type: 'lowpass', frequency: bright * 1.9 });
    shape(sound, sampleRate, (t) => (t < hold ? 0.34 - 0.1 * (t / hold) : 0.24 * decay(t - hold, 0.013)) + 0.75 * decay(t, 0.018));
    const body = stereo(hold, sampleRate);
    osc(body, sampleRate, tone, { wave: 'sine', bend: (t) => 1 + 0.9 * decay(t, 0.012) });
    osc(body, sampleRate, tone * 1.62, { wave: 'sine', gainLeft: 0.4, gainRight: 0.4 });
    shape(body, sampleRate, (t) => 0.9 * decay(t, 0.07));
    for (let i = 0; i < body.left.length; i++) {
      sound.left[i] += body.left[i];
      sound.right[i] += body.right[i];
    }
    drive(sound, 1.5);
    fadeEnds(sound, sampleRate, 0.0003, 0.012);
    return normalize(sound);
  },
);

/** A tom in the same slammed room. */
const gatedTom = defineInstrument<{ tone: number }>('synthwave.tom', ({ tone }, { sampleRate, rng }) => {
  const hold = 0.24;
  const sound = stereo(hold + 0.08, sampleRate);
  noise(sound, rng);
  filter(sound, sampleRate, 'bandpass', tone * 7, 0.5);
  shape(sound, sampleRate, (t) => (t < hold ? 0.22 : 0.22 * decay(t - hold, 0.015)) + 0.5 * decay(t, 0.01));
  const drum = stereo(hold + 0.08, sampleRate);
  osc(drum, sampleRate, tone, { wave: 'sine', bend: (t) => 1 + 0.9 * decay(t, 0.035) });
  shape(drum, sampleRate, (t) => decay(t, 0.13));
  for (let i = 0; i < drum.left.length; i++) {
    sound.left[i] += drum.left[i];
    sound.right[i] += drum.right[i];
  }
  drive(sound, 1.6);
  fadeEnds(sound, sampleRate, 0.0004, 0.02);
  return normalize(sound);
});

interface PolyArgs {
  note: number[];
  dur: number;
  /** Hz the filter rests at, how far it swells, and how fast it gets there. */
  cutoff?: number;
  env?: number;
  rise?: number;
  attack?: number;
  sustain?: number;
  release?: number;
}

/** Old polysynth: saw and pulse a little out of tune, through a chorus. */
const poly = defineInstrument<PolyArgs>('synthwave.poly', (args, { sampleRate, rng }) => {
  const { note, dur, cutoff = 900, env = 0, rise = 0.04, attack = 0.03, sustain = 0.85, release = 0.22 } = args;
  const sound = stereo(dur + release, sampleRate);
  for (const n of note) {
    const drift = rng.range(-3, 3);
    for (const [side, cents] of [[-1, -7], [1, 7], [-0.4, 3], [0.4, -3]]) {
      const phase = rng();
      // Each side's pitch leans the other way: that slow beat is the chorus.
      const bend = (t: number): number => 2 ** ((cents + drift + 4.5 * side * Math.sin(TAU * (0.7 * t + phase))) / 1200);
      osc(sound, sampleRate, hz(n), {
        wave: Math.abs(side) === 1 ? 'saw' : 'square', width: 0.36, phase, bend, gainLeft: 0.3 * (1 - side), gainRight: 0.3 * (1 + side),
      });
    }
  }
  filter(sound, sampleRate, 'lowpass', (t) => cutoff + env * Math.min(1, t / rise) * decay(t - rise > 0 ? t - rise : 0, 0.22), 1, 4);
  const level = 0.85 / Math.sqrt(note.length);
  shape(sound, sampleRate, (t) => level * adsr(t, dur, attack, 0.5, sustain, release));
  drive(sound, 1.2);
  fadeEnds(sound, sampleRate, 0.0006, 0.006);
  return sound;
});

/** A crash played backwards. */
const swell = defineInstrument<{ dur: number }>('synthwave.swell', ({ dur }, { sampleRate, rng }) => {
  const sound = stereo(dur, sampleRate);
  noise(sound, rng, 0.8);
  filter(sound, sampleRate, 'highpass', 2600, 0.7);
  shape(sound, sampleRate, (t) => (t / dur) ** 3);
  fadeEnds(sound, sampleRate, 0.01, 0.004);
  return sound;
});

// ---------------------------------------------------------------- the song

type SceneId = 'anthem' | 'chase' | 'cruise' | 'neon';

interface Passage {
  bars: Bar[];
  tune: Melody;
  shift: number;
}

interface Part {
  scene: SceneId;
  key: Key;
  main: Passage;
  /** A second tune over other chords, for the middle of long sections. */
  other: Passage;
  variant: number;
  arp: readonly number[];
  brass: string;
  tone: Tone;
  isTheme: boolean;
}

/** The patches of one track, so two seeds differ in sound as well as notes. */
interface Tone {
  snare: number;
  snareHold: number;
  lead: 'saw' | 'square';
  arp: 'saw' | 'square';
  bass: 'saw' | 'square';
}

interface SynthwaveSong { parts: Part[] }

const ARPS: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 3, 2, 1], [0, 2, 4, 2, 1, 3, 5, 3], [4, 3, 2, 1, 0, 1, 2, 3], [0, 0, 2, 0, 3, 0, 4, 2], [0, 3, 1, 4, 2, 5, 3, 1],
];
/** Where the brass hits, mostly in the holes the tune leaves. */
const BRASS = ['x..x..x.........', '......x..x..x...', 'x.....x...x.....', '..x..x......x.x.', 'x..x......x..x..'];

function writeSong({ rng, workCount }: SongContext): SynthwaveSong {
  const key: Key = { root: 57 + rng.int(-1, 7), scale: 'minor' };
  const themeCells = writeCells(rng.fork('theme'));
  const themeMove = rng.pick(MOVES);
  const themeContour = rng.pick(CONTOURS);
  const themeScene = rng.pick<SceneId>(['anthem', 'anthem', 'cruise']);
  const moves = rng.shuffle(MOVES.filter((move) => move !== themeMove));
  const calls = rng.shuffle(CALLS.filter((call) => call !== themeCells.call));
  const scenes = rng.shuffle((['anthem', 'chase', 'cruise', 'neon'] as const).filter((scene) => scene !== themeScene));
  const variants = rng.shuffle([0, 1, 2]);
  const arps = rng.shuffle(ARPS);
  const brass = rng.shuffle(BRASS);
  const lift = rng.pick([1, 2, 2]);
  const tone: Tone = {
    snare: rng.int(165, 200), snareHold: rng.pick([0.15, 0.19, 0.23]), lead: rng.pick(['saw', 'saw', 'square']),
    arp: rng.pick(['square', 'saw']), bass: rng.pick(['saw', 'saw', 'square']),
  };

  const passage = (own: Rng, at: Key, cells: TuneCells, move: readonly number[], contour: readonly number[]): Passage => {
    const tune = writeTune(cells, move, contour);
    return { tune, bars: harmonise(at, move, tune, own.pick([[3, 7], [1, 3, 7], [3, 5]]), 53, 74), shift: register(at, tune, 76) };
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
    const cells = !isTheme ? { ...writeCells(own), call: of(calls, i) }
      : round === 0 ? themeCells : {
        call: themeCells.call,
        reply: round % 2 ? themeCells.reply : own.pick(REPLIES),
        turn: of(TURNS, TURNS.indexOf(themeCells.turn) + round),
        close: of(CLOSES, CLOSES.indexOf(themeCells.close) + Math.floor(round / 3)),
      };
    return {
      scene: isTheme ? themeScene : of(scenes, i),
      key: partKey,
      isTheme,
      main: passage(own.fork('main'), partKey, cells, isTheme ? themeMove : of(moves, i), isTheme ? themeContour : own.pick(CONTOURS)),
      other: passage(own.fork('other'), partKey, { ...cells, call: of(calls, i + 3) }, of(moves, i + 2), own.pick(CONTOURS)),
      variant: of(variants, i),
      arp: of(arps, i),
      brass: of(brass, i),
      tone,
    };
  });
  return { parts };
}

// ---------------------------------------------------------------- drums and bass

interface Layers {
  kick: boolean;
  snare: boolean;
  hats: boolean;
  extra: boolean;
  ride: boolean;
}

const KICKS: Record<SceneId, readonly string[]> = {
  anthem: ['x.....x.x.......', 'x.......x.x.....', 'x..x....x.x.....'],
  chase: ['x...x...x...x...'],
  cruise: ['x.......x.......', 'x.......x..x....', 'x.....x.x.....o.'],
  neon: ['x...x...x...x...'],
};
const HATS: Record<SceneId, readonly string[]> = {
  anthem: ['x.o.x.o.x.o.x.o.', 'x-o-x-o-x-o-x-o-'],
  chase: ['xooox-ooxooox-oo', 'o-xoo-xoo-xoo-xo'],
  cruise: ['x-o-x-o-x-o-x-oo', 'x.o.x.oox.o.x.o.'],
  neon: ['oo.ooo.ooo.ooo.o', 'x-.-x-.-x-.-x-.-'],
};

function drums(s: SectionWriter, bar: number, part: Part, on: Layers): void {
  const { scene, variant, tone } = part;
  const beat = scene === 'chase' || scene === 'neon';
  // The kick answers itself: every second bar plays the next pattern.
  if (on.kick) s.pattern(bar, of(KICKS[scene], variant + (bar % 2)), kick, { tone: 55, punch: 150, snap: 560, hold: 0.06, decay: beat ? 0.085 : 0.11, drive: 2.6, click: 0.8 }, { gain: 1.15, human: 0 });
  if (on.snare) {
    s.pattern(bar, '....x.......x...', gatedSnare, { tone: tone.snare, hold: beat ? 0.13 : tone.snareHold }, { bus: 'drums', gain: beat ? 0.9 : 1.02, human: 0.02, reverb: 0.12 });
    s.pattern(bar, '....x.......x...', clap, { decay: 0.06, body: 0 }, { gain: 0.24, reverb: 0.2 });
  }
  if (on.hats) {
    s.pattern(bar, of(HATS[scene], variant), hat, { decay: 0.025 + variant * 0.006, metal: 0.65, take: bar % 3 }, { gain: 0.4, pan: 0.2, human: 0.12 });
    if (beat) s.pattern(bar, '..x...x...x...x.', hat, { decay: 0.1, metal: 0.5 }, { gain: 0.44, human: 0.05 });
    else s.pattern(bar, '..............x.', hat, { decay: 0.14, metal: 0.5 }, { gain: 0.3 });
  }
  if (on.extra) {
    s.pattern(bar, 'x-o-x-o-x-o-x-o-', perc, { kind: 'tambourine', take: bar % 2 }, { gain: 0.16, pan: -0.35 });
    s.pattern(bar, of(['...x..x.........', '..........x..x..', '.......x..x.....'], variant), tom, { tone: 262, decay: 0.05, slap: 0.6 }, { gain: 0.2, pan: 0.45, echo: 0.3, reverb: 0.2 });
  }
  if (on.ride) s.pattern(bar, 'x.o.x.o.x.o.x.o.', cymbal, { decay: 0.32, ping: 0.8, bright: 4200 }, { gain: 0.2, pan: 0.3 });
}

/** Toms that fall across the room, the fill every one of these songs has. */
function fill(s: SectionWriter, bar: number, kind: number): void {
  const runs: readonly (readonly [number, number])[][] = [
    [[8, 196], [9, 196], [10, 165], [11, 165], [12, 131], [13, 131], [14, 98], [15, 98]],
    [[6, 196], [8, 165], [10, 131], [12, 98], [14, 98]],
    [[10, 196], [11, 165], [12, 165], [14, 110]],
  ];
  for (const [step, tone] of of(runs, kind)) {
    s.at(bar, step, gatedTom, { tone }, { bus: 'drums', gain: 0.68, pan: (tone - 145) / 90, reverb: 0.12 });
  }
  s.endAt(swell, { dur: s.bar / 2 }, s.time(bar + 1), { bus: 'fx', gain: 0.26 });
}

/** Lowest bass note, F1: low enough to feel, high enough for most speakers. */
const LOW = 29;

const BASSES: Record<SceneId, readonly string[]> = {
  // `x` low, `o` an octave up, `5` a fifth up.
  anthem: ['x.x.x.x.x.x.x.x.', 'x.x.x.o.x.x.x.o.'],
  chase: ['xxxxxxxxxxxxxxxx', 'xxoxxxoxxxoxxxox', 'x.xxx.xxx.xxx.xo'],
  cruise: ['x.o.x.o.x.o.x.o.', 'x.xox.xox.xox.xo'],
  neon: ['..xo..xo..xo..xo', '.xox.xox.xox.xo5'],
};

function bassline(s: SectionWriter, bar: number, part: Part, bars: readonly Bar[], open: number): void {
  const low = fold(of(bars, bar).root, LOW);
  const next = fold(of(bars, bar + 1).root, LOW);
  const line = of(BASSES[part.scene], part.variant + (bar % 4 === 3 ? 1 : 0));
  [...line].forEach((mark, step) => {
    if (mark === '.') return;
    const lean = step >= 14 && bar % 4 === 3 && mark === 'x' ? next : low;
    const strong = step % 4 === 0;
    s.at(bar, step, bass, {
      wave: part.tone.bass,
      note: lean + (mark === 'o' ? 12 : mark === '5' ? 7 : 0),
      dur: s.step * (line[(step + 1) % 16] === '.' ? 1.55 : 0.82),
      cutoff: 320 + 80 * part.variant, env: Math.round((strong ? 1900 : 1300) + 700 * open), decay: 0.09, q: 1.7, detune: 12, drive: 1.5, sub: mark === 'x' ? 1.1 : 0.5,
    }, { gain: strong ? 0.6 : 0.5 });
  });
}

// ---------------------------------------------------------------- chords, arpeggio, tune

function pads(s: SectionWriter, bar: number, bars: readonly Bar[], level: number, cutoff: number): void {
  const { notes, settled } = of(bars, bar);
  s.at(bar, 0, poly, { note: notes, dur: s.bar / 2, cutoff }, { gain: 0.48 * level, reverb: 0.3 });
  s.at(bar, 8, poly, { note: settled, dur: s.bar / 2, cutoff }, { gain: 0.48 * level, reverb: 0.3 });
}

function brass(s: SectionWriter, bar: number, part: Part, bars: readonly Bar[], level: number): void {
  const now = of(bars, bar);
  [...part.brass].forEach((mark, step) => {
    if (mark !== 'x') return;
    const last = !part.brass.slice(step + 1).includes('x');
    s.at(bar, step, poly, {
      note: step < 8 ? now.notes : now.settled, dur: s.step * (last ? 3 : 1.4), cutoff: 700, env: 4200, rise: 0.03, attack: 0.004, sustain: 0.7, release: 0.12,
    }, { gain: 0.74 * level, reverb: 0.25 });
  });
}

function arpeggio(s: SectionWriter, bar: number, part: Part, bars: readonly Bar[], open: number, level: number, room?: readonly number[]): void {
  const now = of(bars, bar);
  const stage = Math.round(clamp(open, 0, 1) * 8) / 8;
  for (let step = 0; step < 16; step++) {
    const notes = step < 8 ? now.notes : now.settled;
    const index = of(part.arp, step);
    const pitch = notes[index % notes.length] + 12 * Math.floor(index / notes.length) + 12;
    s.at(bar, step, pluck, {
      note: pitch, dur: s.step * 0.8, wave: part.tone.arp, voices: 2, detune: 9, cutoff: Math.round(450 + 1500 * stage), env: Math.round(900 + 3600 * stage), decay: 0.08, sustain: 0.3, under: 0,
    }, { gain: level * (room?.[step] ?? 1) * (step % 4 === 0 ? 1 : 0.8), pan: step % 2 ? 0.45 : -0.45, reverb: 0.2, echo: 0.25 });
  }
}

function tune(s: SectionWriter, bar: number, part: Part, passage: Passage, voice: SceneId, level: number, big: boolean): void {
  const { tune: melody, bars, shift } = passage;
  const now = of(bars, bar);
  let from: number | undefined;
  for (const note of melodyBar(melody, bar)) {
    const pitch = pitchOver(part.key, note.degree, now.degree) + shift;
    const dur = note.length * s.step * 0.94;
    const gain = level * note.level;
    const wet: PlayOptions = { reverb: 0.3, echo: 0.28 };
    // Only near notes glide, as a player would.
    const slide = from !== undefined && Math.abs(from - pitch) <= 5 && from !== pitch ? from : undefined;
    if (voice === 'neon') {
      s.at(bar, note.step, fm, { note: pitch, dur, ratio: 2, index: 2.6, indexEnd: 0.7, decay: 0.6, sustain: 0.4 }, { ...wet, gain: 0.48 * gain });
      s.at(bar, note.step, fm, { note: pitch + 12, dur: Math.min(dur, s.step * 3), ratio: 3.5, index: 1.6, decay: 0.3 }, { ...wet, gain: 0.16 * gain });
    } else if (voice === 'cruise') {
      s.at(bar, note.step, poly, { note: [pitch - 12, pitch], dur, cutoff: 1300, env: 4600, rise: 0.05, attack: 0.008, sustain: 0.8, release: 0.14 }, { ...wet, gain: 0.62 * gain });
    } else {
      s.at(bar, note.step, lead, {
        note: pitch, dur, from: slide, wave: part.tone.lead === 'square' || voice === 'chase' ? 'square' : 'saw', voices: 3, detune: 11, cutoff: 2400, env: 3200, decay: 0.35, sustain: 0.85, vibrato: 24, release: 0.14, drive: 1.6,
      }, { ...wet, gain: (part.tone.lead === 'square' || voice === 'chase' ? 0.27 : 0.37) * gain });
    }
    if (big) {
      s.at(bar, note.step, lead, { note: pitch + 12, dur, from: slide === undefined ? undefined : slide + 12, voices: 5, detune: 16, width: 0.9, cutoff: 2800, vibrato: 18, under: 0 }, { ...wet, gain: 0.2 * gain });
    }
    from = pitch;
  }
}

/** Who sings the second tune of a long section. */
const SECOND_VOICE: Record<SceneId, SceneId> = { anthem: 'neon', chase: 'cruise', cruise: 'anthem', neon: 'anthem' };

// ---------------------------------------------------------------- sections

function writeWork(s: SectionWriter, part: Part): void {
  const full = s.section.isLastWork && s.workCount > 1;
  dropHit(s, full ? 1.15 : 1);
  s.echo({ beats: 0.75, feedback: 0.38 });
  for (const phrase of s.phrases()) {
    // A short hole every sixteen bars, a longer one every other time.
    const isBreak = phrase.role === 'strip';
    const hole = phrase.index % 4 === 2 ? 4 : 2;
    const useOther = phrase.index % 4 >= 2 && !phrase.isLast;
    const passage = useOther ? part.other : part.main;
    const peak = phrase.role === 'peak' || full;
    for (let at = 0; at < phrase.bars; at++) {
      const bar = phrase.bar + at;
      const thin = isBreak && at < hole;
      drums(s, bar, part, {
        kick: !thin, snare: !thin, hats: !thin || at >= 2, extra: phrase.role !== 'main' || full, ride: peak || (phrase.role === 'add' && at >= 4),
      });
      if (!thin || at >= 2) bassline(s, bar, part, passage.bars, peak ? 1 : 0.4);
      pads(s, bar, passage.bars, 1, thin ? 900 + 300 * at : (peak ? 2000 : 1300) + 120 * at);
      if (part.scene === 'chase' || part.scene === 'neon' || phrase.role !== 'main' || full) {
        arpeggio(s, bar, { ...part, arp: of(ARPS, ARPS.indexOf(part.arp) + phrase.index) }, passage.bars, thin ? 0.3 + 0.15 * at : 0.85, part.scene === 'chase' ? 0.3 : 0.26, roomAround(passage.tune, bar));
      }
      // The brass answers in the second half of every pair of bars.
      if (part.scene !== 'cruise' && (at % 2 === 1 || peak) && !thin) brass(s, bar, { ...part, brass: of(BRASS, BRASS.indexOf(part.brass) + (peak ? 1 : 0)) }, passage.bars, at % 2 ? 0.9 : 0.55);
      tune(s, bar, part, passage, useOther ? SECOND_VOICE[part.scene] : part.scene, thin ? 0.8 : 1, peak);
      if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.7 }, { bus: 'fx', gain: 0.34, reverb: 0.15 });
      if (isBreak && at === hole) dropHit(s, 0);
      if ((at === phrase.bars - 1 && !phrase.isLast) || (isBreak && at === hole - 1) || (at === 3 && phrase.isFirst)) fill(s, bar, phrase.index + part.variant + at);
    }
  }
}

/** A soft beat under a breakdown. */
function pulse(s: SectionWriter, bar: number, level: number): void {
  s.pattern(bar, 'x.......x.......', kick, { lowpass: 170, click: 0 }, { gain: 0.5 * level, human: 0, duck: 0.4 });
  s.pattern(bar, 'x.o.x.o.x.o.x.o.', hat, { decay: 0.022, metal: 0.65 }, { gain: 0.12 * level, pan: 0.2 });
  s.pattern(bar, '....x.......x...', perc, { kind: 'rim' }, { gain: 0.14 * level, reverb: 0.4 });
}

const shifted = (bars: readonly Bar[], by: number): Bar[] => bars.map((_, i) => of(bars, i + by));

/** The low note of the chord, plucked in eighths far away. */
function softBass(s: SectionWriter, bar: number, bars: readonly Bar[], level: number): void {
  const low = fold(of(bars, bar).root, LOW);
  s.at(bar, 0, sub, { note: low, dur: s.bar * 0.92, grit: 0.3, punch: 0, decay: 2 }, { gain: 0.28 * level });
  s.pattern(bar, 'x.x.x.x.x.x.x.x.', bass, { note: low, dur: s.step * 1.4, cutoff: 200, env: 500, sub: 0.3 }, { gain: 0.24 * level });
}

function softTune(s: SectionWriter, bar: number, at: number, part: Part, level: number, open = 0): void {
  const { tune: melody, bars, shift } = part.main;
  const now = of(bars, at);
  for (const note of melodyBar(melody, at)) {
    const pitch = pitchOver(part.key, note.degree, now.degree) + shift;
    s.at(bar, note.step, fm, { note: pitch, dur: note.length * s.step, ratio: 2, index: 1.5, indexEnd: 0.4, decay: 0.7, sustain: 0.2 }, { gain: level * note.level, reverb: 0.5, echo: 0.35 });
    s.at(bar, note.step, poly, {
      note: [pitch], dur: note.length * s.step * 0.95, cutoff: 700, env: 600 + 700 * Math.round(clamp(open, 0, 1) * 4), sustain: 0.8,
    }, { gain: 0.95 * level * note.level, reverb: 0.5, echo: 0.2 });
  }
}

function writeRest(s: SectionWriter, part: Part): void {
  const end = s.section.beats / 4;
  const build = Math.min(s.bars >= 16 ? 8 : 4, Math.max(2, Math.ceil(s.bars / 2)));
  const from = end - build;
  s.play(cymbal, { decay: 1 }, s.start, { bus: 'fx', gain: 0.24, reverb: 0.35 });
  s.echo({ beats: 0.75, feedback: 0.48 });
  for (let bar = 0; bar < s.bars; bar++) {
    // Count from the drop, so the last chord always leads into the first.
    const at = mod(bar - s.bars, 8);
    const bars = shifted(part.main.bars, at - bar);
    const u = clamp((bar - from) / build, 0, 1);
    if (bar < s.bars - 1) pulse(s, bar, bar >= from ? 0.75 : 1);
    pads(s, bar, bars, 0.95 - 0.2 * u, 800 + Math.round(u * 4) * 200);
    softBass(s, bar, bars, 1);
    arpeggio(s, bar, part, bars, 0.05 + 0.8 * (bar / Math.max(1, s.bars - 1)), lerp(0.13, 0.22, u));
    if (bar >= 1 || s.bars < 5) softTune(s, bar, at, part, 0.28, u);
  }
  s.automate('music', 'highpass', [[from, 60], [end - 0.25, 480]]);
  s.automate('bass', 'gain', [[from, 1], [end - 1, 0.15]]);
  s.automate('master', 'gain', [[0, 0.92], [from, 0.86], [end - 1, 0.8], [end - 0.3, 0.66]]);
  buildUp(s, { bars: build, note: part.key.root, gain: 0.5, roll: 0.3, riser: { high: 13000 }, rollWith: gatedSnare, rollArgs: { hold: 0.05 }, air: s.section.beats >= 8 ? 1 : 0.5 });
}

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
    else drums(s, bar, part, { kick: true, snare: grown >= 3, hats: grown >= 2, extra: grown >= 5, ride: false });
    pads(s, bar, bars, 0.9, 700 + 100 * Math.min(8, grown));
    if (grown >= 2 && !building) bassline(s, bar, part, bars, 0);
    else softBass(s, bar, bars, 1);
    arpeggio(s, bar, part, bars, building ? 0.3 + 0.6 * ((bar - s.bars + build) / build) : 0.05 + 0.5 * u, 0.18);
    if (grown >= 4 && !building && bar % 2) brass(s, bar, part, bars, 0.5);
    if (grown >= 5 || (grown >= 2 && at >= 6) || building) softTune(s, bar, at, part, 0.28);
  }
  s.automate('music', 'lowpass', [[0, 1200], [end * 0.6, 6000], [end, 14000]]);
  s.automate('master', 'gain', [[0, 0.5], [end * 0.7, 0.72], [end, leads ? 0.62 : 0.8]]);
  if (leads) {
    s.automate('music', 'highpass', [[end - build, 60], [end - 0.25, 450]]);
    buildUp(s, { bars: build, note: part.key.root, gain: 0.5, roll: 0.3, riser: { high: 13000 }, rollWith: gatedSnare, rollArgs: { hold: 0.05 } });
  }
}

function writeCooldown(s: SectionWriter, part: Part): void {
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.25, reverb: 0.3 });
  const end = s.section.beats / 4;
  const { bars } = part.main;
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.35) drums(s, bar, part, { kick: true, snare: u < 0.2, hats: true, extra: false, ride: false });
    else if (u < 0.8) pulse(s, bar, 1 - u * 0.6);
    pads(s, bar, bars, 1, 1300 - 100 * Math.round(6 * u));
    if (u < 0.35) bassline(s, bar, part, bars, 0);
    else softBass(s, bar, bars, 1);
    arpeggio(s, bar, part, bars, 0.6 - 0.5 * u, 0.16 * (1 - 0.6 * u));
    if (bar % 16 < 8) softTune(s, bar, bar, part, 0.28);
  }
  s.automate('master', 'gain', [[0, 0.7], [end * 0.5, 0.55], [Math.max(end * 0.6, end - 8), 0.45], [end, 0]]);
}

export const synthwave: Style<SynthwaveSong> = {
  id: 'synthwave',
  name: 'Synthwave',
  description: 'Gated snares, driving octave bass and a soaring eighties lead',
  bpm: { min: 100, ideal: 113, max: 120 },
  mix: {
    buses: {
      kick: { gain: 1.18, eq: [{ type: 'lowshelf', frequency: 70, gainDb: 2 }] },
      drums: { gain: 1, drive: 0.25, eq: [{ type: 'highshelf', frequency: 6000, gainDb: 4 }] },
      bass: { gain: 0.95, duck: 0.95, duckBeats: 0.45, eq: [{ type: 'lowshelf', frequency: 75, gainDb: 2.5 }] },
      music: { gain: 0.95, duck: 0.5, duckBeats: 0.6, eq: [{ type: 'highpass', frequency: 170 }, { type: 'peak', frequency: 320, gainDb: -2.5, q: 0.8 }, { type: 'highshelf', frequency: 3000, gainDb: 5 }] },
    },
    reverb: { seconds: 2.4, damp: 5200 },
    glue: 0.6,
    level: -11.8,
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
