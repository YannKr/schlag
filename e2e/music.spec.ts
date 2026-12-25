import { test, expect, type Page } from '@playwright/test';

import { installCapture } from './audioCapture';
import { startWorkout } from './helpers';

/**
 * Music in a workout, measured in the recorded output.
 *
 * What the engine composes is tested elsewhere. Here its worker is replaced
 * by one that renders a click at the first sample of every section over a
 * quiet steady tone. A click can be measured to the sample, so these tests
 * show what the player does with a track: whether each section starts on
 * the timer's own start time, through pause and skip, and whether the music
 * gives way to the beeps.
 */

test.skip(({ browserName }) => browserName !== 'chromium', 'audio capture runs in Chromium only');

const NAME = 'Music Probe';
const SECONDS = [4, 3, 4, 3, 4, 3];
const ON_TIME_MS = 10;
const GET_READY_MS = 3000;

function makeSequence(beeps: boolean) {
  const now = new Date().toISOString();
  return {
    id: 'music-probe',
    name: NAME,
    description: '',
    repeat_count: 1,
    rest_between_sets_seconds: 0,
    auto_advance: true,
    intervals: SECONDS.map((seconds, i) => ({
      id: `iv-${i}`,
      name: i % 2 === 0 ? 'Work' : 'Rest',
      duration_seconds: seconds,
      color: '#E5484D',
      note: '',
    })),
    audio_config: {
      use_voice_countdown: false,
      use_builtin_beeps: beeps,
      announce_interval_names: false,
      halfway_alert: false,
    },
    created_at: now,
    updated_at: now,
    last_used_at: null,
  };
}

/** Speaks the protocol of lib/audio/musicProtocol.ts. */
const CLICK_WORKER = `
  const streams = new Map();
  function render(id) {
    const s = streams.get(id);
    if (!s) return;
    while (s.frame < s.until && s.frame < s.total) {
      const n = Math.min(Math.round(s.rate / 4), s.total - s.frame);
      const left = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const f = s.frame + i;
        left[i] = 0.02 * Math.sin((2 * Math.PI * 3000 * f) / s.rate);
        for (const start of s.starts) {
          const d = f - start;
          if (d >= 0 && d < 40) left[i] = d < 20 ? 0.9 : -0.9;
        }
      }
      const right = left.slice();
      const frame = s.frame;
      s.frame += n;
      postMessage({ type: 'block', stream: id, frame, left, right });
    }
    if (s.frame >= s.total) postMessage({ type: 'end', stream: id });
  }
  onmessage = ({ data: m }) => {
    if (m.type === 'open') {
      let at = 0;
      const sections = m.spec.plan.segments.map((segment, index) => {
        const startSec = at;
        at += segment.seconds;
        return { ...segment, index, startSec, endSec: at };
      });
      streams.set(m.stream, {
        rate: m.sampleRate,
        frame: m.fromFrame,
        until: m.untilFrame,
        total: Math.round(at * m.sampleRate),
        starts: sections.map((s) => Math.round(s.startSec * m.sampleRate)),
      });
      postMessage({
        type: 'opened',
        stream: m.stream,
        totalFrames: Math.round(at * m.sampleRate),
        grid: { sections, seconds: at, drops: [] },
      });
      render(m.stream);
    } else if (m.type === 'extend') {
      const s = streams.get(m.stream);
      if (s) s.until = Math.max(s.until, m.untilFrame);
      render(m.stream);
    } else if (m.type === 'close') streams.delete(m.stream);
  };
`;

async function open(page: Page, options: { beeps: boolean; clicks: boolean }) {
  await installCapture(page, makeSequence(options.beeps));
  await page.addInitScript(
    ({ source, clicks }) => {
      localStorage.setItem(
        'schlag-storage\\schlag.settings',
        JSON.stringify({ musicBySequence: { 'music-probe': 'house' } }),
      );

      if (clicks) {
        const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
        const NativeWorker = window.Worker;
        window.Worker = class extends NativeWorker {
          constructor() {
            super(url);
          }
        };
      }

      // The audio clock against the wall clock, for the test's own use.
      const clock: Array<[number, number]> = [];
      (window as unknown as { __clock: typeof clock }).__clock = clock;
      const RecordedContext = window.AudioContext;
      window.AudioContext = class extends RecordedContext {
        constructor(contextOptions?: AudioContextOptions) {
          super(contextOptions);
          setInterval(() => {
            if (this.state !== 'running' || this.currentTime === 0) return;
            const now = Date.now();
            clock.push([now, this.currentTime * 1000 - now]);
          }, 3);
        }
      };
    },
    { source: CLICK_WORKER, clicks: options.clicks },
  );
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await startWorkout(page, NAME);
}

/**
 * When the current interval started according to the timer, epoch ms, and
 * its index. The app stores its timer when it goes to the background, so
 * the test pretends that it does.
 */
async function timerState(page: Page): Promise<{ index: number; startedAt: number }> {
  return page.evaluate(() => {
    const show = (state: string) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    show('hidden');
    const saved = Object.keys(localStorage)
      .map((key) => localStorage.getItem(key) ?? '')
      .find((value) => value.includes('absoluteStartTime'));
    show('visible');
    const { state } = JSON.parse(saved ?? '{}');
    return {
      index: state.currentIntervalIndex,
      startedAt: state.absoluteStartTime + state.pausedElapsed,
    };
  });
}

interface Recording {
  rate: number;
  startMs: number;
  samples: number[];
  /** Pairs of epoch ms and audio time minus epoch time, ms. */
  clock: Array<[number, number]>;
  contiguous: boolean;
}

async function recording(page: Page): Promise<Recording> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __audioTap: { sampleRate: number; blocks: Array<{ frame: number; data: Float32Array }> };
      __clock: Array<[number, number]>;
    };
    const { sampleRate, blocks } = w.__audioTap;
    return {
      rate: sampleRate,
      startMs: (blocks[0].frame / sampleRate) * 1000,
      samples: blocks.flatMap((block) => Array.from(block.data)),
      clock: w.__clock,
      contiguous: blocks.every(
        (block, i) => i === 0 || block.frame === blocks[i - 1].frame + blocks[i - 1].data.length,
      ),
    };
  });
}

/**
 * The audio time (ms) of an epoch time. The audio clock moves in steps, so
 * the largest difference is the true one. Only readings from around that
 * time count: on a busy machine the audio clock slips against the wall clock.
 */
function audioTime(rec: Recording, epochMs: number): number {
  const near = rec.clock.filter(([at]) => Math.abs(at - epochMs) < 700);
  return epochMs + Math.max(...near.map(([, offset]) => offset));
}

/**
 * Whether the audio clock ran evenly in the seconds before an instant. When
 * the machine is too busy the sound breaks off for a moment and everything
 * after it is late. The player closes such a gap within a few seconds, but
 * a section that starts right after it says nothing about the player.
 */
function steady(rec: Recording, epochMs: number): boolean {
  const offsets = [0, 1000, 2000, 3000, 4000].map((ms) => {
    const at = epochMs - ms;
    return rec.clock.some(([t]) => Math.abs(t - at) < 700) ? audioTime(rec, at) - at : null;
  });
  const known = offsets.filter((offset) => offset !== null);
  return Math.max(...known) - Math.min(...known) < 4;
}

/** Audio time (ms) of every click. */
function clicks({ rate, startMs, samples }: Recording): number[] {
  const found: number[] = [];
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) < 0.3) continue;
    found.push(startMs + (i / rate) * 1000);
    i += Math.round(rate * 0.2);
  }
  return found;
}

/** How far the nearest click is from an instant, ms. Positive is late. */
function distance(rec: Recording, epochMs: number): number {
  const at = audioTime(rec, epochMs);
  return clicks(rec)
    .map((click) => click - at)
    .reduce((best, d) => (Math.abs(d) < Math.abs(best) ? d : best), Infinity);
}

test.describe('Music in a workout', () => {
  test('every section starts on time, through pause and skip', async ({ page }) => {
    await open(page, { beeps: false, clicks: true });

    await page.waitForTimeout(GET_READY_MS + 1500);
    const first = await timerState(page);

    // Pause in the second interval, for a second and a bit.
    await page.waitForTimeout(3500);
    await page.getByRole('button', { name: 'Pause workout' }).click();
    await page.waitForTimeout(1300);
    await page.getByRole('button', { name: 'Resume workout' }).click();
    await page.waitForTimeout(3200);
    const afterPause = await timerState(page);

    // Skip the rest of the third.
    await page.getByRole('button', { name: 'Skip to next interval' }).click();
    await page.waitForTimeout(1000);
    const skipped = await timerState(page);
    await page.waitForTimeout(3500);
    const afterSkip = await timerState(page);

    const rec = await recording(page);
    expect(rec.contiguous, 'the recorder missed a block').toBe(true);
    expect([first.index, afterPause.index, skipped.index, afterSkip.index]).toEqual([0, 2, 3, 4]);

    const starts = {
      start: first.startedAt,
      second: first.startedAt + SECONDS[0] * 1000,
      afterPause: afterPause.startedAt,
      skip: skipped.startedAt,
      afterSkip: afterSkip.startedAt,
    };
    const late = Object.fromEntries(
      Object.entries(starts).map(([name, at]) => [name, distance(rec, at)]),
    );
    console.log('music against the timer (ms):', JSON.stringify(late));

    for (const name of ['second', 'afterPause', 'afterSkip'] as const) {
      if (!steady(rec, starts[name])) {
        test.info().annotations.push({ type: 'audio clock slipped', description: name });
        continue;
      }
      expect(Math.abs(late[name]), name).toBeLessThanOrEqual(ON_TIME_MS);
    }
    // A start or a skip happens now, so its sound can only follow. It has
    // to feel immediate.
    for (const [name, value] of Object.entries(late).filter(([key]) => key === 'start' || key === 'skip')) {
      expect(value, name).toBeGreaterThanOrEqual(-ON_TIME_MS);
      expect(value, name).toBeLessThanOrEqual(80);
    }
  });

  test('the music gives way to the beeps and the sum stays under full scale', async ({ page }) => {
    await open(page, { beeps: true, clicks: true });
    await page.waitForTimeout(GET_READY_MS + 1500);
    const first = await timerState(page);
    await page.waitForTimeout(5000);
    const rec = await recording(page);

    /**
     * Level of the steady 3 kHz tone in the 20 ms from an instant. Short and
     * with soft edges, so that neither the beeps nor a small change of speed
     * disturbs it.
     */
    const tone = (epochMs: number): number => {
      const from = Math.round(((audioTime(rec, epochMs) - rec.startMs) / 1000) * rec.rate);
      const n = Math.round(rec.rate * 0.02);
      let re = 0;
      let im = 0;
      for (let i = 0; i < n; i++) {
        const phase = (2 * Math.PI * 3000 * i) / rec.rate;
        const sample = rec.samples[from + i] * (1 - Math.cos((2 * Math.PI * i) / n));
        re += sample * Math.cos(phase);
        im += sample * Math.sin(phase);
      }
      return (2 * Math.hypot(re, im)) / n;
    };

    const countdown = first.startedAt + (SECONDS[0] - 2) * 1000;
    const before = tone(countdown - 400);
    expect(before, 'music plays').toBeGreaterThan(0.01);
    const under = Math.min(...[-20, 0, 20, 40].map((ms) => tone(countdown + ms)));
    expect(under / before, 'under a countdown beep').toBeLessThan(0.55);
    expect(tone(countdown + 600) / before, 'after it').toBeGreaterThan(0.9);

    let peak = 0;
    for (const sample of rec.samples) peak = Math.max(peak, Math.abs(sample));
    expect(peak).toBeLessThan(1);
  });

  test('the real engine plays in a workout and stops with it', async ({ page }) => {
    await open(page, { beeps: false, clicks: false });
    await expect(page.getByRole('button', { name: /^Music: House/ })).toBeVisible();
    await page.waitForTimeout(GET_READY_MS + 2500);
    await page.getByRole('button', { name: 'Pause workout' }).click();
    await page.waitForTimeout(800);

    const rec = await recording(page);
    const second = Math.round(rec.rate);
    const peakOf = (from: number, to: number): number =>
      rec.samples.slice(from, to).reduce((max, v) => Math.max(max, Math.abs(v)), 0);
    const end = rec.samples.length;
    expect(peakOf(0, end), 'music').toBeGreaterThan(0.1);
    expect(peakOf(0, end), 'full scale').toBeLessThan(1);
    expect(peakOf(end - Math.round(second / 4), end), 'silent when paused').toBeLessThan(0.002);
  });

  test('music is off unless it was chosen', async ({ page }) => {
    await installCapture(page, makeSequence(false));
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await startWorkout(page, NAME);
    await expect(page.getByRole('button', { name: /^Music: Off/ })).toBeVisible();
  });
});
