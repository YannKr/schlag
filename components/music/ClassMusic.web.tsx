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
import type { Grid, PlanSegment, StyleId } from '../../lib/music/types';
import {
  createMusicPlayer,
  type ExportHandle,
  type PlayerState,
  type TrackSpec,
} from '../../lib/audio/musicPlayer';
import { CLASS_MUSIC_CSS } from './classMusicCss';
import { KIND_COLORS, STYLE_NAMES } from './styleNames';

export interface ClassMusicProps {
  onBack?: () => void;
  createWorker?: () => Worker;
  /** Hand a file to the user. False when this page cannot save files. */
  save?: (filename: string, data: Uint8Array<ArrayBuffer> | string, type: string) => Promise<boolean>;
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

const KIND_NAMES = { warmup: 'Warm-up', work: 'Work', rest: 'Rest', cooldown: 'Cool-down' };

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

interface TimedSegment extends PlanSegment {
  start: number;
  /** 1-based among work intervals, 0 for others. */
  work: number;
}

export function ClassMusic({ onBack, createWorker, save = saveWithLink }: ClassMusicProps) {
  const [text, setText] = useState(EXAMPLES[0].text);
  const [planText, setPlanText] = useState(text);
  const [style, setStyle] = useState<StyleId>(STYLES[0].id);
  const [seed, setSeed] = useState(newSeed);
  const [playerState, setPlayerState] = useState<PlayerState>('idle');
  const [resting, setResting] = useState(0); // the place while nothing plays
  const [second, setSecond] = useState(0);
  const [saving, setSaving] = useState<number | null>(null);
  const [message, setMessage] = useState('');

  const playerRef = useRef<ReturnType<typeof createMusicPlayer>>(null);
  const gridRef = useRef<Grid | null>(null);
  const exportRef = useRef<ExportHandle | null>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const createWorkerRef = useRef(createWorker);

  useEffect(() => {
    if (text === planText) return;
    const timer = setTimeout(() => setPlanText(text), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text, planText]);

  const [asked, setAsked] = useState<StyleId | null>(null);
  const { plan, notes, problems, style: askedStyle } = useMemo(() => parsePlan(planText), [planText]);
  const total = planSeconds(plan);

  // A style named in the text counts as picking it, once.
  if (askedStyle !== asked) {
    setAsked(askedStyle);
    if (askedStyle && STYLES.some(({ id }) => id === askedStyle)) setStyle(askedStyle);
  }

  const segments = useMemo(() => {
    let start = 0;
    let work = 0;
    return plan.segments.map((segment): TimedSegment => {
      const timed = { ...segment, start, work: segment.kind === 'work' ? ++work : 0 };
      start += segment.seconds;
      return timed;
    });
  }, [plan]);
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
      playerRef.current = null;
      void player?.dispose();
    };
  }, []);

  useEffect(() => {
    const player = playerRef.current;
    if (!player || plan.segments.length === 0) return;
    const spec: TrackSpec = { plan, style, seed, countdown: true };
    player.load(spec);
    if (player.position() === null) player.prepare(0);
  }, [plan, style, seed]);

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
    if (playerState === 'ended') setResting(0);
  }, [playerState]);

  const goTo = useCallback(
    (sec: number) => {
      const player = playerRef.current;
      if (!player || total === 0) return;
      setMessage('');
      const place = Math.max(0, Math.min(total - 1, sec));
      setResting(place);
      // Sound may only start from a click or a key press; this is one.
      void player.context.resume();
      player.playFrom(place);
    },
    [total],
  );

  const toggle = (): void => {
    const player = playerRef.current;
    if (playing && player) {
      setResting(player.position() ?? resting);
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
                    setPlanText(example.text);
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
              {problems.length + notes.length > 0 && (
                <ul className="cm-notes">
                  {problems.map((problem) => (
                    <li key={problem} className="bad">
                      {problem}
                    </li>
                  ))}
                  {notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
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
