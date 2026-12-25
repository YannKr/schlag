/**
 * Turns scores into sound.
 *
 * A score is one section's list of events. Each event starts a one-shot that
 * an instrument renders once and the cache keeps, so playing a busy section is
 * mostly adding arrays together. The mix runs in fixed blocks from each
 * section start, whatever block size the caller asks for, which is what makes
 * the output independent of it.
 */

import {
  Echo, Eq, Limiter, LoudnessMeter, Reverb, Svf, clamp, createRng, db,
  type EchoSettings, type EqBand, type ReverbSettings, type Rng, type Stereo,
} from './dsp';
import type { AudioBlock, Grid, GridSection } from './types';

// ---------------------------------------------------------------- instruments

export interface InstrumentContext {
  sampleRate: number;
  /** Seeded from the instrument and its arguments. */
  rng: Rng;
}

/**
 * Makes one stereo one-shot. The result is cached by `id` and `args`, so it
 * may depend on nothing else, and `args` must survive JSON.
 */
export interface Instrument<Args extends object = object> {
  id: string;
  render(args: Args, context: InstrumentContext): Stereo;
}

export function defineInstrument<Args extends object>(
  id: string,
  render: (args: Args, context: InstrumentContext) => Stereo,
): Instrument<Args> {
  return { id, render };
}

/** Finished one-shots, least recently used out first. */
class SoundCache {
  private readonly sounds = new Map<string, Stereo>();
  private frames = 0;

  constructor(private readonly sampleRate: number, private readonly maxFrames: number) {}

  get(instrument: Instrument, args: object): Stereo {
    const key = `${instrument.id} ${JSON.stringify(args)}`;
    let sound = this.sounds.get(key);
    if (sound) this.sounds.delete(key);
    else {
      sound = instrument.render(args, { sampleRate: this.sampleRate, rng: createRng(key) });
      this.frames += sound.left.length;
      for (const [oldKey, old] of this.sounds) {
        if (this.frames <= this.maxFrames) break;
        this.sounds.delete(oldKey);
        this.frames -= old.left.length;
      }
    }
    this.sounds.set(key, sound);
    return sound;
  }
}

// ---------------------------------------------------------------- scores

/** `voice` skips the master chain and ducks everything else: for beeps. */
export type BusId = 'kick' | 'drums' | 'bass' | 'music' | 'fx' | 'voice';

export const BUSES: readonly BusId[] = ['kick', 'drums', 'bass', 'music', 'fx', 'voice'];

export interface MusicEvent {
  /** Seconds from the start of the track. */
  time: number;
  instrument: Instrument;
  args: object;
  bus: BusId;
  gain: number;
  /** -1 left .. 1 right. */
  pan: number;
  /** Amount sent to the reverb and to the echo, 0..1. */
  reverb: number;
  echo: number;
  /** How hard this event ducks the other buses, 0..1. */
  duck: number;
  /** Fade out and stop by this time. */
  until: number;
}

export type LaneTarget = BusId | 'master';
export type LaneParam = 'gain' | 'lowpass' | 'highpass';

/** Time in seconds, value (gain as a factor, filters in Hz). */
export type LanePoint = [time: number, value: number];

export interface Score {
  section: GridSection;
  events: MusicEvent[];
  /** Keyed `target.param`. Everything resets at the next section. */
  lanes: Map<string, LanePoint[]>;
  echo: Partial<EchoSettings>;
  /** Ends in silence, so the next section starts without its tails. */
  air: boolean;
}

// ---------------------------------------------------------------- mix settings

export interface BusSettings {
  gain: number;
  /** Share of the level a kick takes away, 0..1, and how long it lasts. */
  duck: number;
  duckBeats: number;
  /** Tanh drive on the whole bus. 0 is off, 1 is firm. */
  drive: number;
  eq: EqBand[];
}

export interface MixSettings {
  buses: Record<BusId, BusSettings>;
  reverb: ReverbSettings & { gain: number };
  echo: EchoSettings & { gain: number };
  /** Bus compression on the master, 0..1. */
  glue: number;
  /** Extra dB into the soft clipper: denser and rougher. */
  push: number;
  /**
   * Usual gain of the whole mix in dB, for the first moments of a track. After
   * that every section is measured, so this only has to be within a decibel.
   */
  level: number;
  /** Tone of the whole track. */
  eq: EqBand[];
}

/** What a style gives: only the parts it wants to change. */
export interface MixInput {
  buses?: Partial<Record<BusId, Partial<BusSettings>>>;
  reverb?: Partial<MixSettings['reverb']>;
  echo?: Partial<MixSettings['echo']>;
  glue?: number;
  push?: number;
  level?: number;
  eq?: EqBand[];
}

const bus = (gain: number, duck: number, duckBeats: number, extra: Partial<BusSettings> = {}): BusSettings => ({
  gain, duck, duckBeats, drive: 0, eq: [], ...extra,
});

export function resolveMix(input: MixInput = {}): MixSettings {
  const buses: Record<BusId, BusSettings> = {
    kick: bus(1, 0, 0),
    drums: bus(1, 0.12, 0.2),
    bass: bus(1, 0.9, 0.42),
    music: bus(1, 0.6, 0.7, { eq: [{ type: 'highpass', frequency: 130 }] }),
    fx: bus(1, 0.25, 0.3),
    voice: bus(1, 0, 0),
  };
  for (const id of BUSES) buses[id] = { ...buses[id], ...input.buses?.[id] };
  return {
    buses,
    reverb: { seconds: 1.8, damp: 5200, size: 1, predelay: 0.012, lowCut: 280, gain: 1, ...input.reverb },
    echo: { beats: 0.75, feedback: 0.42, lowCut: 450, highCut: 4800, gain: 0.8, ...input.echo },
    glue: input.glue ?? 0.5,
    push: input.push ?? 0,
    level: input.level ?? -8,
    eq: input.eq ?? [],
  };
}

// ---------------------------------------------------------------- mixer

const BLOCK = 256;
/** Gains and cutoffs are worked out this often, and ramp in between. */
const CONTROL = 32;

interface Voice {
  sound: Stereo;
  /** Track frame of its first sample. */
  start: number;
  /** Track frame by which it is silent, and the length of the fade there. */
  end: number;
  fade: number;
  gainLeft: number;
  gainRight: number;
  bus: number;
  reverb: number;
  echo: number;
}

interface BusState {
  id: BusId;
  settings: BusSettings;
  eq: Eq[];
  main: Stereo;
  reverb: Stereo;
  echo: Stereo;
  lastLane: number;
  lastDuck: number;
  /** Whether this block has sound here, and in the sends. */
  playing: boolean;
  sending: boolean;
  /** Blocks for which EQ and filters still ring after the last voice. */
  ringing: number;
  filters: Partial<Record<'lowpass' | 'highpass', Svf[]>>;
}

const block = (): Stereo => ({ left: new Float32Array(BLOCK), right: new Float32Array(BLOCK) });

function laneValue(points: LanePoint[], time: number, geometric: boolean): number {
  if (time <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i];
    if (time > t1) continue;
    const [t0, v0] = points[i - 1];
    const u = t1 > t0 ? (time - t0) / (t1 - t0) : 1;
    return geometric ? v0 * (v1 / v0) ** u : v0 + (v1 - v0) * u;
  }
  return points[points.length - 1][1];
}

/** Add the part of a voice that falls in this block. */
function addVoice(voice: Voice, target: Stereo, level: number, at: number, frames: number): void {
  const { left: sourceLeft, right: sourceRight } = voice.sound;
  const { left, right } = target;
  const gl = voice.gainLeft * level;
  const gr = voice.gainRight * level;
  const from = Math.max(0, voice.start - at);
  const to = Math.min(frames, voice.end - at);
  const plain = Math.max(from, Math.min(to, voice.end - voice.fade - at));
  const offset = at - voice.start;
  for (let i = from; i < plain; i++) {
    left[i] += sourceLeft[i + offset] * gl;
    right[i] += sourceRight[i + offset] * gr;
  }
  for (let i = plain; i < to; i++) {
    const g = (voice.end - at - i) / voice.fade;
    left[i] += sourceLeft[i + offset] * gl * g;
    right[i] += sourceRight[i + offset] * gr * g;
  }
}

/** Add `source` into `target` under a gain ramp. */
function addRamped(target: Stereo, source: Stereo, ramp: Float32Array, frames: number): void {
  const { left, right } = target;
  const { left: sourceLeft, right: sourceRight } = source;
  for (let i = 0; i < frames; i++) {
    left[i] += sourceLeft[i] * ramp[i];
    right[i] += sourceRight[i] * ramp[i];
  }
}

/** Write a straight line from just after `a` to `b` into part of `ramp`. */
function writeRamp(ramp: Float32Array, from: number, to: number, a: number, b: number): void {
  if (a === b) {
    ramp.fill(a, from, to);
    return;
  }
  const slope = (b - a) / (to - from);
  for (let i = from; i < to; i++) ramp[i] = a + slope * (i - from + 1);
}

function multiply(target: Float32Array, by: Float32Array, frames: number): void {
  for (let i = 0; i < frames; i++) target[i] *= by[i];
}

function silence(sound: Stereo): void {
  sound.left.fill(0);
  sound.right.fill(0);
}

/** Events in, dry stereo mix out. Knows nothing of loudness. */
class Mixer {
  readonly mix = block();
  /** The voice bus, kept apart so the master chain can't squash it. */
  readonly over = block();
  private readonly buses: BusState[];
  private readonly cache: SoundCache;
  private readonly reverbIn = block();
  private readonly echoIn = block();
  private readonly ramp = new Float32Array(BLOCK);
  private readonly duckRamp = new Float32Array(BLOCK);
  private readonly masterRamp = new Float32Array(BLOCK);
  private readonly reverb: Reverb;
  private readonly echo: Echo;
  private voices: Voice[] = [];
  private score: Score | null = null;
  private nextEvent = 0;
  private masterGain = 1;
  private masterFilters: BusState['filters'] = {};
  private kickAt = -1e12;
  private kickAmount = 0;
  private voiceAt = -1e12;
  private returnDuck = 1;
  private overDuck = 1;

  constructor(private readonly sampleRate: number, private readonly settings: MixSettings, maxFrames: number) {
    this.cache = new SoundCache(sampleRate, maxFrames);
    this.buses = BUSES.map((id) => ({
      id,
      settings: settings.buses[id],
      eq: settings.buses[id].eq.map((band) => new Eq(band, sampleRate)),
      main: block(),
      reverb: block(),
      echo: block(),
      lastLane: 1,
      lastDuck: 1,
      playing: false,
      sending: false,
      ringing: 0,
      filters: {},
    }));
    this.reverb = new Reverb(settings.reverb, sampleRate);
    this.echo = new Echo(sampleRate);
  }

  /** Begin a section. Events before `from` seconds are skipped. */
  begin(score: Score, from: number, clearTails = false): void {
    this.score = score;
    this.nextEvent = 0;
    // By frame, as `from` is one: an event between two frames belongs to the later section.
    const first = Math.round(from * this.sampleRate);
    while (this.nextEvent < score.events.length && Math.round(score.events[this.nextEvent].time * this.sampleRate) < first) this.nextEvent++;
    this.echo.set({ ...this.settings.echo, ...score.echo }, score.section.bpm);
    if (clearTails) {
      this.voices = this.voices.filter((voice) => BUSES[voice.bus] === 'voice');
      this.reverb.clear();
      this.echo.clear();
    }
    // Jump, don't ramp: a drop has to open in full on its first sample.
    for (const state of this.buses) {
      state.lastLane = this.lane(state.id, 'gain', from) ?? 1;
      state.filters = {};
    }
    this.masterGain = this.lane('master', 'gain', from) ?? 1;
    this.masterFilters = {};
  }

  private lane(target: LaneTarget, param: LaneParam, time: number): number | undefined {
    const points = this.score?.lanes.get(`${target}.${param}`);
    return points && laneValue(points, time, param !== 'gain');
  }

  private startVoices(blockEnd: number): void {
    const { events } = this.score as Score;
    const { sampleRate } = this;
    for (; this.nextEvent < events.length; this.nextEvent++) {
      const event = events[this.nextEvent];
      const start = Math.round(event.time * sampleRate);
      if (start >= blockEnd) break;
      const sound = this.cache.get(event.instrument, event.args);
      const natural = start + sound.left.length;
      const until = event.until === Infinity ? natural : Math.round(event.until * sampleRate);
      const angle = ((clamp(event.pan, -1, 1) + 1) * Math.PI) / 4;
      if (event.duck > 0) {
        if (event.bus === 'voice') this.voiceAt = start;
        else {
          this.kickAt = start;
          this.kickAmount = event.duck;
        }
      }
      if (until <= start || event.gain === 0) continue;
      this.voices.push({
        sound,
        start,
        end: Math.min(natural, until),
        fade: until < natural ? Math.min(until - start, Math.round(0.005 * sampleRate)) : 0,
        gainLeft: event.gain * Math.cos(angle) * Math.SQRT2,
        gainRight: event.gain * Math.sin(angle) * Math.SQRT2,
        bus: BUSES.indexOf(event.bus),
        reverb: event.reverb,
        echo: event.echo,
      });
    }
  }

  private mixVoice(voice: Voice, at: number, frames: number): void {
    const { main, reverb, echo } = this.buses[voice.bus];
    addVoice(voice, main, 1, at, frames);
    if (voice.reverb > 0) addVoice(voice, reverb, voice.reverb, at, frames);
    if (voice.echo > 0) addVoice(voice, echo, voice.echo, at, frames);
    const state = this.buses[voice.bus];
    state.playing = true;
    if (voice.reverb > 0 || voice.echo > 0) state.sending = true;
  }

  /** What is left of the level `frame - kick` after a kick. */
  private ducked(frame: number, depth: number, beats: number): number {
    const u = (frame - this.kickAt) / ((beats * 60 * this.sampleRate) / (this.score as Score).section.bpm);
    if (depth === 0 || u >= 1 || u < 0) return 1;
    return 1 - depth * this.kickAmount * (1 - u ** 1.6);
  }

  private filterBlock(
    filters: BusState['filters'], target: LaneTarget, at: number, frames: number, sounds: Stereo[],
  ): void {
    for (const type of ['lowpass', 'highpass'] as const) {
      if (!this.score?.lanes.has(`${target}.${type}`)) continue;
      const passes = type === 'lowpass' ? 2 : 1;
      const bank = (filters[type] ??= Array.from({ length: sounds.length * 2 * passes }, () => new Svf()));
      for (let c = 0; c < frames; c += CONTROL) {
        const cutoff = this.lane(target, type, (at + c) / this.sampleRate) as number;
        const stop = Math.min(frames, c + CONTROL);
        bank.forEach((svf, k) => svf.set(cutoff, k % passes === 0 ? 0.9 : 0.6, this.sampleRate));
        sounds.forEach((sound, s) => {
          for (let side = 0; side < 2; side++) {
            const x = side === 0 ? sound.left : sound.right;
            for (let p = 0; p < passes; p++) {
              const svf = bank[(s * 2 + side) * passes + p];
              for (let i = c; i < stop; i++) {
                svf.tick(x[i]);
                x[i] = type === 'lowpass' ? svf.low : svf.high;
              }
            }
          }
        });
      }
    }
  }

  /** Render `frames` (at most BLOCK) from track frame `at` into `mix` and `over`. */
  render(at: number, frames: number): void {
    const { mix, over, ramp, duckRamp, masterRamp, reverbIn, echoIn, sampleRate, settings } = this;
    this.startVoices(at + frames);
    for (const state of this.buses) {
      silence(state.main);
      if (state.sending || state.filters.lowpass || state.filters.highpass) {
        silence(state.reverb);
        silence(state.echo);
      }
      state.playing = state.sending = false;
    }
    silence(mix);
    silence(over);
    silence(reverbIn);
    silence(echoIn);
    for (const voice of this.voices) this.mixVoice(voice, at, frames);
    this.voices = this.voices.filter((voice) => voice.end > at + frames);

    for (const state of this.buses) {
      const { main, reverb, echo, settings: own } = state;
      state.ringing = state.playing ? 40 : state.ringing - 1;
      // An idle bus is skipped, but its gains keep moving for the next note.
      if (state.ringing <= 0) {
        state.lastLane = this.lane(state.id, 'gain', (at + frames) / sampleRate) ?? 1;
        state.lastDuck = this.ducked(at + frames, own.duck, own.duckBeats);
        continue;
      }
      this.filterBlock(state.filters, state.id, at, frames, [main, reverb, echo]);
      for (const band of state.eq) band.process(main.left, main.right, frames);
      if (own.drive > 0) {
        const k = 1 + own.drive * 2;
        for (const x of [main.left, main.right]) for (let i = 0; i < frames; i++) x[i] = Math.tanh(x[i] * k) / k ** 0.6;
      }
      for (let c = 0; c < frames; c += CONTROL) {
        const stop = Math.min(frames, c + CONTROL);
        const lane = this.lane(state.id, 'gain', (at + stop) / sampleRate) ?? 1;
        const duck = this.ducked(at + stop, own.duck, own.duckBeats);
        writeRamp(ramp, c, stop, state.lastLane * own.gain, lane * own.gain);
        writeRamp(duckRamp, c, stop, state.lastDuck, duck);
        state.lastLane = lane;
        state.lastDuck = duck;
      }
      multiply(duckRamp, ramp, frames);
      addRamped(state.id === 'voice' ? over : mix, main, duckRamp, frames);
      if (state.sending || state.filters.lowpass || state.filters.highpass) {
        addRamped(reverbIn, reverb, ramp, frames);
        addRamped(echoIn, echo, ramp, frames);
      }
    }

    // Returns pump with the music, so the tail breathes in time.
    this.reverb.process(reverbIn.left, reverbIn.right, frames);
    this.echo.process(echoIn.left, echoIn.right, frames);
    const { duck, duckBeats } = settings.buses.music;
    for (let c = 0; c < frames; c += CONTROL) {
      const stop = Math.min(frames, c + CONTROL);
      const time = (at + stop) / sampleRate;
      const returnDuck = this.ducked(at + stop, duck, duckBeats);
      const master = this.lane('master', 'gain', time) ?? 1;
      const since = (at + stop - this.voiceAt) / sampleRate;
      const overDuck = since < 0.13 ? 0.42 : Math.min(1, 0.42 + (since - 0.13) * 5);
      writeRamp(duckRamp, c, stop, this.returnDuck * settings.reverb.gain, returnDuck * settings.reverb.gain);
      writeRamp(ramp, c, stop, this.returnDuck * settings.echo.gain, returnDuck * settings.echo.gain);
      writeRamp(masterRamp, c, stop, this.masterGain * this.overDuck, master * overDuck);
      this.returnDuck = returnDuck;
      this.masterGain = master;
      this.overDuck = overDuck;
    }
    addRamped(mix, reverbIn, duckRamp, frames);
    addRamped(mix, echoIn, ramp, frames);
    multiply(mix.left, masterRamp, frames);
    multiply(mix.right, masterRamp, frames);
    this.filterBlock(this.masterFilters, 'master', at, frames, [mix]);
  }
}

// ---------------------------------------------------------------- master

/** Linear up to here, then rounds off to full scale. */
const CLIP_KNEE = 0.7;

class Master {
  private readonly lowCut: Eq;
  private readonly sideCut: Eq;
  private readonly tone: Eq[];
  private readonly detector: Eq;
  private readonly limiter: Limiter;
  private readonly key = block();
  private readonly push: number;
  private power = 0;
  private gain = 1;

  constructor(private readonly sampleRate: number, private readonly settings: MixSettings) {
    this.lowCut = new Eq({ type: 'highpass', frequency: 28 }, sampleRate);
    this.sideCut = new Eq({ type: 'highpass', frequency: 130 }, sampleRate);
    this.detector = new Eq({ type: 'highpass', frequency: 110 }, sampleRate);
    this.tone = settings.eq.map((band) => new Eq(band, sampleRate));
    this.limiter = new Limiter(db(-1.28), sampleRate);
    this.push = db(settings.push);
  }

  get latency(): number {
    return this.limiter.latency;
  }

  /** Works in place on `mix`, then lays `over` on top before the limiter. */
  process(mix: Stereo, over: Stereo, level: number, frames: number): void {
    const { left, right } = mix;
    const { key, sampleRate, settings } = this;
    this.lowCut.process(left, right, frames);
    // Mono bass: it sums cleanly on a phone and hits harder on a club system.
    for (let i = 0; i < frames; i++) {
      key.left[i] = (left[i] + right[i]) * 0.5 * level;
      key.right[i] = (left[i] - right[i]) * 0.5 * level;
    }
    this.sideCut.process(key.right, key.right, frames);
    for (let i = 0; i < frames; i++) {
      left[i] = key.left[i] + key.right[i];
      right[i] = key.left[i] - key.right[i];
    }
    for (const band of this.tone) band.process(left, right, frames);

    this.detector.process(key.left, key.left, frames);
    for (let c = 0; c < frames; c += CONTROL) {
      const stop = Math.min(frames, c + CONTROL);
      let sum = 0;
      for (let i = c; i < stop; i++) sum += key.left[i] * key.left[i];
      const power = sum / (stop - c);
      // Slow to grab, so the first hit of a drop comes through whole.
      const tau = power > this.power ? 0.03 : 0.2;
      this.power += (power - this.power) * (1 - Math.exp(-(stop - c) / (tau * sampleRate)));
      const overDb = 10 * Math.log10(this.power + 1e-9) + 17;
      const gain = overDb > 0 ? db(-overDb * 0.4 * settings.glue) : 1;
      for (let i = c; i < stop; i++) {
        const g = (this.gain + ((gain - this.gain) * (i - c + 1)) / (stop - c)) * this.push;
        for (const x of [left, right]) {
          const v = x[i] * g;
          const a = Math.abs(v);
          x[i] = a < CLIP_KNEE ? v : Math.sign(v) * (CLIP_KNEE + (1 - CLIP_KNEE) * Math.tanh((a - CLIP_KNEE) / (1 - CLIP_KNEE)));
        }
      }
      this.gain = gain;
    }
    for (let i = 0; i < frames; i++) {
      left[i] += over.left[i];
      right[i] += over.right[i];
    }
    this.limiter.process(left, right, frames);
  }
}

// ---------------------------------------------------------------- track

export interface RendererOptions {
  grid: Grid;
  sampleRate: number;
  mix: MixSettings;
  /** Write one section. Must give the same score every time it is asked. */
  compose(index: number): Score;
  /** Seconds into the track at which the first frame is wanted. */
  from?: number;
  /** Memory for finished one-shots. */
  cacheBytes?: number;
}

/** Loudness of a work section in the finished track, LUFS. */
const WORK_LOUDNESS = -12.2;
/** Loudness is measured at a low rate: it only has to be right to a decibel. */
const METER_RATE = 16000;
const METER_SECONDS = 2.4;
const SILENCE = block();
/**
 * Measuring takes longer than making the first sound. So a track starts at its
 * style's usual level, and after this many seconds glides to the measured one.
 */
const MEASURE_AFTER = 1;
const GLIDE_SECONDS = 1.5;

/** Streams a whole track, one section at a time. */
export class Renderer {
  readonly totalFrames: number;
  private readonly mixer: Mixer;
  private readonly master: Master;
  private readonly starts: number[];
  private readonly levels = new Map<number, number>();
  private readonly scores = new Map<number, Score>();
  private index = -1;
  private level: number;
  private readonly measureAt: number;
  private readonly glide: number;
  private measured = false;
  /** Next frame the mixer will make, and the next one the caller gets. */
  private at: number;
  private outAt: number;
  private pending: Stereo = { left: new Float32Array(0), right: new Float32Array(0) };
  private pendingAt = 0;
  private skip: number;

  constructor(private readonly options: RendererOptions) {
    const { grid, sampleRate, mix, from = 0, cacheBytes = 96e6 } = options;
    this.totalFrames = Math.round(grid.seconds * sampleRate);
    this.starts = grid.sections.map((section) => Math.round(section.startSec * sampleRate));
    this.mixer = new Mixer(sampleRate, mix, cacheBytes / 8);
    this.master = new Master(sampleRate, mix);
    this.level = db(mix.level);
    this.glide = 1 - Math.exp((-3 * BLOCK) / (GLIDE_SECONDS * sampleRate));
    this.outAt = clamp(Math.round(from * sampleRate), 0, this.totalFrames);

    // Start a little early so tails and the compressor have settled.
    const index = Math.max(0, this.sectionAt(this.outAt));
    const section = grid.sections[index];
    const early = section ? Math.max(0, this.outAt - Math.round((120 / section.bpm) * sampleRate)) : 0;
    const first = Math.max(0, this.sectionAt(early));
    this.at = section ? this.starts[first] + Math.floor((early - this.starts[first]) / BLOCK) * BLOCK : 0;
    this.skip = this.outAt - this.at + this.master.latency;
    this.measureAt = this.outAt + Math.round(MEASURE_AFTER * sampleRate);
  }

  private sectionAt(frame: number): number {
    let index = -1;
    while (index + 1 < this.starts.length && this.starts[index + 1] <= frame) index++;
    return index;
  }

  private scoreOf(index: number): Score {
    let score = this.scores.get(index);
    if (!score) {
      score = this.options.compose(index);
      score.events.sort((a, b) => a.time - b.time);
      this.scores.set(index, score);
    }
    return score;
  }

  /**
   * Gain that brings a section to the common loudness, so a sparse scene and
   * a dense one, and one style and another, feel equally loud. Sections
   * between work take the gain of the work ahead: the contrast a style writes
   * is the contrast that is heard.
   */
  private levelOf(index: number): number {
    const { sections } = this.options.grid;
    let from = index;
    while (from < sections.length && sections[from].kind !== 'work') from++;
    if (from === sections.length) for (from = index; from > 0 && sections[from].kind !== 'work'; ) from--;
    let level = this.levels.get(from);
    if (level === undefined) {
      const section = sections[from];
      // Without a work section there is nothing to match, so play it lower.
      const target = WORK_LOUDNESS - (section.kind === 'work' ? 1.5 * (1 - clamp(section.intensity, 0, 1)) : 4);
      level = this.measure(this.scoreOf(from), target);
      this.levels.set(from, level);
    }
    return level;
  }

  /** The gain at which a section leaves the master chain at `target` LUFS. */
  private measure(score: Score, target: number): number {
    const { mix } = this.options;
    const { section } = score;
    const length = section.endSec - section.startSec;
    const quiet = { ...score, events: score.events.filter((event) => event.bus !== 'voice') };
    const mixer = new Mixer(METER_RATE, mix, 4e6);
    const parts: { level: number; blocks: Stereo[] }[] = [];
    for (const share of length > 3 * METER_SECONDS ? [0, 0.55] : [0]) {
      const bar = 240 / section.bpm;
      const start = section.startSec + Math.floor((share * length) / bar) * bar;
      const meter = new LoudnessMeter(METER_RATE);
      const blocks: Stereo[] = [];
      mixer.begin(quiet, start);
      let frame = Math.round(start * METER_RATE);
      const stop = Math.round(Math.min(section.endSec, start + METER_SECONDS) * METER_RATE);
      while (frame < stop) {
        const frames = Math.min(BLOCK, stop - frame);
        mixer.render(frame, frames);
        meter.push(mixer.mix.left, mixer.mix.right, frames);
        blocks.push({ left: mixer.mix.left.slice(0, frames), right: mixer.mix.right.slice(0, frames) });
        frame += frames;
      }
      parts.push({ level: meter.integrated(), blocks });
    }
    const level = Math.max(...parts.map((part) => part.level));
    if (level < -60) return 1;
    // A part far below the loudest is a hole the style wrote on purpose.
    const typical = parts.filter((part) => part.level > level - 3).flatMap((part) => part.blocks);

    // The master takes some of the level back, more the harder it is driven,
    // so play those parts through it and correct by what comes out.
    let gain = target - level;
    const out = block();
    for (let pass = 0; pass < 2; pass++) {
      const master = new Master(METER_RATE, mix);
      const meter = new LoudnessMeter(METER_RATE);
      for (const { left, right } of typical) {
        out.left.set(left);
        out.right.set(right);
        master.process(out, SILENCE, db(gain), left.length);
        meter.push(out.left, out.right, left.length);
      }
      gain = clamp(gain + (target - meter.integrated()) * 1.15, target - level - 12, target - level + 12);
    }
    return db(clamp(gain, -30, 24));
  }

  /** Make one block and add it to `pending`. */
  private advance(): void {
    const { grid, sampleRate } = this.options;
    let frames = BLOCK;
    if (this.at < this.totalFrames) {
      const index = this.sectionAt(this.at);
      if (index !== this.index) {
        this.index = index;
        this.mixer.begin(this.scoreOf(index), this.at / sampleRate, this.scores.get(index - 1)?.air);
        for (const key of this.scores.keys()) if (key < index) this.scores.delete(key);
        if (this.measured) this.level = this.levelOf(index);
      }
      if (!this.measured && this.at >= this.measureAt) {
        this.level += (this.levelOf(index) - this.level) * this.glide;
        this.measured = this.at >= this.measureAt + GLIDE_SECONDS * 2 * sampleRate;
      }
      const end = index + 1 < grid.sections.length ? this.starts[index + 1] : this.totalFrames;
      frames = Math.min(BLOCK, end - this.at);
      this.mixer.render(this.at, frames);
    } else {
      // Past the end: push silence to empty the limiter.
      for (const x of [this.mixer.mix, this.mixer.over]) {
        x.left.fill(0);
        x.right.fill(0);
      }
    }
    this.at += frames;
    this.master.process(this.mixer.mix, this.mixer.over, this.level, frames);
    const drop = Math.min(this.skip, frames);
    this.skip -= drop;
    this.pending = {
      left: this.mixer.mix.left.slice(drop, frames),
      right: this.mixer.mix.right.slice(drop, frames),
    };
    this.pendingAt = 0;
  }

  next(frames: number): AudioBlock | null {
    const wanted = Math.min(Math.floor(frames), this.totalFrames - this.outAt);
    if (!(wanted > 0)) return null;
    const out: AudioBlock = { left: new Float32Array(wanted), right: new Float32Array(wanted) };
    let filled = 0;
    while (filled < wanted) {
      if (this.pendingAt >= this.pending.left.length) this.advance();
      const n = Math.min(wanted - filled, this.pending.left.length - this.pendingAt);
      out.left.set(this.pending.left.subarray(this.pendingAt, this.pendingAt + n), filled);
      out.right.set(this.pending.right.subarray(this.pendingAt, this.pendingAt + n), filled);
      this.pendingAt += n;
      filled += n;
    }
    // A last few milliseconds of fade, so the file never ends on a click.
    const fade = Math.round(0.02 * this.options.sampleRate);
    for (let i = Math.max(0, this.totalFrames - fade - this.outAt); i < wanted; i++) {
      const g = (this.totalFrames - this.outAt - i) / fade;
      out.left[i] *= g;
      out.right[i] *= g;
    }
    this.outAt += wanted;
    return out;
  }
}
