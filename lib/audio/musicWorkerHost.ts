/**
 * The worker's side of the music player: renders streams in small blocks,
 * most urgent first, and encodes MP3 files.
 *
 * Kept apart from the worker's entry file so that it can be tested, and so
 * that the try-it page can bundle it into a single file.
 */

import type { Track, TrackOptions, ClassPlan } from '../music/types';
import type { FromWorker, ToWorker, TrackSpec } from './musicProtocol';

export type CreateTrack = (plan: ClassPlan, options: TrackOptions) => Track;

export interface Mp3Encoder {
  encodeBuffer(left: Int16Array, right: Int16Array): Uint8Array;
  flush(): Uint8Array;
}

export interface WorkerHostDeps {
  createTrack: CreateTrack;
  createEncoder: (sampleRate: number, kbps: number) => Mp3Encoder;
  post: (message: FromWorker, transfer: ArrayBuffer[]) => void;
  /** Run `step` soon, after messages that are already waiting. */
  defer: (step: () => void) => void;
}

/** Length of one block sent to the player (s). */
const BLOCK_SECONDS = 0.25;

/** The MP3 encoder takes blocks of a multiple of this many frames. */
const MP3_FRAME = 1152;
const EXPORT_FRAMES = MP3_FRAME * 32;

/**
 * An MP3 from this encoder plays this many frames late (25 ms, measured with
 * a click). The same number is left out at the start, so that every drop is
 * at its exact second in the file.
 */
const MP3_DELAY = 1105;

interface Stream {
  spec: TrackSpec;
  sampleRate: number;
  track: Track | null;
  /** Next frame the track will render. */
  frame: number;
  fromFrame: number;
  untilFrame: number;
  priority: number;
  ended: boolean;
}

interface Job {
  track: Track;
  encoder: Mp3Encoder;
  parts: Uint8Array[];
  frame: number;
  reported: number;
}

/** The samples in memory of their own, so they can be handed over. */
function own(samples: Float32Array): Float32Array<ArrayBuffer> {
  return new Float32Array(samples);
}

export function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const value = Math.max(-1, Math.min(1, samples[i]));
    out[i] = Math.round(value * 32767);
  }
  return out;
}

export function createWorkerHost(deps: WorkerHostDeps): (message: ToWorker) => void {
  const streams = new Map<number, Stream>();
  const jobs = new Map<number, Job>();
  let busy = false;

  const fail = (target: { stream?: number; job?: number }, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    deps.post({ type: 'error', ...target, message }, []);
  };

  const renderStream = (id: number, stream: Stream): void => {
    if (!stream.track) {
      stream.track = deps.createTrack(stream.spec.plan, {
        style: stream.spec.style,
        seed: stream.spec.seed,
        sampleRate: stream.sampleRate,
        countdown: stream.spec.countdown,
        from: stream.fromFrame / stream.sampleRate,
      });
      stream.frame = stream.fromFrame;
      const { grid, totalFrames } = stream.track;
      deps.post({ type: 'opened', stream: id, grid, totalFrames }, []);
    }

    const { track, sampleRate } = stream;
    const block = track.next(Math.round(BLOCK_SECONDS * sampleRate));
    if (!block || block.left.length === 0) {
      stream.ended = true;
      deps.post({ type: 'end', stream: id }, []);
      return;
    }
    const left = own(block.left);
    const right = own(block.right);
    const { frame } = stream;
    // Before the post: an array that was handed over has length 0.
    stream.frame += left.length;
    deps.post({ type: 'block', stream: id, frame, left, right }, [left.buffer, right.buffer]);
  };

  const encodeSome = (id: number, job: Job): void => {
    if (job.frame === 0) job.frame += job.track.next(MP3_DELAY)?.left.length ?? 0;
    const block = job.track.next(EXPORT_FRAMES);
    if (block && block.left.length > 0) {
      // The encoder reuses nothing, but it may return an empty array.
      const bytes = job.encoder.encodeBuffer(toInt16(block.left), toInt16(block.right));
      if (bytes.length > 0) job.parts.push(new Uint8Array(bytes));
      job.frame += block.left.length;
      const done = Math.min(1, job.frame / job.track.totalFrames);
      if (done - job.reported >= 0.005) {
        job.reported = done;
        deps.post({ type: 'progress', job: id, done }, []);
      }
      return;
    }
    const tail = job.encoder.flush();
    if (tail.length > 0) job.parts.push(new Uint8Array(tail));
    const data = new Uint8Array(job.parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of job.parts) {
      data.set(part, at);
      at += part.length;
    }
    jobs.delete(id);
    deps.post({ type: 'file', job: id, data }, [data.buffer]);
  };

  /** One small piece of the most urgent work. Returns false when idle. */
  const step = (): boolean => {
    let next: number | null = null;
    let nextStream: Stream | null = null;
    for (const [id, stream] of streams) {
      if (stream.ended || (stream.track && stream.frame >= stream.untilFrame)) continue;
      // Of equals the newest: it is the place the user has just jumped to.
      if (!nextStream || stream.priority <= nextStream.priority) {
        next = id;
        nextStream = stream;
      }
    }
    if (next !== null && nextStream) {
      try {
        renderStream(next, nextStream);
      } catch (error) {
        streams.delete(next);
        fail({ stream: next }, error);
      }
      return true;
    }
    for (const [id, job] of jobs) {
      try {
        encodeSome(id, job);
      } catch (error) {
        jobs.delete(id);
        fail({ job: id }, error);
      }
      return true;
    }
    return false;
  };

  // One step at a time, so a jump is noticed between two blocks.
  const run = (): void => {
    if (step()) deps.defer(run);
    else busy = false;
  };

  const wake = (): void => {
    if (busy) return;
    busy = true;
    deps.defer(run);
  };

  return (message) => {
    switch (message.type) {
      case 'open':
        streams.set(message.stream, {
          spec: message.spec,
          sampleRate: message.sampleRate,
          track: null,
          frame: message.fromFrame,
          fromFrame: message.fromFrame,
          untilFrame: message.untilFrame,
          priority: message.priority,
          ended: false,
        });
        break;
      case 'extend': {
        const stream = streams.get(message.stream);
        if (stream) {
          stream.untilFrame = Math.max(stream.untilFrame, message.untilFrame);
          stream.priority = message.priority;
        }
        break;
      }
      case 'close':
        streams.delete(message.stream);
        break;
      case 'export': {
        const { spec, sampleRate, kbps, job } = message;
        try {
          jobs.set(job, {
            track: deps.createTrack(spec.plan, {
              style: spec.style,
              seed: spec.seed,
              sampleRate,
              countdown: spec.countdown,
            }),
            encoder: deps.createEncoder(sampleRate, kbps),
            parts: [],
            frame: 0,
            reported: 0,
          });
        } catch (error) {
          fail({ job }, error);
        }
        break;
      }
      case 'cancel':
        jobs.delete(message.job);
        break;
    }
    wake();
  };
}
