/**
 * House. The seed picks a home for the set: soulful piano house, bass house or
 * disco-tinged filter house. The music is played from riffs written by hand,
 * in semitones over the key, so chords, tunes and bass lines answer each other
 * on purpose. The home riff opens the class, returns, and lifts for the end.
 */

import {
  TAU, adsr, clamp, decay, drive, eq, fadeEnds, filter, hz, lerp, mixInto, noise, normalize, osc, shape, stack, stereo,
  type Stereo,
} from '../dsp';
import { cymbal, fm, hat, impact, kick, pad, perc, piano, pluck, riser, snare, stab, vox, type PercArgs, type Vowel } from '../instruments';
import { defineInstrument, type Instrument } from '../render';
import {
  buildUp, dropHit, fold,
  type PlayOptions, type SectionWriter, type SongContext, type Style,
} from '../style';

const of = <T,>(list: readonly T[], index: number): T => list[((index % list.length) + list.length) % list.length];

// ---------------------------------------------------------------- drums

/** Three layers: a long 50 Hz body, a knock for small speakers, a beater. */
const thump = defineInstrument<{ tone?: number; hold?: number; hard?: number }>('house.kick', (args, { sampleRate, rng }) => {
  const { tone = 50, hold = 0.09, hard = 1 } = args;
  const sound = stereo(0.42, sampleRate);
  const { left } = sound;
  let phase = 0;
  let knock = 0;
  for (let i = 0; i < left.length; i++) {
    const t = i / sampleRate;
    phase += (tone + 58 * decay(t, 0.045) + 330 * decay(t, 0.006)) / sampleRate;
    knock += (118 + 150 * decay(t, 0.012)) / sampleRate;
    left[i] = Math.sin(TAU * phase + 0.35) * decay(t - hold, 0.075) * Math.min(1, 1.1 - 0.1 * decay(t, 0.05))
      + 0.55 * Math.sin(TAU * knock) * decay(t, 0.05);
  }
  sound.right.set(left);
  drive(sound, 1.9, 0.08);
  const beater = stereo(0.05, sampleRate);
  noise(beater, rng);
  filter(beater, sampleRate, 'bandpass', 3100, 0.5);
  shape(beater, sampleRate, (t) => (decay(t, 0.0025) * 1.3 + decay(t, 0.012) * 0.16) * hard);
  beater.right.set(beater.left);
  mixInto(sound, beater);
  fadeEnds(sound, sampleRate, 0.0003, 0.06);
  return normalize(sound);
});

/** Hands over a snare, printed with the small room they were clapped in. */
const hands = defineInstrument<{ take?: number; body?: number; room?: number }>('house.clap', (args, { sampleRate, rng }) => {
  const { body = 0.5, room = 0.16 } = args;
  const sound = stereo(0.55, sampleRate);
  noise(sound, rng);
  filter(sound, sampleRate, 'highpass', 800);
  eq(sound, sampleRate, { type: 'peak', frequency: 1350, gainDb: 9, q: 1.1 }, { type: 'peak', frequency: 3600, gainDb: 3, q: 0.8 });
  filter(sound, sampleRate, 'lowpass', 10500);
  const starts = [0, 0.009 + rng() * 0.003, 0.02 + rng() * 0.004];
  shape(sound, sampleRate, (t) => {
    let level = decay(t - 0.03, 0.055) + room * decay(t - 0.03, 0.14);
    for (const start of starts) level += t < 0.03 ? decay(t - start, 0.006) * 0.9 : 0;
    return level;
  });
  const drum = stereo(0.2, sampleRate);
  osc(drum, sampleRate, 192, { wave: 'sine', bend: (t) => 1 + 0.7 * decay(t, 0.012) });
  osc(drum, sampleRate, 341, { wave: 'sine', gainLeft: 0.5, bend: (t) => 1 + 0.4 * decay(t, 0.01) });
  shape(drum, sampleRate, (t) => decay(t, 0.05));
  mixInto(sound, drum, body);
  drive(sound, 1.5);
  fadeEnds(sound, sampleRate, 0.0003, 0.08);
  return normalize(sound);
});

type Stroke = 'open' | 'mute' | 'slap';

/** A skin with its own overtones, struck three ways. */
const conga = defineInstrument<{ tone: number; stroke: Stroke; take?: number }>('house.conga', ({ tone, stroke }, { sampleRate, rng }) => {
  const long = stroke === 'open' ? 0.11 : stroke === 'mute' ? 0.03 : 0.045;
  const sound = stereo(long * 5 + 0.03, sampleRate);
  const f = tone * (stroke === 'slap' ? 1.25 : 1) * (0.99 + rng() * 0.02);
  for (const [ratio, level, tail] of [[1, 1, long], [1.51, 0.4, long * 0.5], [2.08, 0.28, long * 0.35], [2.9, 0.18, long * 0.25]]) {
    const start = rng() * 0.2;
    for (let i = 0; i < sound.left.length; i++) {
      const t = i / sampleRate;
      const y = Math.sin(TAU * (f * ratio * (t + 0.0016 * (1 - decay(t, 0.012))) + start)) * level * decay(t, tail);
      sound.left[i] += y;
      sound.right[i] += y;
    }
  }
  const skin = stereo(0.06, sampleRate);
  noise(skin, rng);
  filter(skin, sampleRate, 'bandpass', stroke === 'slap' ? 2600 : 1200, 0.7);
  shape(skin, sampleRate, (t) => decay(t, stroke === 'slap' ? 0.012 : 0.005) * (stroke === 'slap' ? 2.4 : 0.9));
  mixInto(sound, skin);
  drive(sound, 1.4);
  fadeEnds(sound, sampleRate, 0.0004, 0.02);
  return normalize(sound);
});

// ---------------------------------------------------------------- bass

type BassTone = 'round' | 'organ' | 'slap' | 'growl';

interface LowArgs { note: number; dur: number; tone: BassTone; open?: number }

/** One clean sub for the floor, and a voice above it that small speakers play. */
const low = defineInstrument<LowArgs>('house.bass', ({ note, dur, tone, open = 1 }, { sampleRate, rng }) => {
  const f = hz(note);
  const sound = stereo(dur + 0.04, sampleRate);
  if (tone === 'organ') {
    const { left } = sound;
    for (let i = 0; i < left.length; i++) {
      const t = i / sampleRate;
      const w = TAU * f * t;
      left[i] = 0.75 * Math.sin(2 * w + 1.5 * decay(t, 0.05) * Math.sin(w * 4)) + 0.5 * Math.sin(3 * w) * (0.4 + decay(t, 0.09))
        + 0.4 * Math.sin(5 * w) * decay(t, 0.06) * open + 0.24 * Math.sin(8 * w) * decay(t, 0.03) * open;
    }
    sound.right.set(left);
    drive(sound, 1.9, 0.1);
  } else {
    osc(sound, sampleRate, f, { wave: 'saw', phase: 0.4 });
    osc(sound, sampleRate, f * 1.004, { wave: tone === 'slap' ? 'saw' : 'square', phase: 0.15, gainLeft: 0.6 });
    osc(sound, sampleRate, f * 2.003, { wave: 'saw', phase: 0.7, gainLeft: tone === 'growl' ? 0.8 : 0.4 });
    if (tone === 'growl') {
      drive(sound, 2.4);
      const mouth: Stereo = { left: sound.left.slice(), right: sound.right.slice() };
      // Two formants that open and shut in one note: the "talking" part.
      const talk = (t: number): number => Math.sin(Math.PI * clamp(t / dur, 0, 1)) * open;
      const high: Stereo = { left: sound.left.slice(), right: sound.right.slice() };
      filter(mouth, sampleRate, 'bandpass', (t) => 330 + 620 * talk(t), 3.2);
      filter(high, sampleRate, 'bandpass', (t) => 900 + 1700 * talk(t), 4);
      filter(sound, sampleRate, 'lowpass', (t) => 320 + 700 * talk(t), 1.2, 4);
      mixInto(sound, mouth, 1.3);
      mixInto(sound, high, 0.9);
      drive(sound, 1.8);
      filter(sound, sampleRate, 'lowpass', 5200);
    } else {
      const slap = tone === 'slap';
      filter(sound, sampleRate, 'lowpass', (t) => (slap ? 420 : 300) + (slap ? 3400 : 1500) * open * decay(t, slap ? 0.045 : 0.085), 1.6, 4);
      if (slap) {
        const pick = stereo(0.02, sampleRate);
        noise(pick, rng, 0.5);
        filter(pick, sampleRate, 'bandpass', 2200, 0.8);
        shape(pick, sampleRate, (t) => decay(t, 0.003));
        mixInto(sound, pick);
      }
      drive(sound, 1.9, 0.08);
    }
  }
  filter(sound, sampleRate, 'highpass', 90);
  eq(sound, sampleRate, { type: 'peak', frequency: 700, gainDb: 3.5, q: 0.6 });
  sound.right.set(sound.left);
  const floor = stereo(dur + 0.04, sampleRate);
  osc(floor, sampleRate, f, { wave: 'sine' });
  osc(floor, sampleRate, f * 2, { wave: 'sine', gainLeft: 0.32 });
  drive(floor, 1.25);
  const sustain = tone === 'slap' ? 0.55 : 0.82;
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.002, 0.13, tone === 'organ' ? 0.4 : sustain, 0.035) * 0.52);
  shape(floor, sampleRate, (t) => adsr(t, dur, 0.004, 0.2, 0.86, 0.04));
  mixInto(sound, floor, 1.35);
  fadeEnds(sound, sampleRate, 0.0012, 0.008);
  return sound;
});

// ---------------------------------------------------------------- keys, strings, brass, voice

interface NotesArgs { note: number[]; dur: number; hard?: number }

/** The big house piano: strings, a warm synth body under them, tape on both. */
const keys = defineInstrument<NotesArgs>('house.keys', ({ note, dur, hard = 0.85 }, context) => {
  const { sampleRate } = context;
  const sound = stab.render({ note, dur, voices: 7, detune: 15, cutoff: 500, env: 3800 * hard, decay: 0.2, sustain: 0.4, width: 1, release: 0.12 }, context);
  mixInto(sound, piano.render({ note, dur, hard }, context), 0.65);
  eq(sound, sampleRate, { type: 'peak', frequency: 420, gainDb: 2, q: 0.7 }, { type: 'peak', frequency: 2400, gainDb: 2.5, q: 0.8 });
  drive(sound, 1.5, 0.05);
  return sound;
});

/** String section, an octave apart, each desk a little out with the others. */
const strings = defineInstrument<{ note: number[]; dur: number; attack?: number }>('house.strings', ({ note, dur, attack = 0.03 }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.16, sampleRate);
  for (const n of note) {
    const speed = 5 + rng() * 0.8;
    const bend = (t: number): number => 1 + 0.0055 * Math.min(1, t * 4) * Math.sin(TAU * speed * t);
    stack(sound, sampleRate, hz(n), rng, { voices: 5, detune: 13, width: 0.8, bend });
  }
  filter(sound, sampleRate, 'highpass', 330);
  filter(sound, sampleRate, 'lowpass', (t) => 3200 + 3600 * decay(t, 0.12), 0.7);
  eq(sound, sampleRate, { type: 'peak', frequency: 1100, gainDb: 3, q: 0.8 }, { type: 'peak', frequency: 2700, gainDb: -2, q: 1 });
  const level = 0.8 / Math.sqrt(note.length);
  shape(sound, sampleRate, (t) => level * adsr(t, dur, attack, 0.3, 0.75, 0.16));
  fadeEnds(sound, sampleRate, 0.0008, 0.01);
  return sound;
});

/** Brass section: the brightness arrives after the note, as breath does. */
const brass = defineInstrument<{ note: number[]; dur: number }>('house.brass', ({ note, dur }, { sampleRate, rng }) => {
  const sound = stereo(dur + 0.09, sampleRate);
  for (const n of note) {
    stack(sound, sampleRate, hz(n), rng, { voices: 4, detune: 10, width: 0.75, bend: (t) => 1 - 0.022 * decay(t, 0.018) });
  }
  filter(sound, sampleRate, 'lowpass', (t) => 500 + 4600 * (1 - decay(t, 0.022)) * (0.35 + 0.65 * decay(t, 0.16)), 1.1, 4);
  eq(sound, sampleRate, { type: 'peak', frequency: 1300, gainDb: 3, q: 0.9 });
  const level = 1.1 / Math.sqrt(note.length);
  shape(sound, sampleRate, (t) => level * adsr(t, dur, 0.006, 0.18, 0.6, 0.09));
  drive(sound, 1.5);
  fadeEnds(sound, sampleRate, 0.0008, 0.01);
  return sound;
});

/** Muted guitar chord: plucked strings, a few milliseconds apart. */
const guitar = defineInstrument<{ note: number[]; mute: number; up?: boolean }>('house.guitar', ({ note, mute, up }, { sampleRate, rng }) => {
  const sound = stereo(mute * 5 + 0.05, sampleRate);
  (up ? [...note].reverse() : note).forEach((n, k) => {
    const size = Math.round(sampleRate / hz(n));
    const line = Float32Array.from({ length: size }, () => rng() * 2 - 1);
    const from = Math.round(k * 0.0045 * sampleRate);
    const pan = 0.25 * (k % 2 ? 1 : -1);
    for (let i = from, at = 0; i < sound.left.length; i++, at = (at + 1) % size) {
      const y = line[at];
      line[at] = 0.496 * (y + line[(at + 1) % size]);
      sound.left[i] += y * (1 - pan);
      sound.right[i] += y * (1 + pan);
    }
  });
  shape(sound, sampleRate, (t) => decay(t - 0.01, mute));
  filter(sound, sampleRate, 'highpass', 420);
  eq(sound, sampleRate, { type: 'peak', frequency: 1900, gainDb: 6, q: 0.9 });
  filter(sound, sampleRate, 'lowpass', 6500);
  drive(sound, 1.3);
  fadeEnds(sound, sampleRate, 0.0004, 0.02);
  return normalize(sound, 0.8);
});

interface ChopArgs { note: number; dur: number; vowel: Vowel; to?: Vowel; scoop?: number; low?: boolean }

/** A sung syllable cut from a record: doubled an octave up, squeezed, clipped short. */
const chop = defineInstrument<ChopArgs>('house.chop', ({ note, dur, vowel, to, scoop = 2.5, low: deep }, context) => {
  const { sampleRate, rng } = context;
  const sound = vox.render({ note, dur, vowel, to, scoop, breath: 0.3, size: deep ? 0.84 : 1.04, release: 0.03 }, context);
  if (!deep) mixInto(sound, vox.render({ note: note + 12, dur, vowel, to, scoop: scoop * 0.6, breath: 0.1, size: 1.12, release: 0.03 }, context), 0.3);
  // The consonant the sampler kept: a puff of breath at the cut.
  const puff = stereo(0.05, sampleRate);
  noise(puff, rng);
  filter(puff, sampleRate, 'bandpass', 3400, 0.7);
  shape(puff, sampleRate, (t) => decay(t, 0.009) * 0.5);
  mixInto(sound, puff);
  filter(sound, sampleRate, 'highpass', deep ? 140 : 260);
  eq(sound, sampleRate, { type: 'peak', frequency: 1500, gainDb: 3, q: 0.8 });
  drive(sound, 1.9);
  fadeEnds(sound, sampleRate, 0.0008, 0.012);
  return normalize(sound, 0.8);
});

/** A crash played backwards. */
const swell = defineInstrument<{ dur: number }>('house.swell', ({ dur }, context) => {
  const { left, right } = cymbal.render({ decay: dur / 4, bright: 2500 }, context);
  return { left: left.slice().reverse(), right: right.slice().reverse() };
});

// ---------------------------------------------------------------- riffs

/** Chords by name: root, then tones, in semitones over the key. */
const CHORDS = {
  i: [0, 0, 3, 7], i7: [0, 0, 3, 7, 10], iv: [5, 5, 8, 0], iv7: [5, 5, 8, 0, 3], v: [7, 7, 10, 2], v7: [7, 7, 10, 2, 5],
  V: [7, 7, 11, 2], VI: [8, 8, 0, 3], VI7: [8, 8, 0, 3, 7], VII: [10, 10, 2, 5], III: [3, 3, 7, 10], III7: [3, 3, 7, 10, 2],
  IV7: [5, 5, 9, 0, 3], ii: [2, 5, 8, 0],
} as const satisfies Record<string, readonly number[]>;

type ChordName = keyof typeof CHORDS;
type Flavour = 'piano' | 'bass' | 'disco';

/**
 * Four bars. The tune is `step:semitone` words a bar, played as the top note of
 * a block chord. Hits on the last two 16ths belong to the next chord: the push
 * that makes it swing. The bass counts from each chord's root.
 */
interface Riff {
  chords: readonly ChordName[];
  tune: readonly string[];
  bass: readonly string[];
  /** Syllables that answer in the gaps: over the key as well. */
  reply: readonly string[];
}

const PIANO_RIFFS: readonly Riff[] = [
  {
    chords: ['i', 'i', 'VI', 'VII'],
    tune: ['0:7 3:7 6:10 10:12 13:10', '0:7 3:3 6:5 10:7 14:8', '3:8 6:7 8:3 11:3 14:5', '3:5 6:10 10:5 12:2 14:7'],
    bass: ['0:0 3:0 6:12 10:0 11:0 14:7', '0:0 3:0 6:12 7:10 10:7 14:8', '0:0 3:0 6:12 10:0 11:0 14:2', '0:0 3:0 6:7 10:0 12:-3 14:-10'],
    reply: ['', '8:12 11:10', '', '8:14 9:14 13:12'],
  },
  {
    chords: ['VI', 'VII', 'i', 'i'],
    tune: ['0:12 2:12 5:10 8:8 11:7', '0:10 2:10 5:8 8:5 11:2', '0:3 3:5 6:7 10:12 12:10 14:7', '3:7 6:7 8:10 11:14 14:15'],
    bass: ['0:0 2:0 5:12 8:0 11:7 14:0', '0:0 2:0 5:12 8:0 11:7 14:2', '0:0 3:0 6:12 8:0 11:10 14:7', '0:0 3:0 6:12 10:10 12:7 14:3'],
    reply: ['13:15', '13:14 15:12', '', '1:12 4:10'],
  },
  {
    chords: ['iv7', 'v7', 'i7', 'i7'],
    tune: ['2:8 5:8 8:12 11:8 14:10', '2:10 5:10 8:14 11:10 14:7', '2:7 5:7 8:3 11:5 14:7', '3:10 6:7 10:5 12:3 14:8'],
    bass: ['0:0 3:12 6:0 8:0 10:12 14:2', '0:0 3:12 6:0 8:0 10:12 14:5', '0:0 3:12 6:0 8:0 10:7 11:10 14:12', '0:0 3:12 6:10 8:7 10:5 12:3 14:5'],
    reply: ['', '', '10:15 12:14', '0:12 8:15'],
  },
  {
    chords: ['VI7', 'III', 'VII', 'iv'],
    tune: ['0:15 3:12 6:8 10:12 14:10', '3:10 6:7 10:10 12:10 14:14', '3:14 6:10 10:5 13:7', '0:8 3:8 6:12 10:15 14:12'],
    bass: ['0:0 3:0 6:12 8:0 10:7 14:-5', '0:0 3:0 6:12 8:0 10:7 14:7', '0:0 3:0 6:12 8:0 10:7 14:-5', '0:0 3:0 6:12 8:0 10:3 12:5 14:3'],
    reply: ['', '0:19 1:19', '8:17', '12:19 13:17'],
  },
];

const DISCO_RIFFS: readonly Riff[] = [
  {
    chords: ['i7', 'IV7', 'VI7', 'V'],
    tune: ['0:7 3:10 6:12 10:10 12:7', '0:9 3:9 6:12 10:9 14:7', '3:7 6:8 8:12 11:15 14:14', '3:14 6:11 10:7 12:8 14:10'],
    bass: ['0:0 2:12 4:0 6:12 7:10 10:7 11:10 14:12', '0:0 2:12 4:0 6:12 7:10 10:7 11:4 14:0', '0:0 2:12 4:0 6:12 8:0 10:7 12:12 14:-1', '0:0 2:12 4:0 6:12 8:0 10:7 12:3 14:4'],
    reply: ['14:15', '', '0:12 1:12', '0:11'],
  },
  {
    chords: ['VI7', 'v7', 'iv7', 'v7'],
    tune: ['0:12 3:12 4:10 6:12 10:15 12:12', '0:10 3:10 4:7 6:10 10:14 12:10', '0:8 3:8 4:7 6:8 10:12 12:15', '0:14 3:10 6:7 8:10 10:12 14:12'],
    bass: ['0:0 3:12 4:0 6:12 8:0 10:7 11:10 12:12 14:-1', '0:0 3:12 4:0 6:12 8:0 10:7 11:10 12:12 14:-2', '0:0 3:12 4:0 6:12 8:0 10:7 11:10 12:12 14:2', '0:0 3:12 4:0 6:12 8:0 10:3 12:5 14:1'],
    reply: ['', '', '', '4:19 5:19 12:17'],
  },
  {
    chords: ['i7', 'VII', 'III7', 'VI7'],
    tune: ['0:3 2:5 3:7 8:10 11:7', '0:5 2:7 3:10 8:14 11:10', '0:7 2:8 3:10 8:15 11:14', '0:12 3:10 6:8 8:7 10:8 12:10'],
    bass: ['0:0 2:0 3:12 6:0 8:0 10:12 11:10 14:-2', '0:0 2:0 3:12 6:0 8:0 10:12 11:7 14:5', '0:0 2:0 3:12 6:0 8:0 10:12 11:7 14:5', '0:0 2:0 3:12 6:0 8:0 10:7 12:5 14:4'],
    reply: ['5:12 6:12', '', '5:15 6:15', '14:14'],
  },
];

/** Here the bass is the tune, in semitones over the key; `reply` finishes its sentence. */
const BASS_RIFFS: readonly Riff[] = [
  {
    chords: ['i', 'i', 'i', 'VI'],
    tune: ['', '10:12 13:10', '', '8:15 11:12 14:10'],
    bass: ['0:0 3:0 6:12 8:0 10:3 11:5 14:3', '0:0 3:0 6:10 7:7', '0:0 3:0 6:12 8:0 10:3 11:5 14:7', '0:8 3:8 6:7'],
    reply: ['', '8:12 10:12 11:15 14:12', '', '8:12 10:15 11:12 13:10 14:7'],
  },
  {
    chords: ['i', 'i', 'iv', 'VII'],
    tune: ['12:12 14:12', '', '12:12 14:12', ''],
    bass: ['0:0 2:0 5:12 7:0 8:10', '0:0 2:0 5:7 7:3 10:5 11:3 14:-2', '0:5 2:5 5:17 7:5 8:15', '0:10 2:10 5:8 7:7 10:5 11:3 14:-2'],
    reply: ['10:7 12:10 13:7 15:12', '', '10:8 12:12 13:8 15:15', ''],
  },
  {
    chords: ['i', 'VI', 'i', 'v'],
    tune: ['', '8:15 11:15 14:14', '', '8:14 11:10 14:7'],
    bass: ['0:0 3:0 4:12 6:0 7:3 10:0 11:0 14:7', '0:8 3:8 4:7', '0:0 3:0 4:12 6:0 7:3 10:0 11:10 14:12', '0:7 3:7 4:10'],
    reply: ['', '6:12 8:15 11:12 12:12 14:10', '', '6:10 8:14 11:10 12:10 14:7'],
  },
];

interface Hit { step: number; value: number; /** 16ths until the next hit. */ gap: number }

const parsed = new Map<string, Hit[]>();
function hits(text: string): Hit[] {
  const known = parsed.get(text);
  if (known) return known;
  const pairs = text.split(' ').filter(Boolean).map((word) => word.split(':').map(Number));
  const list = pairs.map(([step, value], i) => ({ step, value, gap: (pairs[i + 1]?.[0] ?? 16) - step }));
  parsed.set(text, list);
  return list;
}

/** A block chord under `top`: chord tones close below it, then the octave. */
function block(tonic: number, name: ChordName, top: number, size = 2): number[] {
  const tones = CHORDS[name].slice(1);
  const notes = [tonic + top];
  for (let below = top - 3; below > top - 12 && notes.length <= size; below--) {
    if (tones.some((tone) => (below - tone) % 12 === 0)) notes.unshift(tonic + below);
  }
  return [tonic + top - 12, ...notes];
}

/** The chord in the middle of the keyboard, for pads and comping. */
const spread = (tonic: number, name: ChordName, from = 55): number[] =>
  [...new Set(CHORDS[name].slice(1).map((tone) => fold(tonic + tone, from)))].sort((a, b) => a - b);

// ---------------------------------------------------------------- the song

/** The music of one work section. Rests borrow it from the section ahead. */
interface Part {
  flavour: Flavour;
  tonic: number;
  riff: Riff;
  /** The other riff of the section, for the middle of long ones. */
  second: Riff;
  isHome: boolean;
  isFinale: boolean;
  /** Which of the grooves, bass tones and vowels to use. */
  variant: number;
  swing: number;
  vowels: [Vowel, Vowel];
}

interface HouseSong { parts: Part[] }

function writeSong({ rng, workCount }: SongContext): HouseSong {
  const home = rng.pick<Flavour>(['piano', 'piano', 'disco', 'bass']);
  const guests = rng.shuffle((['piano', 'bass', 'disco'] as const).filter((flavour) => flavour !== home));
  const key = rng.fork('key').int(60, 66);
  const shelves: Record<Flavour, Riff[]> = { piano: rng.fork('piano').shuffle(PIANO_RIFFS), bass: rng.fork('bass').shuffle(BASS_RIFFS), disco: rng.fork('disco').shuffle(DISCO_RIFFS) };
  const feel = rng.int(0, 2);
  const swings: Record<Flavour, number> = { piano: rng.range(0.16, 0.24), bass: rng.range(0.1, 0.2), disco: rng.range(0.1, 0.17) };
  const parts = Array.from({ length: Math.max(1, workCount) }, (_, i): Part => {
    const isFinale = i === workCount - 1 && workCount > 1;
    const isHome = i % 3 === 0 || isFinale;
    const flavour = isHome ? home : of(guests, Math.floor(i / 3) + (i % 3));
    const shelf = shelves[flavour];
    const turn = isHome ? 0 : Math.floor(i / 3);
    return {
      flavour,
      // Guests sit a fourth up or on the same root, and the finale lifts a tone.
      tonic: key + (isFinale ? 2 : isHome ? 0 : of([5, 0, -2], i) - (key > 61 && i % 3 === 0 ? 12 : 0)),
      riff: of(shelf, turn),
      second: of(shelf, turn + 1),
      isHome,
      isFinale,
      variant: feel + i,
      swing: swings[flavour],
      vowels: of<[Vowel, Vowel]>([['a', 'o'], ['e', 'a'], ['o', 'a'], ['a', 'e'], ['u', 'a']], feel + i),
    };
  });
  return { parts };
}

// ---------------------------------------------------------------- groove

interface Feel extends PlayOptions { /** Milliseconds behind the beat, and how loosely. */ late?: number; loose?: number }

/** A pattern as a player would do it: nothing twice at the same time or weight. */
function played<Args extends object>(
  s: SectionWriter, bar: number, pattern: string, instrument: Instrument<Args>, args: Args | ((step: number, level: number) => Args), feel: Feel,
): void {
  const { late = 0, loose = 4, gain = 1, ...options } = feel;
  for (let step = 0; step < 16; step++) {
    const mark = pattern[(bar * 16 + step) % pattern.length];
    if (mark === '.') continue;
    const level = Number(mark) / 9;
    const drift = bar === 0 && step === 0 ? 0 : Math.max(-0.002, (late + (s.rng() - 0.35) * loose) / 1000);
    s.play(instrument, typeof args === 'function' ? args(step, level) : args, s.time(bar, step) + drift, {
      ...options, gain: gain * level * (0.9 + s.rng() * 0.2),
    });
  }
}

const CLOSED: Record<Flavour, readonly string[]> = {
  piano: ['7.257.267.257.36', '5.3.5.345.3.5.36', '7325732573257346'],
  bass: ['..5...5...5...53', '.4.3.4.35.3.4.35', '5.35..355.35.353'],
  disco: ['7352735273527354', '8.368.368.368.46', '7.547.547.547.55'],
};
const SHAKERS = ['7364736473647365', '5274527452745276', '8353735383537354'];
/** Tumbao and two cousins: `o` open low, `h` open high, `s` slap, `m` mute. */
const CONGAS = ['m.msm.hhm.msm.oo', '..hm.shm..hm.soo', 'h.mh.sm.h.mhosm.'];

interface Layers {
  kick?: boolean;
  clap?: boolean;
  hats?: boolean;
  shaker?: boolean;
  congas?: boolean;
  ride?: boolean;
  /** First 16th from which the kick and clap are silent, for turnarounds. */
  stop?: number;
}

function drums(s: SectionWriter, bar: number, part: Part, on: Layers): void {
  const { flavour, variant } = part;
  const stop = on.stop ?? 16;
  if (on.kick) {
    const tone = flavour === 'bass' ? 51 : flavour === 'disco' ? 57 : 54;
    for (let step = 0; step < stop; step += 4) s.at(bar, step, thump, { tone, hard: flavour === 'piano' ? 0.8 : 1 }, { bus: 'kick', gain: 1, duck: 1 });
    if (flavour === 'bass' && bar % 4 === 3 && stop > 14) s.at(bar, 14, thump, { tone, hold: 0.03 }, { bus: 'kick', gain: 0.6, duck: 0.7 });
  }
  if (on.clap) {
    for (const step of [4, 12]) if (step < stop) s.at(bar, step, hands, { take: (bar + step) % 3, body: flavour === 'disco' ? 0.7 : 0.45 }, { bus: 'drums', gain: 0.62, reverb: 0.16 });
    // Ghosts between the backbeats, a drummer's left hand.
    played(s, bar, bar % 2 ? '.......3.2.....4' : '.......2........', snare, { decay: 0.035, bright: 1500 }, { bus: 'drums', gain: 0.3, reverb: 0.1, late: 4 });
    if (flavour === 'bass') played(s, bar, of(['...6..6....6..5.', '..6..6....6..6..', '...6..5...6.6...'], variant), perc, { kind: 'rim' }, { bus: 'drums', gain: 0.2, pan: 0.3, reverb: 0.22, echo: 0.08 });
  }
  if (on.hats) {
    played(s, bar, of(CLOSED[flavour], variant), hat, (step, level) => ({ decay: level > 0.6 ? 0.028 : 0.018, bright: level > 0.6 ? 7200 : 8200, take: (bar * 5 + step) % 4 }), { bus: 'drums', gain: 0.27, pan: 0.14, loose: 5 });
    played(s, bar, '..9...9...9...9.', hat, { decay: flavour === 'disco' ? 0.1 : 0.075, metal: 0.4, bright: 6600, take: bar % 2 }, { bus: 'drums', gain: 0.42, pan: -0.06, loose: 2, reverb: 0.05 });
  }
  if (on.shaker) played(s, bar, of(SHAKERS, variant), perc, (step, level): PercArgs => ({ kind: 'shaker', take: (bar + step) % 3, decay: level > 0.6 ? 0.04 : 0.024 }), { bus: 'drums', gain: 0.22, pan: -0.35, late: 3, loose: 6 });
  if (on.congas) {
    const line = of(CONGAS, variant);
    for (let step = 0; step < 16; step++) {
      // Every other bar one stroke moves, so the loop never sits still.
      const mark = bar % 2 && step === 6 ? 'h' : line[step];
      if (mark === '.') continue;
      const stroke: Stroke = mark === 's' ? 'slap' : mark === 'm' ? 'mute' : 'open';
      s.play(conga, { tone: mark === 'o' ? 196 : 262, stroke, take: (bar + step) % 2 }, s.time(bar, step) + (3 + s.rng() * 6) / 1000, {
        bus: 'drums', gain: (stroke === 'mute' ? 0.09 : 0.16) * (0.85 + s.rng() * 0.3), pan: mark === 'o' ? 0.42 : 0.28, reverb: 0.16,
      });
    }
    played(s, bar, flavour === 'disco' ? '6.4.8.4.6.4.8.46' : '....8.......8..3', perc, { kind: 'tambourine', take: bar % 2 }, { bus: 'drums', gain: 0.16, pan: 0.45, late: 4 });
  }
  if (on.ride) played(s, bar, flavour === 'disco' ? '9.5.8.5.9.5.8.54' : '5.9.5.9.5.9.5.93', cymbal, { decay: 0.28, ping: 0.75, bright: 4600 }, { bus: 'drums', gain: 0.17, pan: 0.24, loose: 3 });
}

/** The last beats of a phrase, four ways. */
function fill(s: SectionWriter, bar: number, kind: number): void {
  const wet = { bus: 'drums' as const, reverb: 0.2 };
  if (kind % 4 === 0) played(s, bar, '........4.6.6789', snare, { decay: 0.07, tone: 200 }, { ...wet, gain: 0.5 });
  else if (kind % 4 === 1) {
    for (const [step, tone, stroke] of [[8, 330, 'slap'], [9, 330, 'open'], [10, 262, 'open'], [12, 262, 'slap'], [13, 196, 'open'], [14, 196, 'open'], [15, 165, 'open']] as const) {
      s.at(bar, step, conga, { tone, stroke }, { ...wet, gain: 0.5, pan: (tone - 240) / 200 });
    }
  } else if (kind % 4 === 2) played(s, bar, '.........5..7.89', hands, { take: 1 }, { ...wet, gain: 0.45 });
  else s.at(bar, 12, snare, { decay: 0.16, tone: 170 }, { ...wet, gain: 0.5, reverb: 0.6, echo: 0.35 });
  s.endAt(swell, { dur: s.bar }, s.time(bar + 1), { bus: 'fx', gain: 0.24, ring: true });
}

// ---------------------------------------------------------------- the band

const rootOf = (part: Part, name: ChordName): number => fold(part.tonic + CHORDS[name][0], 28);

/** The line people hum: over chord roots, or over the key in bass house. */
function bassline(s: SectionWriter, bar: number, part: Part, riff: Riff, level = 1, plain = false): void {
  const { flavour, variant } = part;
  const own = flavour === 'bass';
  const base = own ? fold(part.tonic, 29) : rootOf(part, of(riff.chords, bar));
  const tone: BassTone = own ? 'growl' : flavour === 'disco' ? 'slap' : variant % 2 ? 'organ' : 'round';
  for (const { step, value, gap } of hits(of(riff.bass, bar))) {
    if (plain && step % 8 !== 0 && value !== 0) continue;
    // Jumps of an octave stay short; the notes on the root carry the weight.
    const long = value >= 10 ? 1 : Math.min(gap, own ? 2.6 : 2.2);
    // The low octave of a phrase must stay where speakers can still play it.
    const pitch = base + value < 27 ? base + value + 12 : base + value;
    s.at(bar, step, low, {
      note: pitch, dur: s.step * long * 0.92, tone, open: own ? of([0.45, 1, 0.7, 0.2], step + bar) : value >= 10 ? 1.3 : 1,
    }, { bus: 'bass', gain: 0.66 * level * (value >= 12 ? 0.85 : 1) });
  }
}

/** The riff itself, on the instruments of the flavour. */
function hook(s: SectionWriter, bar: number, part: Part, riff: Riff, level: number, big: boolean): void {
  const { flavour, tonic } = part;
  for (const { step, value, gap } of hits(of(riff.tune, bar))) {
    const name = of(riff.chords, step >= 14 ? bar + 1 : bar);
    const accent = (step % 4 === 0 ? 0.92 : 1) * (0.95 + s.rng() * 0.1);
    const gain = level * accent;
    const late = bar === 0 && step === 0 ? 0 : s.rng() * 0.006;
    const time = s.time(bar, step) + late;
    // A bright, wide synth on the tune itself, so the hook leads the chords.
    const shine = (much: number): void => {
      const dur = s.step * Math.min(gap, 3.5) * 0.85;
      s.play(pluck, { note: tonic + value, dur, cutoff: 1300, env: 4200, under: 0.5, detune: 18, width: 1 }, time, { gain: much * gain, reverb: 0.2, echo: 0.22 });
      if (big) s.play(pluck, { note: tonic + value + 12, dur, cutoff: 1500, env: 3800, detune: 20, width: 1 }, time, { gain: 0.6 * much * gain, reverb: 0.2, echo: 0.22 });
    };
    if (flavour === 'piano') {
      s.play(keys, { note: block(tonic, name, value), dur: s.step * Math.min(gap, 3) * 0.86 }, time, { gain: 0.62 * gain, reverb: 0.17 });
      shine(0.34);
    } else if (flavour === 'disco') {
      const top = tonic + value;
      s.play(strings, { note: [top, top + 12], dur: s.step * Math.min(gap, 4) * 0.92 }, time, { gain: 0.42 * gain, reverb: 0.26, echo: 0.08 });
      shine(0.3);
      if (big || gap >= 3) s.play(brass, { note: block(tonic, name, value).slice(1), dur: s.step * 1.5 }, time, { gain: (big ? 0.44 : 0.3) * gain, reverb: 0.2 });
    } else {
      s.play(stab, { note: block(tonic, name, value), dur: s.step * 1.2, wave: 'square', voices: 4, detune: 16, cutoff: 700, env: 4200, decay: 0.07, drive: 2 }, time, { gain: 0.42 * gain, reverb: 0.25, echo: 0.2 });
      shine(0.26);
      if (big) s.play(keys, { note: block(tonic, name, value), dur: s.step * 1.4, hard: 1 }, time, { gain: 0.34 * gain, reverb: 0.2 });
    }
  }
}

/** What moves under the riff: pad, comping, guitar. */
function comp(s: SectionWriter, bar: number, part: Part, riff: Riff, level: number): void {
  const { flavour, tonic, variant } = part;
  const name = of(riff.chords, bar);
  const notes = spread(tonic, name);
  s.at(bar, 0, pad, { note: notes, dur: s.bar, voices: 4, cutoff: 1300, cutoffEnd: 2300, attack: 0.02 }, { gain: (flavour === 'bass' ? 0.16 : 0.24) * level, reverb: 0.25 });
  if (flavour === 'disco') {
    const chord = spread(tonic, name, 60);
    for (const { step, value } of hits(of(['0:1 3:0 4:1 6:0 7:1 10:0 11:0 12:1 14:0', '2:1 3:0 5:1 6:0 8:0 10:1 11:0 13:1 14:0'], variant + (bar >> 2)))) {
      s.play(guitar, { note: chord, mute: value ? 0.055 : 0.022, up: step % 2 === 1 }, s.time(bar, step) + s.rng() * 0.004, { gain: (value ? 0.27 : 0.16) * level, pan: -0.5, reverb: 0.1 });
    }
    played(s, bar, of(['7..6..7...6..7..', '..7..7....7..6..'], variant), fm, { note: notes, dur: s.step * 1.8, index: 1.7, decay: 0.3 }, { gain: 0.26 * level, pan: 0.3, reverb: 0.18 });
  } else if (flavour === 'piano') {
    played(s, bar, of(['..6..7....6..7..', '.....6..7....6..', '..7...7...7...75'], variant), fm, { note: notes, dur: s.step * 1.6, index: 2, indexDecay: 0.05, decay: 0.28 }, { gain: 0.3 * level, pan: -0.3, reverb: 0.22, echo: 0.1 });
  }
}

/** Voices that finish the sentence. */
function voices(s: SectionWriter, bar: number, part: Part, riff: Riff, level: number, wet = 0): void {
  const [vowel, to] = part.vowels;
  hits(of(riff.reply, bar)).forEach(({ step, value, gap }, i) => {
    const note = fold(part.tonic + value, 60);
    s.at(bar, step, chop, { note, dur: s.step * Math.min(gap, 2.6) * 0.85, vowel: i % 2 ? to : vowel, to: i % 2 ? vowel : to, scoop: i % 3 === 0 ? 2.5 : 1 }, {
      gain: 0.36 * level, pan: i % 2 ? 0.22 : -0.22, reverb: 0.2 + wet * 0.4, echo: 0.22 + wet * 0.3,
    });
  });
}

/** One low word at the top of a phrase, the thing a crowd shouts back. */
function shout(s: SectionWriter, bar: number, part: Part, level: number): void {
  const [vowel, to] = part.vowels;
  for (const [step, up] of [[2, 0], [3, 0], [6, 3]] as const) {
    s.at(bar, step, chop, { note: fold(part.tonic, 53) + up, dur: s.step * (step === 6 ? 2.4 : 0.8), vowel, to, scoop: 1, low: true }, { gain: 0.34 * level, reverb: 0.2, echo: step === 6 ? 0.4 : 0.05 });
  }
}

// ---------------------------------------------------------------- work

/**
 * Four bars with a job. `hit` states the riff, `lift` adds hands and voices,
 * `talk` lets bass and riff take turns, `drop` takes the floor away and brings
 * it back, `peak` is everything.
 */
type Role = 'hit' | 'lift' | 'talk' | 'drop' | 'peak';

function plan(bars: number): Role[] {
  const count = Math.max(1, Math.round(bars / 4 - 0.2));
  const short: Role[][] = [['hit'], ['hit', 'peak'], ['hit', 'lift', 'peak'], ['hit', 'lift', 'drop', 'peak'], ['hit', 'lift', 'talk', 'drop', 'peak']];
  if (count <= short.length) return short[count - 1];
  const cycle: Role[] = ['hit', 'lift', 'talk', 'lift', 'drop', 'peak', 'peak', 'talk'];
  const end: Role[] = ['lift', 'drop', 'peak', 'peak'];
  return [...Array.from({ length: count - end.length }, (_, i) => of(cycle, i)), ...end];
}

function writeWork(s: SectionWriter, part: Part): void {
  const roles = plan(s.bars);
  const { isFinale, flavour } = part;
  dropHit(s, isFinale ? 1.4 : 1.15);
  s.echo({ beats: 0.75, feedback: 0.36 });
  roles.forEach((role, index) => {
    const first = index * 4;
    const isLast = index === roles.length - 1;
    const bars = isLast ? s.bars - first : 4;
    // The other riff takes over in the middle third of a long section.
    const riff = roles.length > 8 && index % 12 >= 6 && index < roles.length - 4 ? part.second : part.riff;
    if (index > 0 && role !== 'drop') s.at(first, 0, cymbal, { decay: 0.6 }, { bus: 'fx', gain: role === 'peak' ? 0.36 : 0.2, reverb: 0.12 });
    if (role === 'peak') s.at(first, 0, impact, {}, { bus: 'fx', gain: 0.34 });
    for (let at = 0; at < bars; at++) {
      const bar = first + at;
      const last = at === bars - 1;
      const peak = role === 'peak';
      // A short section still gets its hole: half a bar before the peak.
      const hole = last && !isLast && (roles[index + 1] === 'peak' || index % 2 === 1);
      if (role === 'drop') {
        const back = at >= 2;
        drums(s, bar, part, { kick: back, clap: true, hats: true, shaker: true, congas: true, stop: last ? 12 : 16 });
        hook(s, bar, part, riff, 0.9, false);
        comp(s, bar, part, riff, 0.9);
        if (at === 0) shout(s, bar, part, 1.1);
        else voices(s, bar, part, riff, 1, 0.8);
        if (back) bassline(s, bar, part, riff);
        if (last) fill(s, bar, index);
        continue;
      }
      drums(s, bar, part, {
        kick: true, clap: true, hats: true, shaker: index > 0 || isFinale, congas: index > 0, ride: peak || isFinale || (role === 'lift' && at >= 2),
        stop: hole ? 12 : last && isLast ? 12 : 16,
      });
      bassline(s, bar, part, riff);
      // In `talk` the riff leaves every second pair of bars to the bass.
      const quiet = role === 'talk' && at % 4 >= 2;
      if (!quiet) hook(s, bar, part, riff, 1, peak || isFinale);
      comp(s, bar, part, riff, quiet ? 1.2 : 1);
      if (role !== 'hit' || flavour === 'bass') voices(s, bar, part, riff, peak ? 1 : 0.9);
      if (quiet && at % 4 === 2) shout(s, bar, part, 1);
      if (peak && flavour !== 'disco') {
        const name = of(riff.chords, bar);
        s.at(bar, 0, strings, { note: spread(part.tonic, name, 67), dur: s.bar * 0.96, attack: 0.05 }, { gain: (isFinale ? 0.36 : 0.26), reverb: 0.3 });
      }
      if (last && !isLast) fill(s, bar, index + part.variant);
      // The ending: everyone plays the last pickup together.
      if (last && isLast && s.isFullBar(bar)) fill(s, bar, 0);
    }
    if (role === 'drop') {
      // Shut the filter, then let the whole band climb out of it.
      s.automate('music', 'lowpass', [[first - 0.01, 18000], [first, 1500], [first + 1.95, 6000], [first + 2, 18000]]);
      s.automate('drums', 'highpass', [[first, 260], [first + 1.99, 260], [first + 2, 20]]);
      s.endAt(riser, { dur: 2 * s.bar }, s.time(first + 2), { gain: 0.3 });
      s.at(first + 2, 0, impact, {}, { bus: 'fx', gain: 0.4 });
      s.at(first + 2, 0, cymbal, { decay: 0.6 }, { bus: 'fx', gain: 0.3, reverb: 0.12 });
    } else if (flavour === 'disco' && role === 'talk') {
      s.automate('music', 'lowpass', [[first - 0.01, 18000], [first, 900], [first + 3.8, 18000]]);
    }
    if (!isLast && roles[index + 1] !== role) s.automate('bass', 'gain', [[first + 3.74, 1], [first + 3.75, 0], [first + 3.99, 0], [first + 4, 1]]);
  });
}

// ---------------------------------------------------------------- rests and edges

/** The riff as one lonely player would have it, far away in a big room. */
function alone(s: SectionWriter, bar: number, at: number, part: Part, level: number): void {
  const { flavour, tonic, riff } = part;
  const name = of(riff.chords, at);
  s.at(bar, 0, pad, { note: spread(tonic, name), dur: s.bar, voices: 5, cutoff: 900, cutoffEnd: 1500 }, { gain: 0.26 * level, reverb: 0.5 });
  if (flavour === 'bass') {
    voices(s, bar, part, { ...riff, reply: [riff.reply[1], riff.reply[3], riff.reply[1], riff.reply[3]].map((text) => text || '6:12 9:10') }, 0.8 * level, 1);
    return;
  }
  for (const { step, value, gap } of hits(of(riff.tune, at))) {
    const next = of(riff.chords, step >= 14 ? at + 1 : at);
    if (flavour === 'piano') s.at(bar, step, piano, { note: block(tonic, next, value, 1), dur: s.step * gap * 1.1, hard: 0.35 }, { gain: 0.36 * level, reverb: 0.45, echo: 0.2 });
    else s.at(bar, step, strings, { note: [tonic + value], dur: s.step * gap * 0.95, attack: 0.05 }, { gain: 0.34 * level, reverb: 0.5, echo: 0.2 });
  }
}

/** A riff started some bars in. */
const turned = (riff: Riff, by: number): Riff => ({
  ...riff, chords: riff.chords.map((_, i) => of(riff.chords, i + by)), bass: riff.bass.map((_, i) => of(riff.bass, i + by)),
});

/** The beat from the next room. */
function distant(s: SectionWriter, bar: number, level: number): void {
  s.pattern(bar, 'x...x...x...x...', kick, { lowpass: 150, click: 0 }, { gain: 0.36 * level, human: 0, duck: 0.6 });
}

function writeRest(s: SectionWriter, part: Part): void {
  const total = s.section.beats / 4;
  const build = Math.min(s.bars >= 16 ? 8 : 4, Math.max(2, Math.ceil(s.bars / 2)));
  const from = total - build;
  s.play(cymbal, { decay: 0.9 }, s.start, { bus: 'fx', gain: 0.22, reverb: 0.4 });
  for (let bar = 0; bar < s.bars; bar++) {
    // Count chords back from the drop, so the last one always leads into it.
    const at = bar - s.bars + 400;
    const u = clamp((bar - from) / build, 0, 1);
    const building = bar >= from;
    alone(s, bar, at, part, building ? 0.85 : 1);
    if (bar >= 2) played(s, bar, of(SHAKERS, part.variant), perc, (step): PercArgs => ({ kind: 'shaker', take: step % 3 }), { bus: 'drums', gain: 0.07 + 0.08 * u, pan: -0.3, late: 3 });
    if (!building && bar >= 1) distant(s, bar, 1);
    if (building && bar < s.bars - 1) {
      distant(s, bar, 1.2);
      if (part.flavour !== 'bass') bassline(s, bar, part, turned(part.riff, at - bar), 0.3, true);
      played(s, bar, '..5...6...5...6.', stab, { note: spread(part.tonic, of(part.riff.chords, at), 60), dur: s.step, cutoff: 500 + Math.round(u * 5) * 350, env: 1600 }, { gain: lerp(0.12, 0.26, u), reverb: 0.25 });
      if (bar === s.bars - 2) shout(s, bar, part, 0.6);
    }
  }
  s.automate('music', 'lowpass', [[0, 7000], [Math.max(0.5, from), 2400], [total - 0.5, 14000]]);
  // Take the floor away: what is missing here is what the drop gives back.
  s.automate('music', 'highpass', [[from, 60], [total - 0.25, 600]]);
  s.automate('bass', 'gain', [[from, 1], [Math.max(from, total - 1.5), 0]]);
  s.automate('master', 'gain', [[0, 0.72], [from, 0.64], [total - 1.2, 0.5], [total - 0.3, 0.34]]);
  buildUp(s, {
    bars: build, note: part.tonic - 12, gain: 0.26, roll: 0.3, rollWith: hands as Instrument, rollArgs: { take: 0, room: 0.05 },
    air: s.section.beats >= 8 ? 1 : 0.5,
  });
}

function writeWarmup(s: SectionWriter, part: Part): void {
  const leads = s.next?.kind === 'work';
  const total = s.section.beats / 4;
  const build = leads ? Math.min(4, Math.max(1, Math.floor(s.bars / 3))) : 0;
  for (let bar = 0; bar < s.bars; bar++) {
    // A new player joins about every eighth of the way, on a two-bar line.
    const grown = Math.floor((Math.floor(bar / 2) * 2 * 8) / Math.max(8, s.bars - build));
    const building = bar >= s.bars - build;
    if (building) {
      if (bar < s.bars - 1) distant(s, bar, 1.2);
      alone(s, bar, bar - s.bars + 400, part, 1);
      continue;
    }
    drums(s, bar, part, { kick: grown >= 1, clap: grown >= 4, hats: grown >= 3, shaker: true, congas: grown >= 2 });
    if (grown < 1) distant(s, bar, 1);
    comp(s, bar, part, part.riff, 0.9);
    if (grown >= 2) bassline(s, bar, part, part.riff, 0.8, grown < 4);
    if (grown >= 5 || bar % 4 >= 2) voices(s, bar, part, part.riff, 0.6, 0.6);
    if (grown >= 5) hook(s, bar, part, part.riff, 0.5, false);
  }
  s.automate('music', 'lowpass', [[0, 900], [Math.max(1, total - build), 6000], ...(leads ? [[total - build + 0.1, 1800] as const, [total, 12000] as const] : [])]);
  s.automate('master', 'gain', [[0, 0.55], [total * 0.7, 0.72], [total - 0.3, leads ? 0.38 : 0.8]]);
  if (leads) buildUp(s, { bars: build, note: part.tonic - 12, gain: 0.26, roll: 0.3, rollWith: hands as Instrument, rollArgs: { take: 0, room: 0.05 } });
}

function writeCooldown(s: SectionWriter, part: Part): void {
  const total = s.section.beats / 4;
  s.play(cymbal, { decay: 1.1 }, s.start, { bus: 'fx', gain: 0.25, reverb: 0.4 });
  for (let bar = 0; bar < s.bars; bar++) {
    const u = bar / s.bars;
    if (u < 0.35) {
      drums(s, bar, part, { kick: true, clap: u < 0.2, shaker: true, congas: true });
      bassline(s, bar, part, part.riff, 0.6, u > 0.2);
    } else if (u < 0.75) distant(s, bar, 1 - u * 0.6);
    comp(s, bar, part, part.riff, 0.7 - 0.5 * u);
    if (bar % 8 < 4 || part.flavour === 'bass') alone(s, bar, bar, part, 1 - 0.3 * u);
  }
  s.automate('music', 'lowpass', [[0, 6000], [total, 1200]]);
  s.automate('master', 'gain', [[0, 0.7], [total * 0.5, 0.55], [Math.max(total * 0.6, total - 8), 0.45], [total, 0]]);
}

export const house: Style<HouseSong> = {
  id: 'house',
  name: 'House',
  description: 'Soulful piano, bass house and filtered disco, four to the floor',
  bpm: { min: 121, ideal: 125, max: 129 },
  mix: {
    buses: {
      kick: { gain: 1.15 },
      drums: { gain: 1.6, duck: 0.15, drive: 0.12 },
      bass: { gain: 0.9, duck: 0.88, duckBeats: 0.42, eq: [{ type: 'peak', frequency: 250, gainDb: -5, q: 0.7 }] },
      music: { gain: 0.62, duck: 0.6, duckBeats: 0.62, eq: [{ type: 'highpass', frequency: 215 }, { type: 'peak', frequency: 280, gainDb: -3, q: 0.8 }] },
    },
    reverb: { seconds: 1.5, damp: 5600, size: 0.8, gain: 1.15 },
    echo: { beats: 0.75, feedback: 0.36, lowCut: 500, highCut: 4200 },
    glue: 0.7,
    push: 1.2,
    eq: [{ type: 'highshelf', frequency: 4000, gainDb: 2 }],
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
