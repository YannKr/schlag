/**
 * Ready-made sounds. Every one is an `Instrument` whose arguments all have
 * defaults, so `play(kick, {})` works and each parameter bends it from there.
 *
 * Levels: drums peak near 1. Pitched sounds peak around 0.5 to 1 per note,
 * and chords are scaled so a chord is about as loud as a single note.
 */

import {
  TAU, adsr, clamp, decay, drive, eq, fadeEnds, filter, hz, lerp, mixInto, noise, normalize, osc, shape, stack, stereo,
  type Rng, type Stereo, type Wave,
} from './dsp';
import { defineInstrument } from './render';

type Notes = number | readonly number[];
const list = (note: Notes): readonly number[] => (typeof note === 'number' ? [note] : note);
/** Keeps a chord near the loudness of one note. */
const chordGain = (note: Notes): number => 1 / Math.sqrt(list(note).length);

/** Mono buffer: both sides are the same array, so it costs half. */
function mono(seconds: number, sampleRate: number): Stereo {
  const left = new Float32Array(Math.max(1, Math.round(seconds * sampleRate)));
  return { left, right: left };
}

/** Phase in turns of a pitch that starts `extra` Hz high and falls to `base`. */
const fallingPhase = (t: number, base: number, falls: readonly (readonly [extra: number, tau: number])[]): number =>
  falls.reduce((sum, [extra, tau]) => sum + extra * tau * (1 - Math.exp(-t / tau)), base * t);

// ---------------------------------------------------------------- drums

export interface KickArgs {
  /** Hz it settles on. */
  tone?: number;
  /** Hz added at the start: the slow knock and the fast snap. */
  punch?: number;
  snap?: number;
  /** Seconds at full level, then how fast it dies. */
  hold?: number;
  decay?: number;
  drive?: number;
  click?: number;
  /** Low-pass in Hz, for a kick heard through a wall. */
  lowpass?: number;
}

export const kick = defineInstrument<KickArgs>('kick', (args, { sampleRate, rng }) => {
  const { tone = 47, punch = 120, snap = 420, hold = 0.045, drive: amount = 2.2, click = 0.5, lowpass } = args;
  const tail = args.decay ?? 0.1;
  const sound = mono(hold + tail * 4.5, sampleRate);
  const x = sound.left;
  for (let i = 0; i < x.length; i++) {
    const t = i / sampleRate;
    const phase = fallingPhase(t, tone, [[punch, 0.028], [snap, 0.005]]);
    x[i] = Math.sin(TAU * phase + 0.3) * decay(Math.max(0, t - hold), tail);
  }
  drive(sound, amount);
  if (click > 0) {
    const tick = mono(0.03, sampleRate);
    noise(tick, rng);
    filter(tick, sampleRate, 'bandpass', 3800, 0.6);
    shape(tick, sampleRate, (t) => decay(t, 0.0035) * click * 1.6);
    mixInto(sound, tick);
  }
  if (lowpass) filter(sound, sampleRate, 'lowpass', lowpass, 0.8, 4);
  fadeEnds(sound, sampleRate, 0.0003, 0.05);
  return normalize(sound);
});

export interface SnareArgs {
  tone?: number;
  /** Seconds for the noise and for the drum body to die. */
  decay?: number;
  body?: number;
  /** Hz: where the noise starts. Higher is thinner. */
  bright?: number;
  drive?: number;
}

export const snare = defineInstrument<SnareArgs>('snare', (args, { sampleRate, rng }) => {
  const { tone = 185, body = 0.7, bright = 1200, drive: amount = 1.4 } = args;
  const tail = args.decay ?? 0.09;
  const sound = stereo(tail * 5 + 0.03, sampleRate);
  noise(sound, rng);
  filter(sound, sampleRate, 'highpass', bright);
  filter(sound, sampleRate, 'lowpass', 11000);
  eq(sound, sampleRate, { type: 'peak', frequency: 3400, gainDb: 4, q: 0.8 });
  shape(sound, sampleRate, (t) => decay(t, tail) + 0.7 * decay(t, 0.012));
  const drum = mono(tail * 5 + 0.03, sampleRate);
  for (let i = 0; i < drum.left.length; i++) {
    const t = i / sampleRate;
    drum.left[i] = Math.sin(TAU * fallingPhase(t, tone, [[tone * 0.9, 0.012]])) * decay(t, 0.06)
      + 0.5 * Math.sin(TAU * fallingPhase(t, tone * 1.78, [[tone, 0.008]])) * decay(t, 0.035);
  }
  mixInto(sound, drum, body * 1.3);
  drive(sound, amount);
  fadeEnds(sound, sampleRate, 0.0003, 0.03);
  return normalize(sound);
});

export interface ClapArgs {
  /** Seconds the room after the claps rings. */
  decay?: number;
  tone?: number;
  /** 0 tight .. 1 loose hands. */
  spread?: number;
  /** Weight of a snare-like body under it. */
  body?: number;
}

export const clap = defineInstrument<ClapArgs>('clap', (args, { sampleRate, rng }) => {
  const { tone = 1500, spread = 0.5, body = 0.35 } = args;
  const tail = args.decay ?? 0.08;
  const gap = 0.006 + spread * 0.008;
  const sound = stereo(gap * 3 + tail * 5, sampleRate);
  noise(sound, rng);
  filter(sound, sampleRate, 'highpass', 750);
  eq(sound, sampleRate, { type: 'peak', frequency: tone, gainDb: 8, q: 1 });
  filter(sound, sampleRate, 'lowpass', 9500);
  shape(sound, sampleRate, (t) => {
    let level = decay(t - gap * 3, tail);
    for (let hand = 0; hand < 3; hand++) level += t < gap * 3 ? decay(t - gap * hand, 0.0065) : 0;
    return level;
  });
  if (body > 0) {
    const thump = mono(0.25, sampleRate);
    for (let i = 0; i < thump.left.length; i++) {
      const t = i / sampleRate;
      thump.left[i] = Math.sin(TAU * fallingPhase(t, 188, [[180, 0.012]])) * decay(t, 0.05);
    }
    mixInto(sound, thump, body * 1.4);
  }
  drive(sound, 1.2);
  fadeEnds(sound, sampleRate, 0.0003, 0.04);
  return normalize(sound);
});

/** Six clashing squares: the metal in a hat, a cymbal or a cowbell. */
function metal(sound: Stereo, sampleRate: number, base: number, gain: number): void {
  for (const ratio of [1, 1.342, 1.681, 1.953, 2.337, 2.551]) {
    osc(sound, sampleRate, base * ratio, { wave: 'square', gainLeft: gain / 4, gainRight: gain / 4, phase: ratio });
  }
}

export interface HatArgs {
  /** Seconds: 0.02 closed, 0.1 open. */
  decay?: number;
  /** Hz where it starts. */
  bright?: number;
  /** 0 all noise .. 1 all metal. */
  metal?: number;
  /** Change this number for another take of the same hat. */
  take?: number;
}

export const hat = defineInstrument<HatArgs>('hat', (args, { sampleRate, rng }) => {
  const { bright = 7600, metal: ring = 0.5 } = args;
  const tail = args.decay ?? 0.022;
  const sound = stereo(Math.min(1.2, tail * 5 + 0.01), sampleRate);
  noise(sound, rng, 1 - ring);
  metal(sound, sampleRate, 2650, ring * 1.4);
  filter(sound, sampleRate, 'highpass', bright, 0.8, 4);
  filter(sound, sampleRate, 'lowpass', 15000);
  shape(sound, sampleRate, (t) => decay(t, tail) + 0.6 * decay(t, 0.004));
  fadeEnds(sound, sampleRate, 0.0004, 0.015);
  return normalize(sound, 0.8);
});

export interface CymbalArgs {
  /** Seconds: 0.8 crash, 0.35 ride. */
  decay?: number;
  bright?: number;
  /** 0 washy crash .. 1 pinging ride. */
  ping?: number;
}

export const cymbal = defineInstrument<CymbalArgs>('cymbal', (args, { sampleRate, rng }) => {
  const { bright = 3200, ping = 0 } = args;
  const tail = args.decay ?? 0.8;
  const sound = stereo(tail * 4, sampleRate);
  noise(sound, rng, 1 - ping * 0.7);
  metal(sound, sampleRate, 1870, 0.35 + ping * 0.8);
  filter(sound, sampleRate, 'highpass', bright, 0.7, 4);
  filter(sound, sampleRate, 'lowpass', 13000);
  shape(sound, sampleRate, (t) => 0.6 * decay(t, tail) + (0.5 + ping) * decay(t, 0.05));
  fadeEnds(sound, sampleRate, 0.0005, tail);
  return normalize(sound, 0.8);
});

export interface TomArgs {
  tone?: number;
  decay?: number;
  /** Skin noise: 0 round, 1 conga-like slap. */
  slap?: number;
  drive?: number;
}

export const tom = defineInstrument<TomArgs>('tom', (args, { sampleRate, rng }) => {
  const { tone = 110, slap = 0.3, drive: amount = 1.5 } = args;
  const tail = args.decay ?? 0.12;
  const sound = mono(tail * 5, sampleRate);
  for (let i = 0; i < sound.left.length; i++) {
    const t = i / sampleRate;
    sound.left[i] = Math.sin(TAU * fallingPhase(t, tone, [[tone * 0.7, 0.03]])) * decay(t, tail)
      + 0.3 * Math.sin(TAU * tone * 1.59 * t) * decay(t, tail * 0.4);
  }
  const skin = mono(0.05, sampleRate);
  noise(skin, rng);
  filter(skin, sampleRate, 'bandpass', tone * 9, 0.8);
  shape(skin, sampleRate, (t) => decay(t, 0.007) * slap * 2.2);
  mixInto(sound, skin);
  drive(sound, amount);
  fadeEnds(sound, sampleRate, 0.0004, 0.03);
  return normalize(sound);
});

export interface PercArgs {
  /** `rim` click, wood `block`, `cowbell`, `shaker`, `tambourine`. */
  kind?: 'rim' | 'block' | 'cowbell' | 'shaker' | 'tambourine';
  tone?: number;
  decay?: number;
  take?: number;
}

export const perc = defineInstrument<PercArgs>('perc', (args, { sampleRate, rng }) => {
  const { kind = 'rim' } = args;
  const defaults = { rim: [1720, 0.018], block: [980, 0.03], cowbell: [545, 0.07], shaker: [6200, 0.03], tambourine: [8200, 0.06] };
  const tone = args.tone ?? defaults[kind][0];
  const tail = args.decay ?? defaults[kind][1];
  const sound = stereo(tail * 6 + 0.03, sampleRate);
  if (kind === 'shaker' || kind === 'tambourine') {
    noise(sound, rng);
    if (kind === 'tambourine') metal(sound, sampleRate, 3400, 1.2);
    filter(sound, sampleRate, 'highpass', tone * 0.75, 0.7, 4);
    filter(sound, sampleRate, 'lowpass', 14500);
    // Beads take a moment to land, so a shaker swells instead of striking.
    const rise = kind === 'shaker' ? 0.012 : 0.001;
    shape(sound, sampleRate, (t) => (t < rise ? t / rise : decay(t - rise, tail)));
  } else {
    const pair = kind === 'cowbell' ? [tone, tone * 1.48] : [tone, tone * (kind === 'rim' ? 0.47 : 1.52)];
    for (const f of pair) osc(sound, sampleRate, f, { wave: kind === 'cowbell' ? 'square' : 'sine', phase: 0.1 });
    if (kind === 'rim') noise(sound, rng, 0.35);
    filter(sound, sampleRate, 'bandpass', tone * 1.2, 0.5);
    shape(sound, sampleRate, (t) => decay(t, tail) + 0.6 * decay(t, 0.003));
    drive(sound, 2);
  }
  fadeEnds(sound, sampleRate, 0.0003, 0.02);
  return normalize(sound, 0.8);
});

// ---------------------------------------------------------------- bass

interface NoteArgs {
  note: number;
  /** Seconds the key is held; a short release follows. */
  dur: number;
}

export interface BassArgs extends NoteArgs {
  wave?: Wave;
  /** Low-pass in Hz, how far the envelope opens it, and how fast it closes. */
  cutoff?: number;
  env?: number;
  decay?: number;
  q?: number;
  drive?: number;
  /** Level of the clean sine under it. */
  sub?: number;
  /** Cents between the two oscillators. */
  detune?: number;
  /** Level the note keeps while held, 0 pluck .. 1 organ. */
  sustain?: number;
  /** Slide in from this note. */
  from?: number;
}

const glide = (from: number | undefined, to: number, seconds = 0.05): ((t: number) => number) | undefined =>
  from === undefined || from === to ? undefined : (t) => 2 ** (((from - to) / 12) * Math.exp(-t / seconds * 2));

/** Sub plus driven mids: the mids carry the line on small speakers. */
export const bass = defineInstrument<BassArgs>('bass', (args, { sampleRate }) => {
  const { note, dur, wave = 'saw', cutoff = 260, env = 2200, q = 1.5, sub = 0.75, detune = 9, sustain = 0.7 } = args;
  const tail = args.decay ?? 0.07;
  const bend = glide(args.from, note);
  const f = hz(note);
  const sound = mono(dur + 0.03, sampleRate);
  osc(sound, sampleRate, f, { wave, phase: 0.5, bend });
  osc(sound, sampleRate, f * 2 ** (detune / 1200), { wave, phase: 0.2, gainLeft: 0.7, bend });
  osc(sound, sampleRate, f * 2, { wave, phase: 0.7, gainLeft: 0.4, bend });
  filter(sound, sampleRate, 'lowpass', (t) => cutoff + env * decay(t, tail), q, 4);
  drive(sound, args.drive ?? 1.6);
  filter(sound, sampleRate, 'highpass', 105);
  eq(sound, sampleRate, { type: 'peak', frequency: 800, gainDb: 4, q: 0.7 });
  const low = mono(dur + 0.03, sampleRate);
  // Below about 45 Hz most speakers give nothing back, so the sub goes up one.
  osc(low, sampleRate, f < 41 ? f * 2 : f, { wave: 'sine', bend });
  mixInto(sound, low, sub);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.002, 0.12, sustain, 0.03));
  fadeEnds(sound, sampleRate, 0.001, 0.005);
  return sound;
});

export interface ReeseArgs extends NoteArgs {
  detune?: number;
  cutoff?: number;
  /** Cutoff at the end of the note. */
  cutoffEnd?: number;
  /** Wobbles per second of the cutoff, 0 for none. */
  wobble?: number;
  drive?: number;
  sub?: number;
  from?: number;
}

/** Detuned saws beating against each other over a steady mono sub. */
export const reese = defineInstrument<ReeseArgs>('reese', (args, { sampleRate, rng }) => {
  const { note, dur, detune = 22, cutoff = 700, cutoffEnd = cutoff, wobble = 0, sub = 0.8 } = args;
  const bend = glide(args.from, note);
  const sound = stereo(dur + 0.03, sampleRate);
  stack(sound, sampleRate, hz(note), rng, { voices: 4, detune, width: 0.7, gain: 1.2, bend });
  stack(sound, sampleRate, hz(note + 12), rng, { voices: 3, detune: detune * 0.8, width: 0.9, gain: 0.5, bend });
  filter(sound, sampleRate, 'lowpass', (t) => {
    const base = cutoff * (cutoffEnd / cutoff) ** Math.min(1, t / dur);
    return wobble > 0 ? base * 2 ** (1.4 * Math.sin(TAU * wobble * t - Math.PI / 2)) : base;
  }, 1.1, 4);
  drive(sound, args.drive ?? 2);
  filter(sound, sampleRate, 'highpass', 110);
  const low = mono(dur + 0.03, sampleRate);
  osc(low, sampleRate, hz(note), { wave: 'sine', bend });
  mixInto(sound, low, sub);
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.004, 1, 1, 0.03));
  return sound;
});

export interface SubArgs extends NoteArgs {
  /** 0 pure sine .. 1 full of harmonics. */
  grit?: number;
  /** Seconds to fade while held: short for an 808 tap, long for a drone. */
  decay?: number;
  /** Semitones it drops in from at the start. */
  punch?: number;
  from?: number;
}

/** 808-style sine with a pitch knock and enough grit to be heard. */
export const sub = defineInstrument<SubArgs>('sub', (args, { sampleRate }) => {
  const { note, dur, grit = 0.4, punch = 12 } = args;
  const tail = args.decay ?? 0.9;
  const slide = glide(args.from, note, 0.08);
  const sound = mono(dur + 0.05, sampleRate);
  osc(sound, sampleRate, hz(note), {
    wave: 'sine', bend: (t) => 2 ** ((punch / 12) * decay(t, 0.018)) * (slide ? slide(t) : 1),
  });
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.002, tail, 0, 0.05));
  drive(sound, 1 + grit * 4, grit * 0.3);
  const level = 1 / Math.tanh(1 + grit * 4);
  shape(sound, sampleRate, () => level);
  fadeEnds(sound, sampleRate, 0.001, 0.01);
  return sound;
});

export interface AcidArgs extends NoteArgs {
  wave?: 'saw' | 'square';
  cutoff?: number;
  env?: number;
  decay?: number;
  /** 1 mild .. 12 screaming. */
  q?: number;
  accent?: boolean;
  from?: number;
  drive?: number;
}

/** Squelching mono line: one oscillator, a ringing filter, then drive. */
export const acid = defineInstrument<AcidArgs>('acid', (args, { sampleRate }) => {
  const { note, dur, wave = 'saw', cutoff = 320, q = 7, accent = false } = args;
  const env = (args.env ?? 1600) * (accent ? 1.7 : 1);
  const tail = (args.decay ?? 0.11) * (accent ? 0.7 : 1);
  const sound = mono(dur + 0.03, sampleRate);
  osc(sound, sampleRate, hz(note), { wave, bend: glide(args.from, note, 0.06) });
  filter(sound, sampleRate, 'lowpass', (t) => cutoff + env * decay(t, tail), q, 4);
  drive(sound, (args.drive ?? 1.8) * (accent ? 1.3 : 1));
  shape(sound, sampleRate, (t) => adsr(t, dur, 0.002, 0.2, 0.7, 0.03) * (accent ? 1 : 0.75));
  return sound;
});

// ---------------------------------------------------------------- keys and synths

interface ChordArgs {
  /** One note, or a whole chord as one sound. */
  note: Notes;
  dur: number;
}

export interface PianoArgs extends ChordArgs {
  /** 0 soft and round .. 1 hard and bright. */
  hard?: number;
  /** Adds the octave above, as on old house records. */
  octave?: number;
}

/** Struck strings: stretched partials, two strings a note, a felt knock. */
export const piano = defineInstrument<PianoArgs>('piano', (args, { sampleRate, rng }) => {
  const { note, dur, hard = 0.8, octave = 0 } = args;
  const release = 0.09;
  const sound = stereo(dur + release, sampleRate);
  const { left, right } = sound;
  const strike = (n: number, level: number): void => {
    const f0 = hz(n);
    const stretch = 0.00035 * 2 ** ((n - 60) / 14);
    const ring = 1.6 * 2 ** ((60 - n) / 20);
    const place = clamp((n - 64) / 40, -0.45, 0.45);
    for (let k = 1; k <= 28; k++) {
      const f = f0 * k * Math.sqrt(1 + stretch * k * k);
      if (f > 9500 || f > sampleRate * 0.42) break;
      // A hammer at an eighth of the string leaves out every eighth partial.
      const tilt = k ** -(1.75 - hard * 0.95);
      const amp = level * tilt * (0.25 + Math.abs(Math.sin((Math.PI * k) / 7.7)));
      for (let string = 0; string < 2; string++) {
        const cents = (string === 0 ? -1 : 1) * (0.7 + rng() * 0.9);
        const w = (TAU * f * 2 ** (cents / 1200)) / sampleRate;
        const tau = (ring * (string === 0 ? 1 : 0.35)) / (1 + 0.16 * (k - 1));
        const r = Math.exp(-1 / (tau * sampleRate));
        const pan = clamp(place + (string === 0 ? -0.35 : 0.35), -0.9, 0.9);
        const gl = amp * Math.sqrt(1 - pan);
        const gr = amp * Math.sqrt(1 + pan);
        // A decaying rotation: a sine for two multiplications a sample.
        const c1 = 2 * Math.cos(w) * r;
        const c2 = -r * r;
        const phase = rng() * 0.6;
        let y2 = Math.sin(phase - 2 * w) / (r * r);
        let y1 = Math.sin(phase - w) / r;
        for (let i = 0; i < left.length; i++) {
          const y = c1 * y1 + c2 * y2;
          y2 = y1;
          y1 = y;
          left[i] += y * gl;
          right[i] += y * gr;
        }
      }
    }
  };
  for (const n of list(note)) {
    strike(n, 0.34);
    if (octave > 0) strike(n + 12, 0.34 * octave);
  }
  const knock = stereo(0.06, sampleRate);
  noise(knock, rng);
  filter(knock, sampleRate, 'bandpass', 2300, 0.5);
  shape(knock, sampleRate, (t) => decay(t, 0.007) * hard * 0.55);
  mixInto(sound, knock);
  const g = chordGain(note);
  shape(sound, sampleRate, (t) => g * (t < dur ? 1 : Math.max(0, 1 - (t - dur) / release) ** 2));
  drive(sound, 1.1 + hard * 0.5);
  eq(sound, sampleRate, { type: 'highshelf', frequency: 3000, gainDb: hard * 5 });
  fadeEnds(sound, sampleRate, 0.0008, 0.01);
  return sound;
});

export interface OrganArgs extends ChordArgs {
  /** Levels of partials 0.5, 1, 1.5, 2, 3, 4, 5, 6, 8 times the note. */
  bars?: readonly number[];
  /** Seconds to fade while held; leave out for a steady organ. */
  decay?: number;
  /** Fast extra partial at the start. */
  percussion?: number;
  drive?: number;
}

const DRAWBARS = [0.5, 1, 1.5, 2, 3, 4, 5, 6, 8];

/** Drawbar organ. Short, low and decaying it is the classic house bass. */
export const organ = defineInstrument<OrganArgs>('organ', (args, { sampleRate, rng }) => {
  const { note, dur, bars = [0, 1, 0, 0.7, 0.5, 0.25, 0, 0.2, 0.12], percussion = 0.5 } = args;
  const sound = stereo(dur + 0.04, sampleRate);
  const { left, right } = sound;
  for (const n of list(note)) {
    bars.forEach((level, b) => {
      const f = hz(n) * DRAWBARS[b];
      if (level === 0 || f > sampleRate * 0.42) return;
      const phase = b === 1 ? 0 : rng();
      const spin = b < 2 ? 0 : 0.12;
      for (let i = 0; i < left.length; i++) {
        const t = i / sampleRate;
        const y = Math.sin(TAU * (f * t + phase)) * level * 0.45;
        // A slow turn of the speaker moves the upper partials side to side.
        const turn = spin * Math.sin(TAU * 5.6 * t + b);
        left[i] += y * (1 + turn);
        right[i] += y * (1 - turn);
      }
    });
    if (percussion > 0) {
      for (let i = 0; i < left.length; i++) {
        const t = i / sampleRate;
        const y = Math.sin(TAU * hz(n) * 3 * t + 1.2 * Math.sin(TAU * hz(n) * t)) * decay(t, 0.035) * percussion * 0.6;
        left[i] += y;
        right[i] += y;
      }
    }
  }
  const g = chordGain(note);
  const tail = args.decay;
  shape(sound, sampleRate, (t) => g * adsr(t, dur, 0.002, tail ?? 1, tail === undefined ? 1 : 0, 0.04));
  drive(sound, args.drive ?? 1.3);
  fadeEnds(sound, sampleRate, 0.0015, 0.008);
  return sound;
});

export interface FmArgs extends ChordArgs {
  /** Modulator frequency over carrier frequency. Whole numbers are tuned. */
  ratio?: number;
  /** Depth of modulation at the start and once settled. */
  index?: number;
  indexEnd?: number;
  /** Seconds for the brightness and for the level to settle. */
  indexDecay?: number;
  decay?: number;
  sustain?: number;
  width?: number;
}

/** Two-operator FM: electric piano, bell, marimba, donk, metal bass. */
export const fm = defineInstrument<FmArgs>('fm', (args, { sampleRate }) => {
  const { note, dur, ratio = 1, index = 3, indexEnd = 0.4, indexDecay = 0.09, sustain = 0, width = 0.4 } = args;
  const tail = args.decay ?? 0.35;
  const sound = stereo(dur + 0.08, sampleRate);
  for (const n of list(note)) {
    for (let side = 0; side < 2; side++) {
      const x = side === 0 ? sound.left : sound.right;
      const f = hz(n + (side === 0 ? -1 : 1) * width * 0.08);
      for (let i = 0; i < x.length; i++) {
        const t = i / sampleRate;
        const depth = indexEnd + (index - indexEnd) * decay(t, indexDecay);
        x[i] += Math.sin(TAU * f * t + depth * Math.sin(TAU * f * ratio * t)) * 0.7;
      }
    }
  }
  const g = chordGain(note);
  shape(sound, sampleRate, (t) => g * adsr(t, dur, 0.0015, tail, sustain, 0.08));
  fadeEnds(sound, sampleRate, 0.0005, 0.01);
  return sound;
});

export interface SynthArgs extends ChordArgs {
  wave?: Wave;
  voices?: number;
  detune?: number;
  width?: number;
  /** Low-pass in Hz, how far the envelope opens it, how fast it closes. */
  cutoff?: number;
  env?: number;
  decay?: number;
  q?: number;
  attack?: number;
  /** Level kept while held, and seconds to fade after. */
  sustain?: number;
  release?: number;
  /** Level of an extra octave below and above. */
  under?: number;
  over?: number;
  drive?: number;
  from?: number;
  /** Cents of vibrato, easing in. */
  vibrato?: number;
}

/** The general subtractive voice behind `pluck`, `stab`, `pad` and `lead`. */
function synth(args: SynthArgs & { cutoffEnd?: number }, sampleRate: number, rng: Rng): Stereo {
  const {
    note, dur, wave = 'saw', voices = 7, detune = 14, width = 0.8, cutoff = 1500, env = 5000, q = 1.1,
    attack = 0.0015, sustain = 0.45, release = 0.1, under = 0, over = 0, vibrato = 0, cutoffEnd,
  } = args;
  const tail = args.decay ?? 0.13;
  const sound = stereo(dur + release, sampleRate);
  for (const n of list(note)) {
    const slide = glide(args.from, n);
    const bend = vibrato > 0 || slide
      ? (t: number) => (slide ? slide(t) : 1)
        * 2 ** ((vibrato * clamp((t - 0.12) / 0.2, 0, 1) * Math.sin(TAU * 5.6 * t)) / 1200)
      : undefined;
    stack(sound, sampleRate, hz(n), rng, { wave, voices, detune, width, bend });
    if (under > 0) stack(sound, sampleRate, hz(n - 12), rng, { wave, voices: 3, detune: 8, width: 0.3, gain: under, bend });
    if (over > 0) stack(sound, sampleRate, hz(n + 12), rng, { wave, voices: 5, detune: detune * 1.2, width: 1, gain: over, bend });
  }
  filter(sound, sampleRate, 'lowpass', (t) => {
    const base = cutoffEnd ? cutoff * (cutoffEnd / cutoff) ** Math.min(1, t / dur) : cutoff;
    return base + env * decay(t, tail);
  }, q, 4);
  const g = chordGain(note);
  shape(sound, sampleRate, (t) => g * adsr(t, dur, attack, tail, sustain, release));
  if (args.drive) drive(sound, args.drive);
  fadeEnds(sound, sampleRate, 0.0005, 0.005);
  return sound;
}

/** Bright, short, wide: melodies and arpeggios. */
export const pluck = defineInstrument<SynthArgs>('pluck', (args, { sampleRate, rng }) =>
  synth({ under: 0.3, ...args }, sampleRate, rng));

/** Chord hit with a fast-closing filter. */
export const stab = defineInstrument<SynthArgs>('stab', (args, { sampleRate, rng }) =>
  synth({ voices: 5, cutoff: 500, env: 3800, decay: 0.1, sustain: 0.3, release: 0.06, ...args }, sampleRate, rng));

/** Held chord. `cutoffEnd` moves the filter over its length. */
export const pad = defineInstrument<SynthArgs & { cutoffEnd?: number }>('pad', (args, { sampleRate, rng }) =>
  synth({
    voices: 5, detune: 18, width: 1, cutoff: 1400, env: 0, q: 0.8, attack: 0.08, sustain: 1, release: 0.25, ...args,
  }, sampleRate, rng));

/** Singing solo line with glide, vibrato and drive. */
export const lead = defineInstrument<SynthArgs>('lead', (args, { sampleRate, rng }) =>
  synth({
    voices: 3, detune: 9, width: 0.5, cutoff: 2600, env: 3500, decay: 0.2, sustain: 0.75, vibrato: 14, drive: 1.5,
    under: 0.25, ...args,
  }, sampleRate, rng));

// ---------------------------------------------------------------- voices

export type Vowel = 'a' | 'e' | 'i' | 'o' | 'u';

/** First four formants in Hz with their levels. */
const VOWELS: Record<Vowel, readonly (readonly [number, number])[]> = {
  a: [[800, 1], [1200, 0.6], [2700, 0.22], [3700, 0.16]],
  e: [[430, 1], [2050, 0.42], [2750, 0.28], [3700, 0.16]],
  i: [[310, 1], [2500, 0.35], [3100, 0.3], [3900, 0.16]],
  o: [[480, 1], [850, 0.6], [2600, 0.12], [3500, 0.1]],
  u: [[330, 1], [700, 0.35], [2500, 0.07], [3400, 0.06]],
};

export interface VoxArgs extends ChordArgs {
  /** The mouth moves from the first vowel to the second. */
  vowel?: Vowel;
  to?: Vowel;
  /** Slides up into the note from this many semitones below. */
  scoop?: number;
  breath?: number;
  /** Moves the formants: 1 is a grown woman, 0.85 a man. */
  size?: number;
  release?: number;
}

/** A wordless sung syllable, for chops and choirs. */
export const vox = defineInstrument<VoxArgs>('vox', (args, { sampleRate, rng }) => {
  const { note, dur, vowel = 'a', to = vowel, scoop = 1.5, breath = 0.12, size = 1, release = 0.08 } = args;
  const source = stereo(dur + release, sampleRate);
  for (const n of list(note)) {
    stack(source, sampleRate, hz(n), rng, {
      voices: 3, detune: 7, width: 0.5,
      bend: (t) => 2 ** ((-scoop * decay(t, 0.03) + 0.16 * clamp((t - 0.15) / 0.2, 0, 1) * Math.sin(TAU * 5.4 * t)) / 12),
    });
  }
  noise(source, rng, breath);
  const sound = stereo(dur + release, sampleRate);
  VOWELS[vowel].forEach(([f0, a0], k) => {
    const [f1, a1] = VOWELS[to][k];
    const part: Stereo = { left: source.left.slice(), right: source.right.slice() };
    const move = (t: number): number => clamp(t / Math.max(0.05, dur * 0.7), 0, 1);
    filter(part, sampleRate, 'bandpass', (t) => lerp(f0, f1, move(t)) * size, 5 + k * 2);
    shape(part, sampleRate, (t) => lerp(a0, a1, move(t)) * 2);
    mixInto(sound, part);
  });
  const g = chordGain(note);
  shape(sound, sampleRate, (t) => g * adsr(t, dur, 0.006, 0.3, 0.8, release));
  drive(sound, 1.4);
  fadeEnds(sound, sampleRate, 0.001, 0.01);
  return sound;
});

// ---------------------------------------------------------------- effects

export interface RiserArgs {
  /** Ends dead at this many seconds: start it `dur` before the drop. */
  dur: number;
  /** Hz the noise sweeps between. */
  low?: number;
  high?: number;
  /** Adds a rising tone that ends on this note, from an octave below. */
  note?: number;
  /** Higher keeps it quiet for longer. */
  curve?: number;
}

export const riser = defineInstrument<RiserArgs>('riser', (args, { sampleRate, rng }) => {
  const { dur, low = 400, high = 9000, note, curve = 2.4 } = args;
  const sound = stereo(dur, sampleRate);
  noise(sound, rng);
  filter(sound, sampleRate, 'bandpass', (t) => low * (high / low) ** (t / dur), 1.1);
  if (note !== undefined) {
    const tone = stereo(dur, sampleRate);
    stack(tone, sampleRate, hz(note), rng, { voices: 5, detune: 20, bend: (t) => 2 ** (t / dur - 1) });
    filter(tone, sampleRate, 'lowpass', (t) => low * 1.5 * (high / low) ** (t / dur), 1.2);
    mixInto(sound, tone, 0.35);
  }
  filter(sound, sampleRate, 'highpass', 250);
  shape(sound, sampleRate, (t) => (t / dur) ** curve);
  fadeEnds(sound, sampleRate, 0.01, 0.006);
  return normalize(sound, 0.8);
});

export interface DownlifterArgs {
  dur: number;
  low?: number;
  high?: number;
}

export const downlifter = defineInstrument<DownlifterArgs>('downlifter', (args, { sampleRate, rng }) => {
  const { dur, low = 300, high = 8000 } = args;
  const sound = stereo(dur, sampleRate);
  noise(sound, rng);
  filter(sound, sampleRate, 'bandpass', (t) => high * (low / high) ** (t / dur), 1);
  shape(sound, sampleRate, (t) => (1 - t / dur) ** 1.8);
  fadeEnds(sound, sampleRate, 0.002, 0.05);
  return normalize(sound, 0.8);
});

export interface ImpactArgs {
  /** Hz of the boom. */
  tone?: number;
  decay?: number;
  /** Level of the noise burst on top. */
  bright?: number;
}

/** Sub boom with a wide burst: the weight under a drop. */
export const impact = defineInstrument<ImpactArgs>('impact', (args, { sampleRate, rng }) => {
  const { tone = 40, bright = 0.6 } = args;
  const tail = args.decay ?? 0.4;
  const sound = stereo(tail * 4, sampleRate);
  noise(sound, rng, bright);
  filter(sound, sampleRate, 'lowpass', (t) => 350 + 6500 * decay(t, 0.12), 0.8);
  shape(sound, sampleRate, (t) => decay(t, tail * 0.5));
  const boom = mono(tail * 4, sampleRate);
  for (let i = 0; i < boom.left.length; i++) {
    const t = i / sampleRate;
    boom.left[i] = Math.sin(TAU * fallingPhase(t, tone, [[60, 0.09]])) * decay(t, tail);
  }
  drive(boom, 1.6);
  mixInto(sound, boom);
  fadeEnds(sound, sampleRate, 0.0005, tail);
  return normalize(sound);
});

export interface BeepArgs {
  tone?: number;
  dur?: number;
}

/** Timer beep: a plain tone with two harmonics, to cut through a full mix. */
export const beep = defineInstrument<BeepArgs>('beep', (args, { sampleRate }) => {
  const { tone = 880, dur = 0.11 } = args;
  const sound = mono(dur, sampleRate);
  for (const [k, gain] of [[1, 1], [2, 0.35], [3, 0.2]]) {
    osc(sound, sampleRate, tone * k, { wave: 'sine', gainLeft: gain });
  }
  fadeEnds(sound, sampleRate, 0.002, 0.025);
  return normalize(sound);
});
