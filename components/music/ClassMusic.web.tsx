/**
 * Class music (web): type a class, pick a style, hear a new track whose
 * drops land on the work intervals.
 *
 * Plain DOM elements rather than React Native ones, because the public
 * try-it page bundles this same component without React Native.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { STYLES } from '../../lib/music';
import {
  formatClock,
  planSeconds,
  playLog,
  trackFileName,
} from '../../lib/music/export';
import { parsePlan } from '../../lib/music/plan';
import { fits, playheadShift, readRows, toRows, type PlanRow } from '../../lib/music/planEdit';
import type { ClassPlan, Grid, StyleId } from '../../lib/music/types';
import {
  createMusicPlayer,
  type ExportHandle,
  type PlayerState,
  type TrackSpec,
} from '../../lib/audio/musicPlayer';
import { CLASS_MUSIC_CSS } from './classMusicCss';
import { IntervalList } from './IntervalList';
import { KIND_COLORS, KIND_NAMES, STYLE_NAMES } from './styleNames';

export interface ClassMusicProps {
  onBack?: () => void;
  createWorker?: () => Worker;
  /** Hand a file to the user. False when this page cannot save files. */
  save?: (filename: string, data: Uint8Array<ArrayBuffer> | string, type: string) => Promise<boolean>;
  /**
   * Have the plan read by someone better at it. Resolves with rows for
   * `readRows`, or null when it can't be done now. Not in the app, which
   * works without a network.
   */
  askClaude?: (text: string, signal: AbortSignal) => Promise<unknown>;
  /** Keep an answer to "Would you train to this?". */
  onFeedback?: (feedback: Feedback) => Promise<void>;
}

export interface Feedback {
  style: StyleId;
  seed: number;
  /** 1-based number of the work interval. */
  work: number;
  /** Tells tracks for different classes apart. Says nothing about the class. */
  plan: string;
  answer: 'yes' | 'no';
}

/** A short fingerprint (FNV-1a) of what decides the sound of a plan. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

const EXAMPLES: Array<{ name: string; text: string }> = [
  {
    name: 'Spin, 45 min',
    text: '45 min spin: 5 min warm-up, 8 x 40/20, 4 min hill, 2 min easy, 8 x 40/20, 5 min cool-down',
  },
  { name: 'Tabata', text: '2 min warm-up, 8 x 20/10, 1 min rest, 8 x 20/10, 2 min cool-down' },
  { name: 'HIIT, 20 min', text: '3 min warm-up, 10 x 45/15, 1 min rest, 4 x 30/30, 2 min cool-down' },
  { name: 'Boxing rounds', text: '3 min warm-up, 6 x 3 min / 1 min, 3 min cool-down' },
];

/** How long before a work interval a jump lands (s). */
const BEFORE_WORK = 5;

/** Wait after the last key press before a new plan is used (ms). */
const TYPING_PAUSE_MS = 600;


function newSeed(): number {
  return 1 + Math.floor(Math.random() * 9999);
}

/** Saves through the browser's own download. */
async function saveWithLink(
  filename: string,
  data: Uint8Array<ArrayBuffer> | string,
  type: string,
): Promise<boolean> {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

/** The plan as it is now, however it came about. Undo goes back to older ones. */
interface Doc {
  text: string;
  title: string;
  rows: PlanRow[];
  notes: string[];
  problems: string[];
  /** Why the person should look at the rows, null when there is no reason. */
  check: 'reader' | 'claude' | null;
}

const MAX_UNDO = 100;

function docFromText(text: string): { doc: Doc; style: StyleId | null } {
  const { plan, notes, problems, confidence, style } = parsePlan(text);
  const doc: Doc = {
    text,
    title: plan.title,
    rows: toRows(plan.segments),
    notes,
    problems,
    check: confidence === 'check' && text.trim() !== '' ? 'reader' : null,
  };
  return { doc, style };
}

/** Where a first listen starts: just before the first work interval. */
function firstDrop(rows: PlanRow[]): number {
  let start = 0;
  for (const row of rows) {
    if (row.kind === 'work') return Math.max(0, start - BEFORE_WORK);
    start += row.seconds;
  }
  return 0;
}

interface TimedSegment extends PlanRow {
  start: number;
  /** 1-based among work intervals, 0 for others. */
  work: number;
}

export function ClassMusic({ onBack, createWorker, save = saveWithLink, askClaude, onFeedback }: ClassMusicProps) {
  const [text, setText] = useState(EXAMPLES[0].text);
  const [doc, setDoc] = useState(() => docFromText(EXAMPLES[0].text).doc);
  const [history, setHistory] = useState<Doc[]>([]);
  const [listOpen, setListOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [askProblem, setAskProblem] = useState('');
  const [answers, setAnswers] = useState<Record<string, Feedback['answer']>>({});
  const [style, setStyle] = useState<StyleId>(STYLES[0].id);
  const [seed, setSeed] = useState(newSeed);
  const [playerState, setPlayerState] = useState<PlayerState>('idle');
  /** The place while nothing plays. Null: nobody has chosen one yet. */
  const [chosen, setChosen] = useState<number | null>(null);
  const [second, setSecond] = useState(0);
  const [saving, setSaving] = useState<number | null>(null);
  const [message, setMessage] = useState('');

  const playerRef = useRef<ReturnType<typeof createMusicPlayer>>(null);
  const gridRef = useRef<Grid | null>(null);
  const exportRef = useRef<ExportHandle | null>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const createWorkerRef = useRef(createWorker);

  const restingRef = useRef(0);
  const askRef = useRef<AbortController | null>(null);
  /** Rows of the track that is loaded, to keep the playhead in its row. */
  const loadedRef = useRef<PlanRow[]>([]);

  /** Replace the plan, and remember the old one for Undo. */
  const change = useCallback(
    (next: Doc) => {
      setHistory((old) => [...old.slice(1 - MAX_UNDO), doc]);
      setDoc(next);
      if (next.check) setListOpen(true);
    },
    [doc],
  );

  const readText = useCallback(
    (value: string) => {
      askRef.current?.abort();
      setAskProblem('');
      const { doc: next, style: named } = docFromText(value);
      change(next);
      // A style named in the text counts as picking it.
      if (named && STYLES.some(({ id }) => id === named)) setStyle(named);
    },
    [change],
  );

  useEffect(() => {
    if (text === doc.text) return;
    const timer = setTimeout(() => readText(text), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text, doc.text, readText]);

  const undo = (): void => {
    const last = history[history.length - 1];
    if (!last) return;
    setHistory(history.slice(0, -1));
    setDoc(last);
    setText(last.text);
  };

  const changeRows = (rows: PlanRow[]): boolean => {
    if (rows === doc.rows) return true;
    if (!fits(rows)) return false;
    change({ ...doc, rows });
    return true;
  };

  const ask = async (): Promise<void> => {
    if (!askClaude) return;
    const control = new AbortController();
    askRef.current = control;
    setAsking(true);
    setAskProblem('');
    try {
      const answer = await askClaude(doc.text, control.signal);
      if (control.signal.aborted) return;
      const segments = readRows(answer);
      if (segments) {
        change({ ...doc, rows: toRows(segments), notes: [], problems: [], check: 'claude' });
      } else {
        setAskProblem('Claude could not make a plan of this text. Fix the rows below by hand.');
      }
    } catch {
      if (!control.signal.aborted) {
        setAskProblem('Claude could not be asked just now. Try again, or fix the rows below.');
      }
    } finally {
      if (askRef.current === control) {
        askRef.current = null;
        setAsking(false);
      }
    }
  };

  const plan = useMemo<ClassPlan>(
    () => ({
      title: doc.title,
      segments: doc.rows.map(({ kind, seconds, label, intensity }) => ({ kind, seconds, label, intensity })),
    }),
    [doc.title, doc.rows],
  );
  const total = planSeconds(plan);
  const resting = Math.min(chosen ?? firstDrop(doc.rows), Math.max(0, total - 1));

  const segments = useMemo(() => {
    let start = 0;
    let work = 0;
    return doc.rows.map((segment): TimedSegment => {
      const timed = { ...segment, start, work: segment.kind === 'work' ? ++work : 0 };
      start += segment.seconds;
      return timed;
    });
  }, [doc.rows]);
  const works = segments.filter((segment) => segment.work > 0);

  // -----------------------------------------------------------------------
  // Player
  // -----------------------------------------------------------------------

  useEffect(() => {
    const player = createMusicPlayer({
      createWorker: createWorkerRef.current,
      onState: setPlayerState,
      onGrid: (grid) => {
        gridRef.current = grid;
      },
      onError: () => setMessage('The music stopped because of an error. Press Play to try again.'),
    });
    playerRef.current = player;
    if (!player) setMessage('This browser cannot play class music. Try a newer one.');
    return () => {
      exportRef.current?.cancel();
      askRef.current?.abort();
      playerRef.current = null;
      void player?.dispose();
    };
  }, []);

  useEffect(() => {
    restingRef.current = resting;
  }, [resting]);

  // Names don't change the sound, so a new name must not render it again.
  const soundKey = JSON.stringify(doc.rows.map((row) => [row.kind, row.seconds, row.intensity]));
  const rowsRef = useRef(doc.rows);
  useEffect(() => {
    rowsRef.current = doc.rows;
  }, [doc.rows]);

  useEffect(() => {
    const player = playerRef.current;
    const rows = rowsRef.current;
    if (!player) return;
    if (rows.length === 0) {
      player.pause();
      return;
    }
    const spec: TrackSpec = { plan: { title: '', segments: rows }, style, seed, countdown: true };
    const position = player.position();
    player.load(spec, position === null ? 0 : playheadShift(loadedRef.current, rows, position));
    loadedRef.current = rows;
    if (position === null) player.prepare(restingRef.current);
  }, [soundKey, style, seed]);

  const playing = playerState === 'playing' || playerState === 'loading';

  // The playhead moves every frame, outside React; the digits once a second.
  useEffect(() => {
    const place = (sec: number): void => {
      if (headRef.current) {
        headRef.current.style.left = `${total > 0 ? Math.min(100, (100 * sec) / total) : 0}%`;
      }
      setSecond(Math.floor(sec + 0.001));
    };
    if (!playing) {
      place(resting);
      return;
    }
    let frame = 0;
    const tick = (): void => {
      const position = playerRef.current?.position();
      if (position !== null && position !== undefined) place(position);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, resting, total]);

  useEffect(() => {
    if (playerState === 'ended') setChosen(0);
  }, [playerState]);

  const goTo = useCallback(
    (sec: number) => {
      const player = playerRef.current;
      if (!player || total === 0) return;
      setMessage('');
      const place = Math.max(0, Math.min(total - 1, sec));
      setChosen(place);
      // Sound may only start from a click or a key press; this is one.
      void player.context.resume();
      player.playFrom(place);
    },
    [total],
  );

  const toggle = (): void => {
    const player = playerRef.current;
    if (playing && player) {
      setChosen(player.position() ?? resting);
      player.pause();
    } else {
      goTo(resting >= total - 1 ? 0 : resting);
    }
  };

  const at = Math.min(second, Math.max(0, total - 1));
  const index = Math.max(
    0,
    segments.findIndex((segment) => at < segment.start + segment.seconds),
  );
  const current = segments[index];
  const upcoming = segments[index + 1];
  const left = current ? current.start + current.seconds - at : 0;
  const colors = KIND_COLORS[current?.kind ?? 'work'];
  const next = works.find((segment) => segment.start - BEFORE_WORK > at) ?? works[0];

  const planId = fingerprint(soundKey);
  const answerKey = `${planId}-${style}-${seed}-${current?.work ?? 0}`;
  const giveFeedback = async (answer: Feedback['answer']): Promise<void> => {
    if (!onFeedback || !current || answers[answerKey] === answer) return;
    const before = answers;
    setAnswers({ ...before, [answerKey]: answer });
    try {
      await onFeedback({ style, seed, work: current.work, plan: planId, answer });
    } catch {
      setAnswers(before);
      setMessage('Your answer was not saved.');
    }
  };

  // -----------------------------------------------------------------------
  // Timeline
  // -----------------------------------------------------------------------

  const onLine = (event: React.MouseEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    goTo(((event.clientX - box.left) / box.width) * total);
  };
  const onLineKey = (event: React.KeyboardEvent): void => {
    const step = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -60, PageUp: 60 }[
      event.key
    ];
    if (step === undefined && event.key !== 'Home') return;
    event.preventDefault();
    goTo(step === undefined ? 0 : at + step);
  };

  // -----------------------------------------------------------------------
  // Files
  // -----------------------------------------------------------------------

  const fileName = trackFileName(plan, STYLE_NAMES[style], seed);

  const hand = async (name: string, data: Uint8Array<ArrayBuffer> | string, type: string) => {
    try {
      const saved = await save(name, data, type);
      setMessage(saved ? `Saved as ${name}.` : 'This page is not allowed to save files here.');
    } catch {
      setMessage('The file was not saved.');
    }
  };

  const saveMp3 = async (): Promise<void> => {
    const player = playerRef.current;
    if (!player) return;
    setMessage('');
    setSaving(0);
    const handle = player.exportMp3(setSaving);
    exportRef.current = handle;
    try {
      const data = await handle.file;
      if (data) await hand(`${fileName}.mp3`, data, 'audio/mpeg');
    } catch {
      setMessage('The MP3 could not be made. Try again.');
    }
    exportRef.current = null;
    setSaving(null);
  };

  const saveLog = (): void => {
    const grid = gridRef.current;
    const log = playLog({
      plan,
      grid: grid?.sections.length === plan.segments.length ? grid : null,
      styleName: STYLE_NAMES[style],
      seed,
      date: new Date(),
    });
    void hand(`${fileName}-play-log.txt`, log, 'text/plain');
  };

  // -----------------------------------------------------------------------
  // Render
  // -----------------------------------------------------------------------

  const stage = { '--now': colors.background, '--on': colors.text } as React.CSSProperties;
  const digits = formatClock(left);
  const empty = segments.length === 0;

  return (
    <div className="cm">
      <style>{CLASS_MUSIC_CSS}</style>

      <section className="cm-stage" style={stage} aria-label="Player">
        <div className="cm-in">
          <div className="cm-bar">
            {onBack ? (
              <button type="button" className="cm-back" onClick={onBack}>
                ← Library
              </button>
            ) : (
              <span className="cm-logo">Schlag</span>
            )}
            <span className="cm-of">
              {formatClock(at)} of {formatClock(total)}
            </span>
          </div>
          <div className="cm-mid">
            <h1 className="cm-name">
              {current ? current.label : 'Type a class'}
              {current && current.work > 0 ? ` ${current.work} of ${works.length}` : ''}
            </h1>
            <div
              className={`cm-digits${digits.length > 5 ? ' long' : digits.length > 4 ? ' mid' : ''}`}
              role="timer"
              aria-label="Time left in this part"
            >
              {digits}
            </div>
            <div className="cm-next">
              {playerState === 'loading'
                ? 'Getting the music ready'
                : upcoming
                  ? `Next: ${upcoming.label}, ${formatClock(upcoming.seconds)}`
                  : empty
                    ? ''
                    : 'Last part'}
            </div>
          </div>
          {onFeedback && (
            <div className="cm-ask">
              {playing && current?.kind === 'work' && (
                <>
                  <span id="cm-would">Would you train to this?</span>
                  <span className="cm-yn" role="group" aria-labelledby="cm-would">
                    {(['yes', 'no'] as const).map((answer) => (
                      <button
                        key={answer}
                        type="button"
                        aria-pressed={answers[answerKey] === answer}
                        onClick={() => void giveFeedback(answer)}
                      >
                        {answer === 'yes' ? 'Yes' : 'No'}
                      </button>
                    ))}
                  </span>
                  <small>
                    {answers[answerKey]
                      ? 'Saved. Thank you.'
                      : 'The owner and editors of this page see the answers and may work out whose they are.'}
                  </small>
                </>
              )}
            </div>
          )}
          <div className="cm-ctl">
            <button type="button" className="cm-play" onClick={toggle} disabled={empty}>
              {playing ? 'Pause' : 'Play'}
            </button>
            <button
              type="button"
              onClick={() => next && goTo(next.start - BEFORE_WORK)}
              disabled={!next}
            >
              Next drop
            </button>
            <button type="button" onClick={() => goTo(0)} disabled={empty}>
              From the start
            </button>
            <button type="button" onClick={() => setSeed(newSeed())} disabled={empty}>
              New version
            </button>
          </div>
        </div>
      </section>

      <div
        className="cm-line"
        role="slider"
        tabIndex={0}
        aria-label="Place in the class"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={at}
        aria-valuetext={`${formatClock(at)}, ${current?.label ?? ''}`}
        onClick={onLine}
        onKeyDown={onLineKey}
      >
        {segments.map((segment, i) => (
          <i
            key={i}
            data-k={segment.kind}
            title={`${segment.label}, starts at ${formatClock(segment.start)}`}
            style={{
              flex: `${segment.seconds} 1 0`,
              background: KIND_COLORS[segment.kind].background,
            }}
          />
        ))}
        <div className="cm-head" ref={headRef} />
      </div>
      <div className="cm-in cm-key">
        {(['warmup', 'work', 'rest', 'cooldown'] as const)
          .filter((kind) => segments.some((segment) => segment.kind === kind))
          .map((kind) => (
            <span key={kind}>
              <i style={{ background: KIND_COLORS[kind].background }} />
              {KIND_NAMES[kind]}
            </span>
          ))}
      </div>

      <div className="cm-in cm-set">
        <div>
          <div className="cm-group">
            <h2>
              <label htmlFor="cm-plan">Your class</label>
            </h2>
            <textarea
              id="cm-plan"
              value={text}
              spellCheck={false}
              onChange={(event) => setText(event.target.value)}
            />
            <div className="cm-chips cm-under">
              {EXAMPLES.map((example) => (
                <button
                  key={example.name}
                  type="button"
                  aria-pressed={text === example.text}
                  onClick={() => {
                    setText(example.text);
                    if (example.text !== doc.text) readText(example.text);
                  }}
                >
                  {example.name}
                </button>
              ))}
            </div>
            <div aria-live="polite">
              {!empty && (
                <p className="cm-sum">
                  {formatClock(total)} long, {works.length} work interval
                  {works.length === 1 ? '' : 's'}
                </p>
              )}
              {doc.check && (
                <div className="cm-check">
                  <p>
                    <b>
                      {doc.check === 'claude'
                        ? 'Claude read it like this. Check it before class: look through the rows.'
                        : doc.problems.length > 0
                          ? 'Check this before class:'
                          : 'Check this before class: look through the rows.'}
                    </b>
                  </p>
                  {doc.problems.length > 0 && (
                    <ul>
                      {doc.problems.map((problem) => (
                        <li key={problem}>{problem}</li>
                      ))}
                    </ul>
                  )}
                  <div className="cm-act">
                    {doc.check === 'reader' && askClaude && !asking && (
                      <button type="button" className="cm-main" onClick={() => void ask()}>
                        Ask Claude to read it
                      </button>
                    )}
                    {asking && (
                      <button type="button" onClick={() => askRef.current?.abort()}>
                        Claude is reading it. Stop
                      </button>
                    )}
                    <button type="button" onClick={() => setDoc({ ...doc, check: null, problems: [] })}>
                      It is right
                    </button>
                  </div>
                  {askProblem && <p>{askProblem}</p>}
                </div>
              )}
              {(doc.check ? doc.notes : [...doc.problems, ...doc.notes]).length > 0 && (
                <ul className="cm-notes">
                  {(doc.check ? doc.notes : [...doc.problems, ...doc.notes]).map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>

        <div className="cm-wide">
          <button
            type="button"
            className="cm-open"
            aria-expanded={listOpen}
            onClick={() => setListOpen(!listOpen)}
          >
            {listOpen ? 'Hide the rows' : 'Change the rows'}
          </button>
          {listOpen && (
            <IntervalList
              key={doc.text}
              rows={doc.rows}
              playingId={playing ? (current?.id ?? null) : null}
              onChange={changeRows}
              onUndo={undo}
              canUndo={history.length > 0}
            />
          )}
        </div>

        <div>
          <div className="cm-group">
            <h2>Style</h2>
            <div className="cm-chips">
              {STYLES.map(({ id }) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={id === style}
                  onClick={() => setStyle(id)}
                >
                  {STYLE_NAMES[id]}
                </button>
              ))}
            </div>
          </div>

          {works.length > 0 && (
            <div className="cm-group">
              <h2>Hear a work interval start</h2>
              <p className="cm-help">Playback starts 5 seconds before it.</p>
              <div className="cm-chips nums">
                {works.map((segment) => (
                  <button
                    key={segment.work}
                    type="button"
                    aria-label={`${segment.label} ${segment.work}, at ${formatClock(segment.start)}`}
                    onClick={() => goTo(segment.start - BEFORE_WORK)}
                  >
                    {segment.work}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="cm-group">
            <h2>Keep it</h2>
            <p className="cm-help">
              This is version {seed}. The same class, style and version is the same track.
            </p>
            <div className="cm-act">
              {saving === null ? (
                <button type="button" onClick={() => void saveMp3()} disabled={empty}>
                  Save as MP3
                </button>
              ) : (
                <button type="button" onClick={() => exportRef.current?.cancel()}>
                  Making the MP3: {Math.floor(saving * 100)}%. Cancel
                </button>
              )}
              <button type="button" onClick={saveLog} disabled={empty}>
                Save play log
              </button>
            </div>
            <p className="cm-msg" role="status">
              {message}
            </p>
            {/* The LGPL asks for this notice. */}
            <p className="cm-help">
              MP3 files are made with{' '}
              <a href="https://lame.sourceforge.io" target="_blank" rel="noopener noreferrer">
                LAME
              </a>
              , in its JavaScript version lamejs (LGPL).
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
