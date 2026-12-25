/**
 * MusicPlayer (web): plays a track that is still being written.
 *
 * A worker renders the track in blocks of a quarter second. The player books
 * each block on the audio clock a few seconds ahead, on whole sample frames,
 * so blocks join without a seam however busy the page is.
 *
 * It has two ways to run:
 *   - `playFrom(sec)`: the player is the clock. Used by the Class music screen.
 *   - `follow(origin)`: the caller is the clock. The workout timer says at
 *     which audio time second 0 of the track belongs, on every tick. A small
 *     difference (two clocks drifting) is closed by playing a little faster
 *     or slower; a large one (pause, resume, skip) is a jump.
 *
 * The music has its own output bus. The limiter of the beeps is set for
 * single beeps and would pump on music; the engine already masters each
 * track below full scale, and the bus leaves room for a beep on top.
 */

import type { Grid } from '../music/types';
import type { FromWorker, ToWorker, TrackSpec } from './musicProtocol';

export type { TrackSpec } from './musicProtocol';

export const MUSIC_SUPPORTED = true;

/** Level of the bus at full volume. Leaves room for a beep on a ducked drop. */
const BUS_GAIN = 0.8;

/**
 * Booked ahead of the playhead (s), with the page visible and hidden. What
 * is booked can't follow the clock any more, so no more than needed.
 */
const BOOK_AHEAD = 1;
const BOOK_AHEAD_HIDDEN = 12;

/** Rendered ahead of the playhead (s). */
const RENDER_AHEAD = 20;

/** Rendered before standalone playback starts, so it does not run dry (s). */
const START_BUFFER = 0.5;

/** Of the next section, kept ready for a skip (s). */
const SKIP_READY = 3;

/** Played sound kept, so a resume goes on from where it stopped (s). */
const KEEP_BEHIND = 3;

/** The earliest a sound can be booked from now (s). */
const LEAD = 0.01;

/** Origins that differ by more than this are a jump, not drift (s). */
const JUMP = 0.04;

/** Drift below this is left alone (s): it is the noise of the clocks. */
const DRIFT_IGNORED = 0.003;

/**
 * Largest change of speed used to close drift: 7 cents, not heard as pitch.
 * After a slip of the audio clock (a busy machine) a little more for a
 * moment, so that the next drop is on time again.
 */
const MAX_STRETCH = 0.004;
const MAX_STRETCH_SLIP = 0.01;
const SLIP = 0.008;

/**
 * A jump that lands this short after a section start plays it from beat one
 * and catches up, because losing the first kick is worse than being a moment
 * late (s).
 */
const CATCH_DOWNBEAT = 0.08;

const FADE_OUT = 0.04;
const FADE_IN = 0.015;

/** Shape of a duck under a beep (s). */
const DUCK_BEFORE = 0.05;
const DUCK_ATTACK = 0.03;
const DUCK_RELEASE = 0.12;
const DUCK_AHEAD = 1.5;

const PUMP_MS = 100;

interface Block {
  frame: number;
  buffer: AudioBuffer;
}

interface Stream {
  id: number;
  spec: TrackSpec;
  fromFrame: number;
  blocks: Block[];
  /** First frame that has not arrived yet. */
  headFrame: number;
  untilFrame: number;
  priority: number;
  ended: boolean;
}

/** One uninterrupted stretch of playback. */
interface Run {
  stream: Stream;
  gain: GainNode;
  /** Audio time of second 0 of the track. */
  origin: number;
  /** True when the player may move the origin (playFrom). */
  floating: boolean;
  nextFrame: number;
  /** Audio time of `nextFrame`, in frames of the audio clock. */
  nextWhen: number;
  sources: Array<{ node: AudioBufferSourceNode; until: number }>;
}

/** A moment at which something else must be heard over the music. */
export interface DuckWindow {
  id: string;
  /** Audio time. */
  at: number;
  /** How long it sounds (s). */
  hold: number;
  /** Level of the music under it, 0..1. */
  level: number;
}

export type PlayerState = 'idle' | 'loading' | 'playing' | 'ended';

export interface ExportHandle {
  /** The finished MP3 file, or null when cancelled. */
  file: Promise<Uint8Array<ArrayBuffer> | null>;
  cancel: () => void;
}

export interface MusicPlayerOptions {
  /** Use this context instead of making one. It is not closed on dispose. */
  context?: AudioContext;
  /** Where the music goes. The speakers of the context when left out. */
  destination?: AudioNode;
  /** Keep the start of the next section ready, for a skip. */
  prepareSkips?: boolean;
  createWorker?: () => Worker;
  onState?: (state: PlayerState) => void;
  onGrid?: (grid: Grid) => void;
  onError?: (message: string) => void;
}

/** Metro turns this form into a separate worker bundle. */
export function createMusicWorker(): Worker {
  return new Worker(new URL('./musicWorker', window.location.href));
}

function sameSpec(a: TrackSpec, b: TrackSpec): boolean {
  return (
    a.plan === b.plan && a.style === b.style && a.seed === b.seed && a.countdown === b.countdown
  );
}

export class MusicPlayer {
  readonly context: AudioContext;
  private readonly ownsContext: boolean;
  private readonly bus: GainNode;
  private readonly beepDuck: GainNode;
  private readonly voiceDuck: GainNode;
  private readonly worker: Worker;
  private readonly timer: ReturnType<typeof setInterval>;

  private spec: TrackSpec | null = null;
  private streams = new Map<number, Stream>();
  private nextId = 1;
  private run: Run | null = null;

  /** Where playback goes as soon as there is sound for it. */
  private wanted:
    | { kind: 'from'; sec: number; shift?: number }
    | { kind: 'follow'; origin: number }
    | null = null;
  private untilSec: number | null = null;
  private skipStream: { stream: Stream; section: number } | null = null;
  private ducks = new Map<string, number>();
  private state: PlayerState = 'idle';
  private volume = 1;
  private disposed = false;

  grid: Grid | null = null;

  constructor(private readonly options: MusicPlayerOptions = {}) {
    this.ownsContext = !options.context;
    this.context = options.context ?? new AudioContext({ latencyHint: 'playback' });
    const ctx = this.context;

    this.bus = ctx.createGain();
    this.bus.gain.value = BUS_GAIN;
    this.beepDuck = ctx.createGain();
    this.voiceDuck = ctx.createGain();
    this.beepDuck.connect(this.voiceDuck);
    this.voiceDuck.connect(this.bus);
    this.bus.connect(options.destination ?? ctx.destination);

    this.worker = (options.createWorker ?? createMusicWorker)();
    this.worker.onmessage = (event: MessageEvent<FromWorker>) => this.receive(event.data);
    this.worker.onerror = (event) => {
      this.options.onError?.(event.message || 'The music could not start.');
    };
    this.timer = setInterval(() => this.pump(), PUMP_MS);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility);
    }
  }

  // -----------------------------------------------------------------------
  // Track
  // -----------------------------------------------------------------------

  /**
   * Choose the track. What is playing goes on until the new track has sound
   * for the same place, so a new style takes over without a hole.
   *
   * @param shift Standalone playback goes on this much further in the new
   *              track (s), for when the plan before the playhead changed.
   */
  load(spec: TrackSpec, shift: number = 0): void {
    if (this.spec && sameSpec(this.spec, spec)) return;
    this.spec = spec;
    this.dropSkipStream();
    for (const stream of [...this.streams.values()]) {
      if (stream !== this.run?.stream) this.close(stream);
    }
    if (this.wanted?.kind === 'from') {
      // Not there yet: the change moves the place it is going to.
      this.wanted.sec += shift;
      this.wanted.shift = (this.wanted.shift ?? 0) + shift;
    } else if (this.run && !this.wanted) {
      this.wanted = this.run.floating
        ? { kind: 'from', sec: this.positionOf(this.run) + shift, shift }
        : { kind: 'follow', origin: this.run.origin };
    }
    this.pump();
  }

  /** Render the sound at `sec` now, so that playback can start there at once. */
  prepare(sec: number): void {
    if (!this.spec) return;
    this.streamAt(Math.round(sec * this.context.sampleRate), 0);
  }

  // -----------------------------------------------------------------------
  // Transport
  // -----------------------------------------------------------------------

  /** Play from `sec` as soon as there is sound for it. */
  playFrom(sec: number): void {
    const end = this.grid ? this.grid.seconds : Infinity;
    this.untilSec = null;
    this.stopRun(FADE_OUT);
    this.wanted = { kind: 'from', sec: Math.max(0, Math.min(sec, end - 0.1)) };
    this.setState('loading');
    this.pump();
  }

  /** Stop. The sound already rendered is kept for a resume. */
  pause(): void {
    this.wanted = null;
    this.stopRun(FADE_OUT);
    this.setState('idle');
  }

  /**
   * Play so that second 0 of the track is at audio time `origin`; null for
   * silence. Safe to call on every tick.
   *
   * @param untilSec Second of the track after which nothing may sound.
   */
  follow(origin: number | null, untilSec: number | null = null, fade: number = FADE_OUT): void {
    if (origin === null) {
      if (this.run || this.wanted) {
        this.wanted = null;
        this.stopRun(fade);
        this.setState('idle');
      }
      return;
    }

    if (this.run && Math.abs(origin - this.run.origin) <= JUMP) {
      this.run.origin = origin;
      if (this.wanted) this.wanted = { kind: 'follow', origin };
      if (untilSec !== this.untilSec) {
        this.untilSec = untilSec;
        this.applyUntil(this.run);
      }
      return;
    }

    this.untilSec = untilSec;
    if (untilSec !== null && this.context.currentTime - origin >= untilSec) return;
    if (this.wanted?.kind === 'follow' && Math.abs(origin - this.wanted.origin) <= JUMP) {
      this.wanted.origin = origin;
      return;
    }

    this.stopRun(FADE_OUT);
    this.wanted = { kind: 'follow', origin };
    this.setState('loading');
    this.pump();
  }

  /** The second of the track that is heard now, or null when nothing plays. */
  position(): number | null {
    if (this.run) return Math.max(0, this.positionOf(this.run));
    if (this.wanted?.kind === 'from') return this.wanted.sec;
    return null;
  }

  /** 0..1. A short ramp, so a change does not click. */
  setVolume(volume: number): void {
    if (volume === this.volume) return;
    this.volume = volume;
    this.bus.gain.setTargetAtTime(BUS_GAIN * volume, this.context.currentTime, 0.02);
  }

  // -----------------------------------------------------------------------
  // Ducking
  // -----------------------------------------------------------------------

  /** Make room for these beeps, and for no others that are still ahead. */
  setDucks(windows: DuckWindow[]): void {
    const now = this.context.currentTime;
    const gain = this.beepDuck.gain;
    const planned = new Map(windows.map((w) => [w.id, w]));

    let stale = false;
    for (const [id, at] of this.ducks) {
      const window = planned.get(id);
      if (at < now) {
        if (!window) this.ducks.delete(id);
      } else if (!window || Math.abs(window.at - at) > 0.02) {
        stale = true;
      }
    }
    if (stale) {
      gain.cancelScheduledValues(now);
      gain.setTargetAtTime(1, now, 0.02);
      for (const [id, at] of [...this.ducks]) if (at >= now) this.ducks.delete(id);
    }

    for (const { id, at, hold, level } of windows) {
      if (this.ducks.has(id) || at > now + DUCK_AHEAD || at + hold < now) continue;
      this.ducks.set(id, at);
      const down = Math.max(now, at - DUCK_BEFORE);
      // A start or a skip has its beep at once: be down before the drop is.
      const attack = down === now ? LEAD / 5 : DUCK_ATTACK / 3;
      gain.setTargetAtTime(level, down, attack);
      gain.setTargetAtTime(1, Math.max(down, at + hold), DUCK_RELEASE / 3);
    }
  }

  /** Make room for a voice that starts about now. */
  duckForVoice(seconds: number, level: number): void {
    const now = this.context.currentTime;
    const gain = this.voiceDuck.gain;
    gain.cancelScheduledValues(now);
    gain.setTargetAtTime(level, now, 0.05);
    gain.setTargetAtTime(1, now + seconds, 0.12);
  }

  // -----------------------------------------------------------------------
  // Files
  // -----------------------------------------------------------------------

  /**
   * Render the whole track to MP3. Uses a worker of its own, so the music
   * that is playing keeps its share of the processor.
   */
  exportMp3(onProgress: (done: number) => void, kbps = 192): ExportHandle {
    const spec = this.spec;
    if (!spec) return { file: Promise.resolve(null), cancel: () => {} };

    const worker = (this.options.createWorker ?? createMusicWorker)();
    let finish: (data: Uint8Array<ArrayBuffer> | null) => void = () => {};
    const file = new Promise<Uint8Array<ArrayBuffer> | null>((resolve, reject) => {
      finish = resolve;
      worker.onerror = (event) => reject(new Error(event.message));
      worker.onmessage = (event: MessageEvent<FromWorker>) => {
        const message = event.data;
        if (message.type === 'progress') onProgress(message.done);
        else if (message.type === 'file') resolve(message.data);
        else if (message.type === 'error') reject(new Error(message.message));
      };
    }).finally(() => worker.terminate());

    const request: ToWorker = { type: 'export', job: 1, spec, sampleRate: 44100, kbps };
    worker.postMessage(request);
    return { file, cancel: () => finish(null) };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.timer);
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
    this.wanted = null;
    this.stopRun(0);
    this.worker.terminate();
    this.bus.disconnect();
    if (this.ownsContext) await this.context.close().catch(() => {});
  }

  // -----------------------------------------------------------------------
  // Streams
  // -----------------------------------------------------------------------

  private send(message: ToWorker): void {
    this.worker.postMessage(message);
  }

  /** The stream that has, or is about to have, `frame`. Opens one if needed. */
  private streamAt(frame: number, priority: number): Stream {
    const rate = this.context.sampleRate;
    const spec = this.spec as TrackSpec;
    let found: Stream | null = null;
    for (const stream of this.streams.values()) {
      if (!sameSpec(stream.spec, spec)) continue;
      const first = stream.blocks.length > 0 ? stream.blocks[0].frame : stream.fromFrame;
      // A little past the head is worth waiting for: rendering runs faster
      // than a new stream starts.
      if (frame >= first && frame <= stream.headFrame + rate) found = stream;
    }
    if (!found) {
      const length = priority === 0 ? RENDER_AHEAD : SKIP_READY;
      found = {
        id: this.nextId++,
        spec,
        fromFrame: frame,
        blocks: [],
        headFrame: frame,
        untilFrame: frame + Math.round(length * rate),
        priority,
        ended: false,
      };
      this.streams.set(found.id, found);
      this.send({
        type: 'open',
        stream: found.id,
        spec,
        sampleRate: rate,
        fromFrame: frame,
        untilFrame: found.untilFrame,
        priority,
      });
    } else if (priority === 0 && found.untilFrame < frame + START_BUFFER * 2 * rate) {
      // It was kept ready for a skip and had stopped after a few seconds.
      this.extend(found, frame + RENDER_AHEAD * rate);
    }
    return found;
  }

  private extend(stream: Stream, untilFrame: number): void {
    stream.untilFrame = untilFrame;
    this.send({ type: 'extend', stream: stream.id, untilFrame, priority: 0 });
  }

  private close(stream: Stream): void {
    this.streams.delete(stream.id);
    this.send({ type: 'close', stream: stream.id });
  }

  private dropSkipStream(): void {
    const skip = this.skipStream;
    this.skipStream = null;
    if (skip && skip.stream !== this.run?.stream && this.streams.has(skip.stream.id)) {
      this.close(skip.stream);
    }
  }

  private receive(message: FromWorker): void {
    if (this.disposed) return;
    switch (message.type) {
      case 'opened': {
        const stream = this.streams.get(message.stream);
        if (stream && this.spec && sameSpec(stream.spec, this.spec)) {
          this.grid = message.grid;
          this.options.onGrid?.(message.grid);
        }
        break;
      }
      case 'block': {
        const stream = this.streams.get(message.stream);
        if (!stream) return;
        const buffer = this.context.createBuffer(
          2,
          message.left.length,
          this.context.sampleRate,
        );
        buffer.copyToChannel(message.left, 0);
        buffer.copyToChannel(message.right, 1);
        stream.blocks.push({ frame: message.frame, buffer });
        stream.headFrame = message.frame + message.left.length;
        this.pump();
        break;
      }
      case 'end': {
        const stream = this.streams.get(message.stream);
        if (stream) stream.ended = true;
        this.pump();
        break;
      }
      case 'error': {
        if (message.stream !== undefined) this.streams.delete(message.stream);
        this.options.onError?.(message.message);
        break;
      }
    }
  }

  // -----------------------------------------------------------------------
  // Booking
  // -----------------------------------------------------------------------

  private onVisibility = (): void => this.pump();

  private setState(state: PlayerState): void {
    if (state === this.state) return;
    this.state = state;
    this.options.onState?.(state);
  }

  private positionOf(run: Run): number {
    return this.context.currentTime - run.origin;
  }

  private pump(): void {
    if (this.disposed || !this.spec || this.context.state !== 'running') return;
    if (this.wanted) this.tryStart();
    if (this.run) this.book(this.run);
  }

  /** Go to the wanted place if there is sound for it. */
  private tryStart(): void {
    const wanted = this.wanted;
    if (!wanted) return;
    const rate = this.context.sampleRate;
    const now = this.context.currentTime + LEAD;

    if (wanted.kind === 'from') {
      // A track that takes over from another one goes on where that one is.
      const sec = this.run
        ? Math.max(0, now - this.run.origin + (wanted.shift ?? 0))
        : wanted.sec;
      const frame = Math.round(sec * rate);
      const stream = this.streamAt(frame, 0);
      if (stream.headFrame - frame < START_BUFFER * rate && !stream.ended) return;
      this.begin(stream, frame, now, now - sec, true);
      return;
    }

    let sec = now - wanted.origin;
    let when = now;
    if (sec < 0) {
      // The track starts in a moment.
      sec = 0;
      when = wanted.origin;
    }
    const section = this.grid?.sections.find(
      (s) => sec >= s.startSec && sec - s.startSec <= CATCH_DOWNBEAT,
    );
    if (section) sec = section.startSec;
    const frame = Math.round(sec * rate);
    const stream = this.streamAt(frame, 0);
    if (stream.headFrame <= frame) {
      if (stream.ended) this.wanted = null;
      return;
    }
    this.begin(stream, frame, when, wanted.origin, false);
  }

  private begin(
    stream: Stream,
    frame: number,
    when: number,
    origin: number,
    floating: boolean,
  ): void {
    const ctx = this.context;
    const rate = ctx.sampleRate;
    if (this.run) this.stopRun(FADE_OUT);
    this.wanted = null;
    stream.priority = 0;
    if (this.skipStream?.stream === stream) this.skipStream = null;

    const nextWhen = Math.round(when * rate);
    const at = nextWhen / rate;
    const sec = frame / rate;
    const downbeat = this.grid?.sections.some((s) => Math.abs(s.startSec - sec) < 0.001);
    const gain = ctx.createGain();
    // A section starts at full level: its first kick is the point of it.
    if (!downbeat) {
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(1, at + FADE_IN);
    }
    gain.connect(this.beepDuck);

    this.run = {
      stream,
      gain,
      origin: floating ? at - sec : origin,
      floating,
      nextFrame: frame,
      nextWhen,
      sources: [],
    };
    if (this.untilSec !== null) this.applyUntil(this.run);
    for (const other of [...this.streams.values()]) {
      if (other !== stream && other !== this.skipStream?.stream) this.close(other);
    }
    this.setState('playing');
  }

  /** Silence from `untilSec` on, also for sound that is already booked. */
  private applyUntil(run: Run): void {
    const now = this.context.currentTime;
    const gain = run.gain.gain;
    if (this.untilSec === null) {
      gain.cancelScheduledValues(now);
      gain.setTargetAtTime(1, now, 0.005);
      return;
    }
    const end = run.origin + this.untilSec;
    if (end <= now) return;
    gain.setTargetAtTime(0, Math.max(now, end - 0.03), 0.006);
  }

  private stopRun(fade: number): void {
    const run = this.run;
    this.run = null;
    if (!run) return;
    const now = this.context.currentTime;
    const gain = run.gain.gain;
    const level = gain.value;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(level, now);
    gain.linearRampToValueAtTime(0, now + fade);
    for (const { node } of run.sources) {
      try {
        node.stop(now + fade + 0.01);
      } catch {
        // Already ended.
      }
    }
    setTimeout(() => run.gain.disconnect(), (fade + 0.5) * 1000);
  }

  private book(run: Run): void {
    const ctx = this.context;
    const rate = ctx.sampleRate;
    const now = ctx.currentTime;
    const { stream } = run;
    const hidden = typeof document !== 'undefined' && document.hidden;
    const horizon = (now + (hidden ? BOOK_AHEAD_HIDDEN : BOOK_AHEAD)) * rate;

    run.sources = run.sources.filter((source) => source.until > now);

    while (run.nextWhen < horizon && run.nextFrame < stream.headFrame) {
      if (run.nextWhen < now * rate) {
        // Rendering fell behind and the moment has passed.
        const late = Math.ceil((now + LEAD) * rate) - run.nextWhen;
        run.nextWhen += late;
        if (run.floating) run.origin += late / rate;
        else run.nextFrame += late;
        continue;
      }

      const block = stream.blocks.find(
        (b) => run.nextFrame >= b.frame && run.nextFrame < b.frame + b.buffer.length,
      );
      if (!block) break;

      const offset = run.nextFrame - block.frame;
      const frames = block.buffer.length - offset;

      // Where this block belongs, against where the last one ends. The gap
      // is closed by whole frames, so the next block starts on a frame too.
      const error = run.origin * rate + run.nextFrame - run.nextWhen;
      const stretch = Math.abs(error) > SLIP * rate ? MAX_STRETCH_SLIP : MAX_STRETCH;
      const most = Math.floor(frames * stretch);
      const shift =
        Math.abs(error) < DRIFT_IGNORED * rate
          ? 0
          : Math.max(-most, Math.min(most, Math.round(error)));
      const length = frames + shift;

      const node = ctx.createBufferSource();
      node.buffer = block.buffer;
      if (shift !== 0) node.playbackRate.value = frames / length;
      node.connect(run.gain);
      node.start(run.nextWhen / rate, offset / rate);

      run.nextFrame += frames;
      run.nextWhen += length;
      run.sources.push({ node, until: run.nextWhen / rate });
    }

    const heard = Math.round((now - run.origin) * rate);
    while (
      stream.blocks.length > 0 &&
      stream.blocks[0].frame + stream.blocks[0].buffer.length < heard - KEEP_BEHIND * rate
    ) {
      stream.blocks.shift();
    }

    if (stream.ended && run.nextFrame >= stream.headFrame) {
      if (now * rate >= run.nextWhen) {
        this.stopRun(0);
        this.setState('ended');
      }
      return;
    }

    const wantedHead = heard + RENDER_AHEAD * rate;
    if (wantedHead > stream.untilFrame + rate) {
      this.extend(stream, wantedHead);
    }

    if (this.options.prepareSkips && !this.wanted) this.prepareSkip(now - run.origin);
  }

  /** Keep the first seconds of the section after this one ready. */
  private prepareSkip(sec: number): void {
    const sections = this.grid?.sections;
    if (!sections) return;
    const next = sections.findIndex((s) => s.startSec > sec);
    if (next === (this.skipStream?.section ?? -1)) return;
    this.dropSkipStream();
    if (next < 0) return;
    const frame = Math.round(sections[next].startSec * this.context.sampleRate);
    this.skipStream = { stream: this.streamAt(frame, 1), section: next };
  }
}

/** Null where the browser cannot play class music. Same on native. */
export function createMusicPlayer(options: MusicPlayerOptions): MusicPlayer | null {
  if (typeof Worker === 'undefined' || typeof AudioContext === 'undefined') return null;
  return new MusicPlayer(options);
}
