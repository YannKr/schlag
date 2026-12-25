/** The editable interval list of the Class music screen (web, plain DOM). */

import React, { useEffect, useRef, useState } from 'react';

import { formatClock } from '../../lib/music/export';
import {
  MAX_TIMES,
  addRow,
  changeRow,
  duplicateRow,
  moveRow,
  parseLength,
  removeRow,
  repeatRows,
  type PlanRow,
} from '../../lib/music/planEdit';
import type { SegmentKind } from '../../lib/music/types';
import { KIND_COLORS, KIND_NAMES } from './styleNames';

export interface IntervalListProps {
  rows: PlanRow[];
  /** Id of the row that is playing, if any. */
  playingId: number | null;
  /** False when the list would become too long; nothing changes then. */
  onChange: (rows: PlanRow[]) => boolean;
  onUndo: () => void;
  canUndo: boolean;
}

const ICONS = {
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  copy: 'M9 9h11v11H9zM15 9V4H4v11h5',
  remove: 'M6 6l12 12M18 6L6 18',
};

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d={ICONS[name]} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Takes effect on Enter or when it loses the focus, not on every key. */
function Field({
  value,
  label,
  className,
  onCommit,
  onCancel,
  ...rest
}: {
  value: string;
  label: string;
  className: string;
  /** False when the text can't be used. */
  onCommit: (text: string) => boolean;
  onCancel: () => void;
  maxLength?: number;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);

  const commit = (): void => {
    if (draft === null) return;
    const ok = draft === value || onCommit(draft);
    setWrong(!ok);
    if (ok) setDraft(null);
  };

  return (
    <input
      {...rest}
      className={className}
      aria-label={label}
      aria-invalid={wrong}
      value={draft ?? value}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit();
        if (event.key === 'Escape') {
          setDraft(null);
          setWrong(false);
          onCancel();
        }
      }}
    />
  );
}

const number = (text: string): number => (/^\d+$/.test(text.trim()) ? Number(text) : NaN);

export function IntervalList({ rows, playingId, onChange, onUndo, canUndo }: IntervalListProps) {
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('2');
  const [times, setTimes] = useState('2');
  const [problem, setProblem] = useState('');
  const listRef = useRef<HTMLOListElement>(null);
  /** The button that gets the focus back after its row has moved. */
  const focusRef = useRef<string | null>(null);

  useEffect(() => {
    if (!focusRef.current) return;
    listRef.current?.querySelector<HTMLElement>(focusRef.current)?.focus();
    focusRef.current = null;
  }, [rows]);

  const apply = (next: PlanRow[]): boolean => {
    const ok = onChange(next);
    setProblem(ok ? '' : 'A class can have at most 3 hours and 600 rows.');
    return ok;
  };

  const act = (row: PlanRow, index: number, action: 'up' | 'down' | 'copy' | 'remove'): void => {
    const focusId = action === 'remove' ? (rows[index + 1] ?? rows[index - 1])?.id : row.id;
    focusRef.current = `[data-id="${focusId}"] [data-act="${action}"]`;
    if (action === 'up') apply(moveRow(rows, row.id, -1));
    else if (action === 'down') apply(moveRow(rows, row.id, 1));
    else if (action === 'copy') apply(duplicateRow(rows, row.id));
    else apply(removeRow(rows, row.id));
  };

  const repeat = (): void => {
    const [first, last, count] = [number(from), number(to), number(times)];
    if (!(first >= 1 && last >= first && last <= rows.length)) {
      setProblem(`Choose rows from 1 to ${rows.length}, the first one first.`);
    } else if (!(count >= 2 && count <= MAX_TIMES)) {
      setProblem(`Rows can play 2 to ${MAX_TIMES} times.`);
    } else {
      apply(repeatRows(rows, first - 1, last - 1, count));
    }
  };

  const short = (label: string, value: string, set: (text: string) => void) => (
    <input
      className="cm-num"
      inputMode="numeric"
      maxLength={3}
      aria-label={label}
      value={value}
      onChange={(event) => set(event.target.value)}
      onKeyDown={(event) => event.key === 'Enter' && repeat()}
    />
  );

  let start = 0;
  return (
    <div className="cm-edit">
      <div className="cm-tools">
        <span className="cm-rep">
          Play rows {short('First row to repeat', from, setFrom)} to{' '}
          {short('Last row to repeat', to, setTo)},{' '}
          {short('How many times they play', times, setTimes)} times
          <button type="button" onClick={repeat} disabled={rows.length === 0}>
            Repeat these rows
          </button>
        </span>
        <button type="button" onClick={onUndo} disabled={!canUndo}>
          Undo
        </button>
      </div>
      <p className="cm-bad" role="status">
        {problem}
      </p>
      <ol className="cm-rows" ref={listRef}>
        {rows.map((row, i) => {
          const at = start;
          start += row.seconds;
          const name = `row ${i + 1}, ${row.label}`;
          return (
            <li key={row.id} data-id={row.id} className={row.id === playingId ? 'now' : undefined}>
              <span
                className="cm-no"
                style={{ background: KIND_COLORS[row.kind].background, color: KIND_COLORS[row.kind].text }}
                title={`Starts at ${formatClock(at)}`}
              >
                {i + 1}
              </span>
              <Field
                className="cm-label"
                label={`Name of row ${i + 1}`}
                maxLength={32}
                onCancel={() => setProblem('')}
                value={row.label}
                onCommit={(text) => apply(changeRow(rows, row.id, { label: text }))}
              />
              <Field
                className="cm-len"
                label={`Length of ${name}, in minutes and seconds`}
                maxLength={7}
                onCancel={() => setProblem('')}
                value={formatClock(row.seconds)}
                onCommit={(text) => {
                  const seconds = parseLength(text);
                  if (seconds === null) {
                    setProblem('Write a length like 0:40 or 5:00, up to 2:00:00.');
                    return false;
                  }
                  return apply(changeRow(rows, row.id, { seconds }));
                }}
              />
              <select
                aria-label={`Kind of ${name}`}
                value={row.kind}
                onChange={(event) =>
                  apply(changeRow(rows, row.id, { kind: event.target.value as SegmentKind }))
                }
              >
                {(Object.keys(KIND_NAMES) as SegmentKind[]).map((kind) => (
                  <option key={kind} value={kind}>
                    {KIND_NAMES[kind]}
                  </option>
                ))}
              </select>
              <span className="cm-acts">
                <button type="button" data-act="up" aria-label={`Move up ${name}`} title="Move up" disabled={i === 0} onClick={() => act(row, i, 'up')}>
                  <Icon name="up" />
                </button>
                <button type="button" data-act="down" aria-label={`Move down ${name}`} title="Move down" disabled={i === rows.length - 1} onClick={() => act(row, i, 'down')}>
                  <Icon name="down" />
                </button>
                <button type="button" data-act="copy" aria-label={`Duplicate ${name}`} title="Duplicate" onClick={() => act(row, i, 'copy')}>
                  <Icon name="copy" />
                </button>
                <button type="button" data-act="remove" aria-label={`Delete ${name}`} title="Delete" onClick={() => act(row, i, 'remove')}>
                  <Icon name="remove" />
                </button>
              </span>
            </li>
          );
        })}
      </ol>
      <button type="button" onClick={() => apply(addRow(rows))}>
        Add a row
      </button>
    </div>
  );
}
