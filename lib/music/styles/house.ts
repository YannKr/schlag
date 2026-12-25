/**
 * House: piano, organ, tech and disco house in one set.
 *
 * The song picks a key, a theme and a running order of scenes. A scene is a
 * way to play: its own drums, bass, chords and hook. The theme opens the
 * class, comes back in between, and lifts a tone for the last work section.
 */

import { clamp, lerp } from '../dsp';
import {
  acid, bass, clap, cymbal, fm, hat, kick, lead, organ, pad, perc, piano, pluck, riser, snare, stab, sub, tom, vox,
  type Vowel,
} from '../instruments';
import {
  buildUp, degreeNote, dropHit, fold, makeMelody, melodyBar, noteOver, progression, transpose,
  type Chord, type ChordShape, type Key, type Melody, type Phrase, type SectionWriter, type SongContext, type Style,
} from '../style';

type SceneId = 'piano' | 'organ' | 'tech' | 'pluck' | 'disco' | 'acid';

/** The music of one work section. Rests borrow it from the section ahead. */
interface Part {
  scene: SceneId;
  key: Key;
  /** One chord a bar, usually four. */
  chords: Chord[];
  /** Another way round the key, for every second phrase. */
  otherChords: Chord[];
  melody: Melody;
  isTheme: boolean;
  /** Which of a scene's variants to use. */
  variant: number;
  swing: number;
  /** Sixteen steps of the acid line: degree, or null for a rest. */
  line: (number | null)[];
  vowels: [Vowel, Vowel][];
}

interface HouseSong {
  key: Key;
  parts: Part[];
}

/** Four-bar moves in a minor key, as scale degrees. */
const PROGRESSIONS: readonly (readonly number[])[] = [
  [0, 5, 2, 6], [0, 3, 5, 6], [5, 6, 0, 0], [0, 6, 5, 6], [5, 4, 0, 2], [3, 0, 5, 6], [0, 2, 3, 5], [0, 0, 5, 6],
  [5, 2, 6, 0], [3, 4, 0, 0],
];

const SHAPES: Record<SceneId, ChordShape> = {
  piano: 'add9', organ: 'seventh', tech: 'seventh', pluck: 'add9', disco: 'ninth', acid: 'triad',
};

function writeSong({ rng, workCount }: SongContext): HouseSong {
  const key: Key = { root: 60 + rng.pick([-5, -4, -3, -1, 0, 2, 4, 5]), scale: rng.pick(['minor', 'minor', 'dorian']) };
  const theme = makeMelody(rng.fork('theme'), { density: 0.45, around: 2, span: 6 });
  const themeMove = rng.pick(PROGRESSIONS.slice(0, 5));
  // The theme needs a scene that sings; the others run in shuffled rounds.
  const themeScene: SceneId = rng.pick(['piano', 'piano', 'pluck', 'disco']);
  const others: SceneId[] = [];
  while (others.length < workCount) {
    const round = rng.shuffle<SceneId>(['organ', 'tech', 'pluck', 'disco', 'acid', 'piano']);
    if (round[0] === others[others.length - 1]) round.reverse();
    others.push(...round);
  }
  const moves = rng.shuffle(PROGRESSIONS.filter((move) => move !== themeMove));

  const parts = Array.from({ length: Math.max(1, workCount) }, (_, i): Part => {
    const own = rng.fork(`part ${i}`);
    const isLast = i === workCount - 1;
    const isTheme = i === 0 || isLast || i % 4 === 3;
    let scene = isTheme ? themeScene : others[i];
    if (!isTheme && scene === themeScene && i % 4 !== 1) scene = own.pick(['organ', 'tech', 'acid']);
    // The theme stays in its key until the end, when the whole room lifts.
    const partKey = isTheme ? transpose(key, isLast && workCount > 1 ? 2 : 0) : transpose(key, own.pick([0, 0, 5, -2, 3]));
    const move = isTheme ? themeMove : moves[i % moves.length];
    // Both runs are voiced as one, so moving between them stays smooth.
    const both = progression(partKey, [...move, ...own.pick(PROGRESSIONS.filter((other) => other !== move))], SHAPES[scene], 54, 75);
    return {
      scene,
      key: partKey,
      chords: both.slice(0, 4),
      otherChords: both.slice(4),
      melody: isTheme ? theme : makeMelody(own.fork('melody'), { density: own.range(0.1, 0.8), around: own.pick([0, 2, 4]), span: 5 }),
      isTheme,
      variant: own.int(0, 2),
      swing: scene === 'organ' ? own.range(0.2, 0.3) : own.range(0.06, 0.18),
      line: Array.from({ length: 16 }, (__, step) => (own.chance(step % 4 === 0 ? 0.6 : 0.75) ? own.pick([0, 0, 0, 7, 2, 4, 6, -1]) : null)),
      vowels: own.shuffle<[Vowel, Vowel]>([['a', 'o'], ['o', 'a'], ['e', 'a'], ['a', 'e'], ['u', 'a'], ['o', 'e']]),
    };
  });
  return { key, parts };
}

// ---------------------------------------------------------------- drums

interface Kit {
  /** Three variants of each pattern. */
  closed: string[];
  open: string[];
  extra: string[];
  shaker: string;
  clapBody: number;
  openDecay: number;
}

const KITS: Record<SceneId, Kit> = {
  piano: {
    closed: ['x-.-x-.-x-.-x-.-', 'o-.oo-.oo-.oo-.o', '..o-..o-..o-..oo'],
    open: ['..x...x...x...x.'],
    extra: ['................', '...o......o.....', '......o...o..o..'],
    shaker: '6343634363436343', clapBody: 0.4, openDecay: 0.09,
  },
  organ: {
    closed: ['.o.o.o.o.o.o.o.o', 'o..oo..oo..oo.oo', '.-.o.-.o.-.o.-oo'],
    open: ['..x...x...x...x.'],
    extra: ['...x..x....x..x.', '..x..x....x..x..', 'x..x..x...x.x...'],
    shaker: '5253525352535253', clapBody: 0.15, openDecay: 0.075,
  },
  tech: {
    closed: ['-.o--.o--.o--.oo', 'o.-.o.-oo.-.o.-.', '..o...o...o..oo.'],
    open: ['..x.......x.....', '......x.......x.', '..x...x...x...x.'],
    extra: ['x..x..x..x..x.x.', '..x..x..x..x..xx', '.x..x.....x..x..'],
    shaker: '7353735373537353', clapBody: 0.6, openDecay: 0.06,
  },
  pluck: {
    closed: ['..-o..-o..-o..-o', 'o-o-o-o-o-o-o-o-'],
    open: ['..x...x...x...x.'],
    extra: ['................', '.......o......o.', '...o.......o....'],
    shaker: '6252625262526252', clapBody: 0.3, openDecay: 0.1,
  },
  disco: {
    closed: ['x.o-x.o-x.o-x.oo', 'xoo.xoo.xoo.xooo'],
    open: ['..x...x...x...x.'],
    extra: ['....o..o....o..o', '......x.......x.', '..o..o..o..o..o.'],
    shaker: '7474747474747474', clapBody: 0.5, openDecay: 0.11,
  },
  acid: {
    closed: ['oo.ooo.ooo.ooo.o', '-o-o-o-o-o-o-o-o'],
    open: ['..x...x...x...x.'],
    extra: ['...x...x..x....x', 'x.....x.....x...', '..x....x..x.....'],
    shaker: '4242424242424242', clapBody: 0.2, openDecay: 0.08,
  },
};

const of = <T,>(list: readonly T[], index: number): T => list[index % list.length];

interface Layers {
  kick: boolean;
  clap: boolean;
  hats: boolean;
  extra: boolean;
  ride: boolean;
  /** Half a bar without kick or clap, so the next downbeat lands again. */
  turn?: boolean;
}

function drums(s: SectionWriter, bar: number, part: Part, on: Layers): void {
  const kit = KITS[part.scene];
  const { variant } = part;
  if (on.kick) {
    s.pattern(bar, 'x...x...x...x...', kick, { tone: part.scene === 'tech' ? 50 : 46, decay: 0.12 }, { gain: 0.92, human: 0, to: on.turn ? 8 : 16 });
    // A soft extra kick before the bar turns, every other bar.
    if (bar % 4 === 3 && part.scene !== 'pluck' && !on.turn) s.at(bar, 14, kick, { decay: 0.06 }, { gain: 0.5, duck: 0.6 });
  }
  if (on.clap) {
    s.pattern(bar, '....x.......x...', clap, { decay: 0.08, body: kit.clapBody }, { gain: 0.56, human: 0.04, reverb: 0.22, to: on.turn ? 8 : 16 });
    if (bar % 2 === 1) s.at(bar, 15, snare, { decay: 0.03, bright: 1700 }, { gain: 0.13, reverb: 0.1 });
  }
  if (on.hats) {
    s.pattern(bar, of(kit.closed, variant), hat, { decay: 0.023, take: bar % 3 }, { gain: 0.26, pan: 0.12, human: 0.25 });
    s.pattern(bar, of(kit.open, variant), hat, { decay: kit.openDecay, metal: 0.35 }, { gain: 0.34, human: 0.06 });
    s.pattern(bar, kit.shaker, perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.15, pan: -0.3, human: 0.2 });
  }
  if (on.extra) {
    const pattern = of(kit.extra, variant);
    const options = { gain: 0.2, pan: 0.35, reverb: 0.12, echo: 0.06 };
    if (part.scene === 'tech') {
      s.pattern(bar, pattern, tom, { tone: bar % 2 ? 196 : 175, decay: 0.05, slap: 0.9 }, { ...options, gain: 0.26 });
      s.pattern(bar, '....x..x....x...', perc, { kind: 'cowbell' }, { ...options, gain: 0.07, pan: -0.4 });
    } else if (part.scene === 'acid') s.pattern(bar, pattern, tom, { tone: bar % 4 === 3 ? 98 : 123, decay: 0.1 }, { ...options, gain: 0.24 });
    else s.pattern(bar, pattern, perc, { kind: part.scene === 'organ' ? 'rim' : 'block' }, options);
    s.pattern(bar, '....x.......x...', perc, { kind: 'tambourine' }, { gain: 0.13, pan: 0.3 });
  }
  if (on.ride) s.pattern(bar, part.scene === 'disco' ? 'x.o.x.o.x.o.x.o.' : '..x...x...x...x.', cymbal, { decay: 0.3, ping: 0.7, bright: 4500 }, { gain: 0.17, pan: 0.25 });
}

/** The last beats of a phrase: something different each time. */
function fill(s: SectionWriter, bar: number, kind: number): void {
  if (kind === 0) s.pattern(bar, '..........o.oxxX', snare, { decay: 0.06 }, { gain: 0.42, reverb: 0.15 });
  else if (kind === 1) {
    for (const [step, tone] of [[8, 220], [10, 220], [11, 165], [12, 165], [14, 123], [15, 98]]) {
      s.at(bar, step, tom, { tone, decay: 0.12 }, { gain: 0.45, pan: (tone - 160) / 160, reverb: 0.15 });
    }
  } else if (kind === 2) s.pattern(bar, '............xxxx', clap, { decay: 0.04 }, { gain: 0.4, reverb: 0.25 });
  else s.at(bar, 12, snare, { decay: 0.14 }, { gain: 0.45, reverb: 0.5, echo: 0.3 });
  s.endAt(cymbalSwell, { dur: s.bar }, s.time(bar + 1), { bus: 'fx', gain: 0.22, ring: true });
}

/** A crash played backwards. */
const cymbalSwell = {
  id: 'house.swell',
  render: ({ dur }: { dur: number }, context: Parameters<typeof cymbal.render>[1]) => {
    const { left, right } = cymbal.render({ decay: dur / 4, bright: 2500 }, context);
    return { left: left.slice().reverse(), right: right.slice().reverse() };
  },
};

// ---------------------------------------------------------------- bass

function bassline(s: SectionWriter, bar: number, part: Part, level: number): void {
  const now = of(part.chords, bar);
  const after = of(part.chords, bar + 1);
  const low = fold(now.root, 29);
  const next = fold(after.root, 29);
  const last = bar % 4 === 3;
  const gain = 0.62 * level;
  const note = (step: number, steps: number, pitch: number, options: object = {}): void =>
    s.at(bar, step, bass, { note: pitch, dur: steps * s.step * 0.9, sub: 1.05, ...options }, { gain });

  if (part.scene === 'organ') {
    const steps = of([[0, 3, 6, 10, 13], [0, 3, 6, 7, 10, 14], [2, 3, 6, 10, 11, 14]], part.variant);
    steps.forEach((step, i) => {
      const pitch = last && i === steps.length - 1 ? next : low + [0, 0, 12, 7, 0, 10][i];
      s.at(bar, step, organ, {
        note: pitch, dur: s.step * 1.7, bars: [0, 1, 0, 0.75, 0.55, 0.3, 0, 0.2, 0], decay: 0.16, percussion: 0.8, drive: 2,
      }, { bus: 'bass', gain: gain * 0.95 });
      s.at(bar, step, sub, { note: pitch > 40 ? pitch - 12 : pitch, dur: s.step * 1.6, grit: 0.15, punch: 0 }, { gain: gain * 0.6 });
    });
  } else if (part.scene === 'tech') {
    const steps = of(['..xx..xo..xx..xo', '..x..x.x..x..xx.', 'o.x.x..xo.x..x.x'], part.variant);
    [...steps].forEach((mark, step) => {
      if (mark === '.') return;
      const up = mark === 'o' ? 12 : last && step > 12 ? 3 : 0;
      note(step, 1, low + up, { wave: 'square', cutoff: 200, env: 1500, decay: 0.045, q: 2.2, drive: 2.2 });
    });
  } else if (part.scene === 'disco') {
    for (let step = 0; step < 16; step += 2) {
      const pitch = low + (step % 4 === 2 ? 12 : 0) + (step === 12 && bar % 2 ? 7 : 0);
      if (step > 0 || bar % 2 === 0) note(step, 1.6, step === 14 && last ? next - 2 : pitch, { cutoff: 380, env: 1500, drive: 1.3 });
    }
    note(7, 0.8, low + 12, { cutoff: 380, env: 1500 });
  } else if (part.scene === 'acid') {
    let from: number | undefined;
    part.line.forEach((degree, step) => {
      if (degree === null) { from = undefined; return; }
      const pitch = low + degreeNote({ root: 0, scale: part.key.scale }, degree);
      const open = 260 + 420 * (0.5 - 0.5 * Math.cos((bar / 8) * Math.PI));
      s.at(bar, step, acid, {
        note: pitch, dur: s.step * (step % 3 ? 0.8 : 1), cutoff: Math.round(open), accent: step % 5 === 3, from: step % 7 === 3 ? from : undefined,
      }, { bus: 'bass', gain: gain * 0.85, echo: 0.04 });
      from = pitch;
    });
    for (const step of [2, 6, 10, 14]) s.at(bar, step, sub, { note: low, dur: s.step * 1.7, grit: 0.2, punch: 0 }, { gain: gain * 0.7 });
  } else {
    // Off-beat drive that leaves every kick its own space.
    const steps = part.scene === 'pluck' ? [2, 6, 10, 14] : of([[2, 3, 6, 10, 11, 14], [2, 6, 7, 10, 14, 15], [2, 3, 6, 7, 10, 14]], part.variant);
    steps.forEach((step, i) => {
      const pitch = last && step >= 14 ? next : low + (i % 3 === 2 ? 12 : 0);
      note(step, steps.includes(step + 1) ? 1 : 1.8, pitch, { cutoff: 240, env: 2000, decay: 0.06 });
    });
  }
}

// ---------------------------------------------------------------- chords and hooks

const PIANO_RHYTHMS = ['x..x..x...x.x...', 'x..x..x..x..x.x.', '..x..x..x..x..x.', 'x.x..x.x..x..x..'];

function chordPart(s: SectionWriter, bar: number, part: Part, level: number): void {
  const { notes } = of(part.chords, bar);
  const { variant } = part;
  // A quiet pad glues everything; the kick makes it breathe.
  s.at(bar, 0, pad, { note: notes, dur: s.bar, cutoff: 1500, cutoffEnd: 2600 }, { gain: 0.17 * level, reverb: 0.3 });
  if (part.scene === 'piano') {
    s.pattern(bar, of(PIANO_RHYTHMS, variant + (bar % 4 === 3 ? 1 : 0)), piano, { note: notes, dur: s.step * 1.7, octave: 0.5 }, { gain: 0.42 * level, reverb: 0.16, human: 0.12 });
  } else if (part.scene === 'organ') {
    s.pattern(bar, of(['..x..x....x..x..', '..x...x..x....x.', '...x..x....x..x.'], variant), organ, { note: notes, dur: s.step * 1.1 }, { gain: 0.36 * level, reverb: 0.2, echo: 0.12 });
  } else if (part.scene === 'tech') {
    if (bar % 2 === 1) s.pattern(bar, of(['...x......x.....', '......x..x......', '..x.......x..x..'], variant), stab, { note: notes, dur: s.step, cutoff: 700, env: 2600 }, { gain: 0.32 * level, reverb: 0.3, echo: 0.35 });
  } else if (part.scene === 'pluck') {
    const up = [0, 2, 1, 3, 2, 0, 3, 1];
    for (let step = 0; step < 16; step++) {
      if (step % 4 === 0 && variant === 1) continue;
      const pitch = notes[up[(step + variant * 3) % 8] % notes.length] + (step % 8 > 5 ? 12 : 0) + 12;
      s.at(bar, step, pluck, { note: pitch, dur: s.step * 0.75, cutoff: 900, env: 3000 + 500 * (bar % 8), decay: 0.09 }, { gain: (step % 3 === 0 ? 0.3 : 0.2) * level, pan: step % 2 ? 0.35 : -0.35, reverb: 0.18, echo: 0.22 });
    }
  } else if (part.scene === 'disco') {
    s.pattern(bar, of(['x.xx..x.x.xx..x.', '..x...x...x...xx', 'x..x..x.x..x..x.'], variant), stab, { note: notes, dur: s.step * 1.3, cutoff: 900, env: 4200, width: 1, detune: 18 }, { gain: 0.36 * level, reverb: 0.2 });
  } else {
    s.pattern(bar, of(['x.....x.........', '...x..x.........', 'x..x......x.....'], variant), stab, { note: notes, dur: s.step * 1.4, wave: 'square', cutoff: 600 }, { gain: 0.22 * level, reverb: 0.3, echo: 0.3 });
  }
}

/** The tune. `voice` 0 is the scene's own sound, 1 doubles it for a peak. */
function hook(s: SectionWriter, bar: number, part: Part, level: number, doubled: boolean): void {
  const over = of(part.chords, bar);
  for (const note of melodyBar(part.melody, bar)) {
    const pitch = fold(noteOver(part.key, note, over), 65) + (note.degree >= 7 ? 12 : 0);
    const dur = note.length * s.step * 0.85;
    const gain = level * note.level;
    const wet = { reverb: 0.22, echo: 0.25 };
    if (part.scene === 'tech' || part.scene === 'organ') {
      const [vowel, to] = of(part.vowels, note.step % 3);
      s.at(bar, note.step, vox, { note: pitch - (pitch > 72 ? 12 : 0), dur: Math.min(dur, s.step * 2.2), vowel, to }, { gain: 0.42 * gain, ...wet });
    } else if (part.scene === 'piano') {
      s.at(bar, note.step, piano, { note: [pitch, pitch + 12], dur: dur * 1.2, octave: 0.25, hard: 0.85 }, { gain: 0.46 * gain, ...wet });
      s.at(bar, note.step, pluck, { note: pitch, dur, cutoff: 1100, env: 3600, under: 0.7, detune: 18, width: 1 }, { gain: 0.3 * gain, ...wet });
    } else if (part.scene === 'pluck') {
      s.at(bar, note.step, lead, { note: pitch, dur, voices: 5, detune: 13, width: 0.9, cutoff: 1900, env: 2600, under: 0.6 }, { gain: 0.32 * gain, ...wet });
    } else if (part.scene === 'disco') {
      s.at(bar, note.step, stab, { note: [pitch, pitch + 12], dur, voices: 7, detune: 18, cutoff: 1100, env: 3900, sustain: 0.6, under: 0.5 }, { gain: 0.36 * gain, ...wet });
    } else s.at(bar, note.step, fm, { note: pitch, dur, ratio: 3.5, index: 2.2, decay: 0.25 }, { gain: 0.3 * gain, ...wet });
    if (doubled) s.at(bar, note.step, pluck, { note: pitch + 12, dur, detune: 20, width: 1, cutoff: 1500, env: 3600 }, { gain: 0.2 * gain, ...wet });
  }
}

/** A running answer to the tune, low in the mix, for bars where it rests. */
function counter(s: SectionWriter, bar: number, part: Part, level: number): void {
  const { notes } = of(part.chords, bar);
  if (part.scene === 'pluck') {
    const [vowel, to] = of(part.vowels, bar);
    s.pattern(bar, bar % 2 ? '..x..x....x.....' : '......x...x..x..', vox, { note: notes[notes.length - 1], dur: s.step * 1.6, vowel, to }, { gain: 0.3 * level, reverb: 0.3, echo: 0.35 });
    return;
  }
  const order = [0, 1, 2, 3, 2, 1, 3, 2];
  for (let step = 0; step < 16; step++) {
    if ((step + bar) % 4 === 0) continue;
    const pitch = notes[order[(step + part.variant) % 8] % notes.length] + 12;
    s.at(bar, step, pluck, { note: pitch, dur: s.step * 0.7, cutoff: 800 + 300 * (bar % 4), env: 2400, decay: 0.08 }, { gain: 0.19 * level, pan: step % 2 ? 0.5 : -0.5, reverb: 0.2, echo: 0.25 });
  }
}

// ---------------------------------------------------------------- sections

function writeWork(s: SectionWriter, whole: Part): void {
  const { section } = s;
  const full = section.isLastWork && s.workCount > 1;
  const drive = clamp(section.intensity, 0, 1);
  dropHit(s, full ? 1.4 : 1.25);
  s.echo({ beats: whole.scene === 'tech' ? 0.5 : 0.75 });

  const playBar = (phrase: Phrase, bar: number): void => {
    // Same scene, new angle: other chords, and the next variant of each riff.
    const part: Part = phrase.role === 'add'
      ? { ...whole, chords: whole.otherChords, variant: whole.variant + 1 }
      : phrase.role === 'strip' ? { ...whole, variant: whole.variant + 2 } : whole;
    const at = bar - phrase.bar;
    const turn = at === phrase.bars - 1;
    const { role } = phrase;
    // Eight bars in, a strip phrase starts without its kick, then slams back.
    const hole = role === 'strip' && at < 2;
    const thin = role === 'strip' && at < 4;
    drums(s, bar, part, {
      kick: !hole,
      clap: !hole,
      hats: !thin || at >= 2,
      extra: role !== 'main' || drive > 0.75,
      ride: role === 'peak' || full || (role === 'add' && at >= 4),
      turn: turn && !phrase.isLast,
    });
    if (!hole) bassline(s, bar, part, 1);
    chordPart(s, bar, part, thin ? 0.85 : 1);
    // The tune is there from the drop when it is the theme; else it arrives.
    const sings = part.isTheme ? role !== 'add' || at >= 4 : role !== 'main' || at >= 4;
    if (sings) hook(s, bar, part, thin ? 0.8 : 1, role === 'peak' || full);
    if (!sings || (role === 'peak' && at >= 4)) counter(s, bar, part, 1);
    if (at === 0 && !phrase.isFirst) s.at(bar, 0, cymbal, { decay: 0.6 }, { bus: 'fx', gain: 0.3, reverb: 0.1 });
    if (role === 'strip' && at === 2) dropHit(s, 0);
    if (turn && !phrase.isLast) fill(s, bar, (phrase.index + part.variant) % 4);
  };
  for (const phrase of s.phrases()) {
    for (let bar = phrase.bar; bar < phrase.bar + phrase.bars; bar++) playBar(phrase, bar);
    // Close and reopen the synths over the second half of a phrase, so a long
    // section keeps leaning towards the next one.
    if (phrase.role === 'strip' || (phrase.isFirst && !phrase.isLast && !whole.isTheme)) {
      const { bar } = phrase;
      s.automate('music', 'lowpass', [[bar + 3.99, 18000], [bar + 4, phrase.isFirst ? 3500 : 1200], [bar + 7.9, 18000]]);
    }
    if (!phrase.isLast) {
      const next = phrase.bar + phrase.bars;
      s.endAt(riser, { dur: 2 * s.bar }, s.time(next), { gain: 0.18 });
      s.automate('bass', 'gain', [[next - 0.51, 1], [next - 0.5, 0], [next - 0.01, 0], [next, 1]]);
    }
  }
}

/** A soft beat that keeps the room moving under a breakdown. */
function pulse(s: SectionWriter, bar: number, part: Part, level: number): void {
  s.pattern(bar, 'x...x...x...x...', kick, { lowpass: 170, click: 0 }, { gain: 0.42 * level, human: 0, duck: 0.7 });
  s.pattern(bar, KITS[part.scene].shaker, perc, { kind: 'shaker', take: bar % 2 }, { gain: 0.1 * level, pan: -0.25 });
  s.pattern(bar, '....x.......x...', perc, { kind: 'rim' }, { gain: 0.12 * level, reverb: 0.3 });
}

function softChords(s: SectionWriter, bar: number, part: Part, level: number): void {
  const { notes, root } = of(part.chords, bar);
  s.at(bar, 0, pad, { note: notes, dur: s.bar, cutoff: 1100, cutoffEnd: 1700 }, { gain: 0.24 * level, reverb: 0.5 });
  s.pattern(bar, 'x.....x...x.....', fm, { note: notes, dur: s.step * 3, index: 1.6, decay: 0.5 }, { gain: 0.24 * level, reverb: 0.4, echo: 0.2 });
  s.at(bar, 0, sub, { note: fold(root, 33), dur: s.bar * 0.9, grit: 0.35, punch: 0, decay: 1.6 }, { gain: 0.3 * level });
}

function writeRest(s: SectionWriter, part: Part): void {
  const build = Math.min(s.bars >= 16 ? 8 : 4, Math.max(2, Math.ceil(s.bars / 2)));
  const from = s.section.beats / 4 - build;
  s.play(cymbal, { decay: 0.9 }, s.start, { bus: 'fx', gain: 0.2, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    // Count chords back from the drop, so it always resolves into bar one.
    const at = (bar - s.bars + 400) % 4 === bar % 4 ? bar : bar - s.bars + 400;
    const shifted = { ...part, chords: part.chords.map((_, i) => of(part.chords, i + at - bar + 400)) };
    const building = bar >= from;
    if (bar < s.bars - 1) pulse(s, bar, part, building ? 0.8 : 1);
    softChords(s, bar, shifted, building ? 0.8 : 1);
    if (bar >= 2 || s.bars <= 4) {
      for (const note of melodyBar(part.melody, at)) {
        const pitch = fold(noteOver(part.key, note, of(part.chords, at)), 65);
        s.at(bar, note.step, piano, { note: pitch, dur: note.length * s.step, hard: 0.35 }, { gain: 0.26 * note.level, reverb: 0.4, echo: 0.3 });
      }
    }
    if (building) {
      const u = (bar - from) / build;
      s.pattern(bar, 'x.x.x.x.x.x.x.x.', stab, { note: of(part.chords, at).notes, dur: s.step, cutoff: 400 + Math.round(6 * u) * 250, env: 1800 }, { gain: lerp(0.08, 0.2, u), reverb: 0.2 });
    }
  }
  const end = s.section.beats / 4;
  s.automate('music', 'lowpass', [[0, 9000], [Math.max(0.5, from - 1), 2200], [from, 1800], [end - 0.5, 12000]]);
  // Take the floor away: what is missing here is what the drop gives back.
  s.automate('music', 'highpass', [[from, 60], [end - 0.25, 650]]);
  s.automate('bass', 'gain', [[from, 1], [end - 1, 0.2]]);
  s.automate('master', 'gain', [[0, 0.8], [from, 0.75], [end - 1, 0.7], [end - 0.3, 0.55]]);
  buildUp(s, { bars: build, note: part.key.root, gain: 0.3, roll: 0.26, air: s.section.beats >= 8 ? 1 : 0.5 });
}

function writeWarmup(s: SectionWriter, part: Part): void {
  const leads = s.next?.kind === 'work';
  const build = leads ? Math.min(4, Math.floor(s.bars / 2)) : 0;
  for (let bar = 0; bar < s.bars; bar++) {
    const u = s.bars > 1 ? bar / (s.bars - 1) : 1;
    // A new layer about every eighth of the way, on a four-bar line.
    const grown = Math.floor((Math.floor(bar / 4) * 4 * 8) / Math.max(8, s.bars));
    const building = leads && bar >= s.bars - build;
    if (grown < 1) pulse(s, bar, part, 1);
    else drums(s, bar, part, { kick: !building, clap: grown >= 3 && !building, hats: grown >= 2, extra: grown >= 5, ride: false });
    if (building) pulse(s, bar, part, 0.8);
    softChords(s, bar, part, 1 - 0.4 * u);
    if (grown >= 2 && !building) bassline(s, bar, part, 0.8);
    if (grown >= 4) chordPart(s, bar, part, 0.75);
    if (grown >= 5 || (grown >= 1 && bar % 8 >= 6)) hook(s, bar, part, 0.5, false);
  }
  const end = s.section.beats / 4;
  s.automate('music', 'lowpass', [[0, 700], [end * 0.6, 5000], [end - build, 9000], ...(leads ? [[end - build + 0.1, 1500] as const, [end, 12000] as const] : [])]);
  s.automate('master', 'gain', [[0, 0.5], [end * 0.7, 0.72], [end, leads ? 0.6 : 0.8]]);
  if (leads) buildUp(s, { bars: build, note: part.key.root, gain: 0.3, roll: 0.26 });
}

function writeCooldown(s: SectionWriter, part: Part): void {
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.25, reverb: 0.3 });
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.35) drums(s, bar, part, { kick: true, clap: u < 0.2, hats: u < 0.3, extra: false, ride: false });
    else if (u < 0.8) pulse(s, bar, part, 1 - u * 0.6);
    softChords(s, bar, part, 1);
    if (u < 0.35) bassline(s, bar, part, 0.6);
    if (bar % 16 < 8) {
      for (const note of melodyBar(part.melody, bar)) {
        const pitch = fold(noteOver(part.key, note, of(part.chords, bar)), 65);
        s.at(bar, note.step, piano, { note: pitch, dur: note.length * s.step * 1.4, hard: 0.3 }, { gain: 0.3 * note.level, reverb: 0.4, echo: 0.25 });
      }
    }
  }
  const end = s.section.beats / 4;
  s.automate('music', 'lowpass', [[0, 6000], [end, 1200]]);
  s.automate('master', 'gain', [[0, 0.7], [end * 0.5, 0.55], [Math.max(end * 0.6, end - 8), 0.45], [end, 0]]);
}

export const house: Style<HouseSong> = {
  id: 'house',
  name: 'House',
  description: 'Piano, organ and disco house with a steady four-to-the-floor',
  bpm: { min: 120, ideal: 126, max: 130 },
  mix: {
    buses: {
      kick: { gain: 1 },
      drums: { gain: 1.1, drive: 0.15 },
      bass: { gain: 0.8, duck: 0.85, duckBeats: 0.4 },
      music: {
        gain: 1.1, duck: 0.62, duckBeats: 0.7,
        eq: [{ type: 'highpass', frequency: 130 }, { type: 'peak', frequency: 3300, gainDb: -2, q: 0.8 }],
      },
    },
    reverb: { seconds: 1.9, gain: 1.25 },
    glue: 0.5,
    level: -6.7,
    push: 0.3,
    eq: [{ type: 'highshelf', frequency: 5000, gainDb: 2.5 }],
  },
  song: writeSong,
  compose(s, song) {
    const { section, nextWork } = s;
    const number = section.kind === 'work' ? section.workNumber : nextWork ? nextWork.workNumber : s.workCount;
    const part = song.parts[Math.max(0, number - 1)];
    s.swing = part.swing;
    if (section.kind === 'work') writeWork(s, part);
    else if (section.kind === 'warmup') writeWarmup(s, part);
    else if (section.kind === 'cooldown') writeCooldown(s, song.parts[0]);
    else writeRest(s, part);
  },
};
