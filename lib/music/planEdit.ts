/**
 * Changing a plan by hand: the rows of the interval list, and the check of
 * rows that come from outside the app. Pure functions, no engine.
 */

import { MAX_CLASS_SECONDS } from './plan';
import { DEFAULT_LABEL, MAX_LABEL, intensityOf } from './planTree';
import type { PlanSegment, SegmentKind } from './types';

/** A segment with a name of its own, so a list can follow it when it moves. */
export interface PlanRow extends PlanSegment {
  id: number;
}

export const MIN_ROW_SECONDS = 1;
export const MAX_ROW_SECONDS = 7200;
export const MAX_ROWS = 600;
export const MAX_TIMES = 50;

const KINDS: readonly SegmentKind[] = ['warmup', 'work', 'rest', 'cooldown'];

/** Deepest nesting of repeats read from outside. */
const MAX_NESTING = 3;

let lastId = 0;

export function toRows(segments: PlanSegment[]): PlanRow[] {
  return segments.map((segment) => ({ ...segment, id: ++lastId }));
}

/** Whether a list is short enough to use, in rows and in time. */
export function fits(rows: PlanSegment[]): boolean {
  return (
    rows.length <= MAX_ROWS &&
    rows.reduce((sum, row) => sum + row.seconds, 0) <= MAX_CLASS_SECONDS
  );
}

/**
 * A typed length in seconds, or null when it is not one. "1:30" and
 * "1:05:00" are what they look like. A bare number is minutes below 10 and
 * seconds from there: the field shows the result as m:ss at once.
 */
export function parseLength(text: string): number | null {
  const clean = text.trim();
  let seconds: number;
  if (/^\d{1,4}$/.test(clean)) {
    seconds = Number(clean) < 10 ? Number(clean) * 60 : Number(clean);
  } else {
    const match = /^(?:(\d):)?(\d{1,3}):([0-5]\d)$/.exec(clean);
    if (!match) return null;
    seconds = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }
  return seconds >= MIN_ROW_SECONDS && seconds <= MAX_ROW_SECONDS ? seconds : null;
}

export function changeRow(
  rows: PlanRow[],
  id: number,
  change: Partial<Pick<PlanRow, 'label' | 'seconds' | 'kind'>>,
): PlanRow[] {
  return rows.map((row) => {
    if (row.id !== id) return row;
    const next = { ...row, ...change };
    if (change.kind && change.kind !== row.kind) {
      // A name nobody chose follows the kind.
      if (row.label === DEFAULT_LABEL[row.kind]) next.label = DEFAULT_LABEL[change.kind];
      next.intensity = intensityOf(change.kind, next.label.toLowerCase());
    }
    next.label = next.label.trim().slice(0, MAX_LABEL) || DEFAULT_LABEL[next.kind];
    return next;
  });
}

/** A new row at the end: a rest after work, work after anything else. */
export function addRow(rows: PlanRow[]): PlanRow[] {
  const kind: SegmentKind = rows[rows.length - 1]?.kind === 'work' ? 'rest' : 'work';
  const seconds = kind === 'work' ? 40 : 20;
  const label = DEFAULT_LABEL[kind];
  return [...rows, ...toRows([{ kind, seconds, label, intensity: intensityOf(kind, '') }])];
}

export function removeRow(rows: PlanRow[], id: number): PlanRow[] {
  return rows.filter((row) => row.id !== id);
}

export function duplicateRow(rows: PlanRow[], id: number): PlanRow[] {
  return rows.flatMap((row) => (row.id === id ? [row, ...toRows([row])] : [row]));
}

export function moveRow(rows: PlanRow[], id: number, by: -1 | 1): PlanRow[] {
  const from = rows.findIndex((row) => row.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= rows.length) return rows;
  const next = [...rows];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

/** Rows `from` to `to` (0-based, both included) play `times` times in all. */
export function repeatRows(rows: PlanRow[], from: number, to: number, times: number): PlanRow[] {
  const block = rows.slice(from, to + 1);
  const copies = Array.from({ length: Math.max(0, times - 1) }, () => toRows(block)).flat();
  return [...rows.slice(0, to + 1), ...copies, ...rows.slice(to + 1)];
}

/**
 * How far the playhead has to move so that it stays at the same place of
 * the same row when the rows around it change (s).
 */
export function playheadShift(before: PlanRow[], after: PlanRow[], sec: number): number {
  const total = after.reduce((sum, row) => sum + row.seconds, 0);
  const within = (target: number): number => Math.max(0, Math.min(target, total - 1)) - sec;
  let start = 0;
  for (const row of before) {
    if (sec < start + row.seconds) {
      let at = 0;
      for (const other of after) {
        if (other.id === row.id) return within(at + Math.min(sec - start, other.seconds - 1));
        at += other.seconds;
      }
      break;
    }
    start += row.seconds;
  }
  return within(sec);
}

/**
 * Rows from outside: `[{kind, seconds, label}]`, where an entry may also be
 * `{repeat, rows, skipLastRest}`. Strict, because nothing about the source
 * is trusted: one wrong entry rejects the whole answer.
 */
export function readRows(value: unknown): PlanSegment[] | null {
  const root = isRecord(value) ? value.rows : value;
  const segments: PlanSegment[] = [];

  const read = (list: unknown, depth: number, into: PlanSegment[]): boolean => {
    if (!Array.isArray(list) || list.length === 0 || depth > MAX_NESTING) return false;
    for (const entry of list) {
      if (!isRecord(entry)) return false;
      if ('repeat' in entry) {
        const { repeat, rows } = entry;
        if (!Number.isInteger(repeat) || Number(repeat) < 1 || Number(repeat) > 100) return false;
        const block: PlanSegment[] = [];
        if (!read(rows, depth + 1, block)) return false;
        for (let i = 0; i < Number(repeat); i++) into.push(...block);
        if (entry.skipLastRest === true && into[into.length - 1].kind === 'rest') into.pop();
      } else {
        const kind = KINDS.find((known) => known === entry.kind);
        const { seconds, label } = entry;
        if (!kind || typeof seconds !== 'number' || !Number.isInteger(seconds)) return false;
        if (seconds < MIN_ROW_SECONDS || seconds > MAX_ROW_SECONDS) return false;
        if (label !== undefined && typeof label !== 'string') return false;
        // Control characters and line breaks have no place in a name.
        const name = (label ?? '').replace(/[\p{C}\s]+/gu, ' ').trim();
        if (name.length > 80) return false;
        into.push({
          kind,
          seconds,
          label: name.slice(0, MAX_LABEL).trim() || DEFAULT_LABEL[kind],
          intensity: intensityOf(kind, name.toLowerCase()),
        });
      }
      if (!fits(into)) return false;
    }
    return true;
  };

  return read(root, 0, segments) && segments.length > 0 ? segments : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
