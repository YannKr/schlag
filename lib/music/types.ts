/**
 * Shared types for the class music engine.
 *
 * Text or a Sequence becomes a ClassPlan, the plan becomes a Grid (every
 * section boundary on beat one of a bar, at its exact second), a Style writes
 * events onto the grid, and the renderer turns events into sound in blocks.
 *
 * Everything in lib/music is plain TypeScript with no React Native, DOM or
 * Node imports, so the same code runs in a browser worker, on a phone and in
 * the test lab, and gives the same track for the same plan, style and seed.
 */

export type SegmentKind = 'warmup' | 'work' | 'rest' | 'cooldown';

export interface PlanSegment {
  kind: SegmentKind;
  seconds: number;
  /** What the instructor calls it: "Hill", "Sprint", "Rest". */
  label: string;
  /** 0 (lying down) to 1 (all out). Drives how full the music is. */
  intensity: number;
}

export type StyleId =
  | 'house' | 'techno' | 'trance' | 'dnb' | 'jungle' | 'garage'
  | 'grime' | 'soca' | 'synthwave' | 'hardstyle';

export interface ClassPlan {
  title: string;
  segments: PlanSegment[];
}

export interface GridSection extends PlanSegment {
  index: number;
  startSec: number;
  endSec: number;
  /** Tempo of this section. endSec - startSec === beats * 60 / bpm. */
  bpm: number;
  /** Whole number of beats. Not always a multiple of 4: see `pickupBeats`. */
  beats: number;
  /** beats % 4: the short last bar a style fills with a turnaround. */
  pickupBeats: number;
  /** 1-based among work sections, 0 for others. */
  workNumber: number;
  isLastWork: boolean;
}

export interface Grid {
  sections: GridSection[];
  seconds: number;
  /** Times at which a drop must land: the start of every work section. */
  drops: number[];
}

export interface TrackOptions {
  style: StyleId;
  /** Same plan + style + seed gives the same track, sample for sample. */
  seed: number;
  sampleRate?: number;
  /** Three short beeps before each work section, and one at its end. */
  countdown?: boolean;
  /**
   * Start here, in seconds. The first block begins at frame
   * Math.round(from * sampleRate); totalFrames stays the full length.
   */
  from?: number;
}

/** One stereo block of rendered audio, -1..1. */
export interface AudioBlock {
  left: Float32Array;
  right: Float32Array;
}

export interface Track {
  plan: ClassPlan;
  grid: Grid;
  options: Required<TrackOptions>;
  totalFrames: number;
  /**
   * Render the next block of at most `frames` frames. Returns null at the
   * end. Block size must not change the audio.
   */
  next(frames: number): AudioBlock | null;
}
