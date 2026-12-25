/**
 * Text and file helpers for a finished track: the play log and a WAV
 * container. Pure functions, no engine.
 */

import type { AudioBlock, ClassPlan, Grid } from './types';

export interface PlayLogInput {
  plan: ClassPlan;
  /** Adds the tempo of every part, if the track has been laid out. */
  grid?: Grid | null;
  styleName: string;
  seed: number;
  /** When the track was made. */
  date: Date;
}

/** Above this many parts the log uses two columns, so it stays one page. */
const ONE_COLUMN_LINES = 40;

/** "5:00", or "1:05:00" from an hour up. */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function planSeconds(plan: ClassPlan): number {
  return plan.segments.reduce((sum, segment) => sum + segment.seconds, 0);
}

/** A safe file name: "class-music-spin-45-min-jungle-4821". */
export function trackFileName(plan: ClassPlan, styleName: string, seed: number): string {
  const slug = `${plan.title} ${styleName} ${seed}`
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `class-music-${slug}`;
}

/**
 * One page of plain text to keep with a class: what was played, how it was
 * made and how to make it again. It records facts and gives no legal advice.
 */
export function playLog({ plan, grid, styleName, seed, date }: PlayLogInput): string {
  let start = 0;
  const lines = plan.segments.map((segment, i) => {
    const bpm = grid?.sections[i]?.bpm;
    const line = [
      formatClock(start).padStart(7),
      segment.label.slice(0, 18).padEnd(18),
      formatClock(segment.seconds).padStart(6),
      bpm ? `${bpm.toFixed(0)} bpm`.padStart(7) : '',
    ].join('  ');
    start += segment.seconds;
    return line.trimEnd();
  });

  let table = lines;
  if (lines.length > ONE_COLUMN_LINES) {
    const half = Math.ceil(lines.length / 2);
    const width = Math.max(...lines.map((line) => line.length)) + 4;
    table = lines
      .slice(0, half)
      .map((line, i) => (line.padEnd(width) + (lines[half + i] ?? '')).trimEnd());
  }

  return [
    'PLAY LOG',
    '',
    `Class:    ${plan.title}`,
    `Music:    ${styleName}, version ${seed}`,
    `Length:   ${formatClock(planSeconds(plan))}`,
    `Made on:  ${date.toISOString().slice(0, 10)}`,
    '',
    '  Start  Part                Length    Speed',
    ...table,
    '',
    'HOW THIS MUSIC WAS MADE',
    '',
    'Schlag, a computer program, wrote this track for this class. Every sound',
    'was calculated by the program. No recordings and no samples were used.',
    `The same class plan with ${styleName}, version ${seed}, gives this track again`,
    'in this release of Schlag.',
    '',
    'This page is a record, not legal advice. Music licence rules differ by',
    'country, so check yours before you change what you pay.',
    '',
    'Date used:  ____________    Place:  ______________________________',
    '',
  ].join('\n');
}

/** Header of a 16-bit stereo WAV file for `frames` frames. */
export function wavHeader(frames: number, sampleRate: number): Uint8Array<ArrayBuffer> {
  const dataSize = frames * 4;
  const bytes = new Uint8Array(44);
  const view = new DataView(bytes.buffer);
  const text = (offset: number, value: string): void => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, dataSize, true);
  return bytes;
}

/** One block as interleaved 16-bit samples, to follow `wavHeader`. */
export function wavSamples(block: AudioBlock): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(block.left.length * 4);
  const view = new DataView(bytes.buffer);
  const sample = (value: number): number =>
    Math.round(Math.max(-1, Math.min(1, value)) * 32767);
  for (let i = 0; i < block.left.length; i++) {
    view.setInt16(i * 4, sample(block.left[i]), true);
    view.setInt16(i * 4 + 2, sample(block.right[i]), true);
  }
  return bytes;
}
