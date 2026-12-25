/**
 * Messages between the music player and its worker.
 *
 * The worker renders; the player decides what is heard and when. A "stream"
 * is one rendering of a track from some second onwards. The player opens a
 * new stream for every jump, and one ahead of time for the next section, so
 * a skip has sound at once.
 */

import type { ClassPlan, Grid, StyleId } from '../music/types';

/** Everything that decides how a track sounds. */
export interface TrackSpec {
  plan: ClassPlan;
  style: StyleId;
  seed: number;
  /** Beeps in the track itself. Off in a workout, where the timer beeps. */
  countdown: boolean;
}

export type ToWorker =
  | {
      type: 'open';
      stream: number;
      spec: TrackSpec;
      sampleRate: number;
      fromFrame: number;
      /** Render up to this frame, then wait for `extend`. */
      untilFrame: number;
      /** Lower goes first. */
      priority: number;
    }
  | { type: 'extend'; stream: number; untilFrame: number; priority: number }
  | { type: 'close'; stream: number }
  | { type: 'export'; job: number; spec: TrackSpec; sampleRate: number; kbps: number }
  | { type: 'cancel'; job: number };

export type FromWorker =
  | { type: 'opened'; stream: number; grid: Grid; totalFrames: number }
  | {
      type: 'block';
      stream: number;
      frame: number;
      left: Float32Array<ArrayBuffer>;
      right: Float32Array<ArrayBuffer>;
    }
  | { type: 'end'; stream: number }
  | { type: 'progress'; job: number; done: number }
  | { type: 'file'; job: number; data: Uint8Array<ArrayBuffer> }
  | { type: 'error'; stream?: number; job?: number; message: string };
