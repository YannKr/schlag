import { test, expect, type Page } from '@playwright/test';

import { startWorkout } from './helpers';

/**
 * Tests of the real audio output.
 *
 * The unit tests mock the tone generator, so they cannot see what reaches
 * the speakers. These tests record everything the app sends to the Web
 * Audio destination during a real workout and check the signal itself:
 * that it never goes past full scale, that each moment has one cue, and
 * that the cues come at the right time.
 *
 * Chromium only: headless Chromium plays no sound. Headless Firefox plays
 * through the speakers of the machine that runs the tests.
 */

test.skip(({ browserName }) => browserName !== 'chromium', 'audio capture runs in Chromium only');

// ---------------------------------------------------------------------------
// Fixture: a known sequence, written straight to storage
// ---------------------------------------------------------------------------

const SEQUENCE_NAME = 'Audio Probe';
const INTERVAL_SECONDS = 4;
const INTERVAL_COUNT = 3;

function makeSequence(intervalCount = INTERVAL_COUNT) {
  const now = new Date().toISOString();
  return {
    id: 'audio-probe',
    name: SEQUENCE_NAME,
    description: '',
    repeat_count: 1,
    rest_between_sets_seconds: 0,
    auto_advance: true,
    intervals: Array.from({ length: intervalCount }, (_, i) => ({
      id: `iv-${i}`,
      name: `Part ${i + 1}`,
      duration_seconds: INTERVAL_SECONDS,
      color: '#E63946',
      note: '',
    })),
    audio_config: {
      use_voice_countdown: false,
      use_builtin_beeps: true,
      announce_interval_names: false,
      halfway_alert: false,
    },
    created_at: now,
    updated_at: now,
    last_used_at: null,
  };
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

interface SoundEvent {
  /** Start, ms on the audio clock. */
  startMs: number;
  durationMs: number;
  /** Largest absolute sample value. 1.0 is full scale. */
  peak: number;
}

interface Capture {
  events: SoundEvent[];
  /** False when the recorder missed a block; the events cannot be trusted. */
  contiguous: boolean;
  /** Text of every speechSynthesis.speak() call. */
  spoken: string[];
}

/**
 * Record what the app sends to the audio destination. Every connection to
 * the destination is routed through a recording node first, so the record
 * is the final signal, after the app's own output bus.
 */
async function installCapture(page: Page, sequence = makeSequence()) {
  await page.addInitScript((sequence) => {
    // react-native-mmkv on web: "<instance id>\\<key>" in localStorage.
    localStorage.setItem('schlag-storage\\schlag.sequences', JSON.stringify([sequence]));

    const tap = {
      sampleRate: 0,
      blocks: [] as Array<{ t: number; data: Float32Array }>,
      spoken: [] as string[],
    };
    (window as unknown as { __audioTap: typeof tap }).__audioTap = tap;

    const taps = new WeakMap<BaseAudioContext, AudioNode>();
    const recorders = new WeakSet<AudioNode>();
    const connect = AudioNode.prototype.connect as (...args: unknown[]) => unknown;

    AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
      const destination = args[0];
      if (destination instanceof AudioDestinationNode && !recorders.has(this)) {
        const ctx = this.context;
        let entry = taps.get(ctx);
        if (!entry) {
          entry = ctx.createGain();
          const recorder = ctx.createScriptProcessor(4096, 1, 1);
          recorders.add(recorder);
          tap.sampleRate = ctx.sampleRate;
          recorder.onaudioprocess = (e) => {
            const input = e.inputBuffer.getChannelData(0);
            tap.blocks.push({ t: e.playbackTime, data: new Float32Array(input) });
            e.outputBuffer.getChannelData(0).set(input);
          };
          connect.call(entry, recorder);
          connect.call(recorder, ctx.destination);
          taps.set(ctx, entry);
        }
        return connect.call(this, entry, ...args.slice(1));
      }
      return connect.apply(this, args);
    } as typeof AudioNode.prototype.connect;

    if (window.speechSynthesis) {
      const speak = window.speechSynthesis.speak.bind(window.speechSynthesis);
      window.speechSynthesis.speak = (utterance) => {
        tap.spoken.push(utterance.text);
        speak(utterance);
      };
    }
  }, sequence);
}

/** Reduce the recording to its separate sounds. Runs in the page. */
async function readCapture(page: Page): Promise<Capture> {
  return page.evaluate(() => {
    const tap = (
      window as unknown as {
        __audioTap: {
          sampleRate: number;
          blocks: Array<{ t: number; data: Float32Array }>;
          spoken: string[];
        };
      }
    ).__audioTap;
    const { sampleRate, blocks } = tap;

    const SILENCE = 1e-3;
    // Sounds closer than this are one cue: the end double-beep has a 50 ms
    // gap and the flourish has 30 ms gaps.
    const JOIN_MS = 100;

    const events: Array<{ startMs: number; durationMs: number; peak: number }> = [];
    let contiguous = true;
    let current: { start: number; end: number; peak: number } | null = null;

    for (let b = 0; b < blocks.length; b++) {
      const block = blocks[b];
      if (b > 0) {
        const expected = blocks[b - 1].t + blocks[b - 1].data.length / sampleRate;
        if (Math.abs(block.t - expected) > 1 / sampleRate) contiguous = false;
      }
      for (let i = 0; i < block.data.length; i++) {
        const value = Math.abs(block.data[i]);
        if (value <= SILENCE) continue;
        const t = (block.t + i / sampleRate) * 1000;
        if (current && t - current.end <= JOIN_MS) {
          current.end = t;
          current.peak = Math.max(current.peak, value);
        } else {
          if (current) {
            events.push({
              startMs: current.start,
              durationMs: current.end - current.start,
              peak: current.peak,
            });
          }
          current = { start: t, end: t, peak: value };
        }
      }
    }
    if (current) {
      events.push({
        startMs: current.start,
        durationMs: current.end - current.start,
        peak: current.peak,
      });
    }

    return { events, contiguous, spoken: tap.spoken };
  });
}

// ---------------------------------------------------------------------------
// Expectations
// ---------------------------------------------------------------------------

const SINGLE_BEEP_MS = 80;
const DOUBLE_BEEP_MS = 210;
const FLOURISH_MS = 420;

/**
 * The cues of the probe workout: offset from the first beep (ms) and
 * length (ms). One cue for each moment.
 */
function expectedCues(): Array<{ atMs: number; durationMs: number }> {
  const cues = [{ atMs: 0, durationMs: SINGLE_BEEP_MS }];
  for (let i = 0; i < INTERVAL_COUNT; i++) {
    const endMs = (i + 1) * INTERVAL_SECONDS * 1000;
    for (const seconds of [3, 2, 1]) {
      cues.push({ atMs: endMs - seconds * 1000, durationMs: SINGLE_BEEP_MS });
    }
    cues.push({
      atMs: endMs,
      durationMs: i === INTERVAL_COUNT - 1 ? FLOURISH_MS : DOUBLE_BEEP_MS,
    });
  }
  return cues;
}

const WORKOUT_MS = INTERVAL_COUNT * INTERVAL_SECONDS * 1000;

/** Length of the default get-ready countdown (ms). */
const GET_READY_MS = 3000;

/** Start the probe workout and wait until its last cue has sounded. */
async function runProbeWorkout(
  page: Page,
  afterStart?: () => Promise<void>,
  sequence = makeSequence(),
): Promise<Capture> {
  await installCapture(page, sequence);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await startWorkout(page, SEQUENCE_NAME);
  await afterStart?.();

  // Get-ready countdown, the workout, and the flourish.
  await page.waitForTimeout(GET_READY_MS + WORKOUT_MS + 1500);
  return readCapture(page);
}

function expectCleanWorkout(capture: Capture) {
  expect(capture.contiguous, 'the recorder missed a block').toBe(true);

  const expected = expectedCues();
  expect(
    capture.events.map((e) => Math.round(e.durationMs)),
    'one cue for each moment, each of the right length',
  ).toHaveLength(expected.length);

  // The first countdown beep is the time reference. The very first beep
  // can be late, because it waits for the audio context to start.
  const reference = capture.events[1].startMs - expected[1].atMs;

  capture.events.forEach((event, i) => {
    const offset = event.startMs - reference - expected[i].atMs;
    if (i === 0) {
      expect(offset, 'first beep').toBeGreaterThanOrEqual(-10);
      expect(offset, 'first beep').toBeLessThanOrEqual(400);
    } else {
      expect(Math.abs(offset), `cue ${i} is on time`).toBeLessThanOrEqual(10);
    }
    expect(Math.abs(event.durationMs - expected[i].durationMs), `cue ${i} length`).toBeLessThanOrEqual(15);
    expect(event.peak, `cue ${i} stays under full scale`).toBeLessThan(1);
    expect(event.peak, `cue ${i} is audible`).toBeGreaterThan(0.3);
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('Audio output', () => {
  test('a workout plays one clean cue for each moment, on time', async ({ page }) => {
    const capture = await runProbeWorkout(page);

    expectCleanWorkout(capture);
  });

  test('nothing is spoken when the voice countdown is off', async ({ page }) => {
    const capture = await runProbeWorkout(page);

    // The silent prewarm (one space) is allowed; words are not.
    expect(capture.spoken.filter((text) => text.trim() !== '')).toEqual([]);
  });

  test('the cues still play when the page gets no animation frames', async ({ page }) => {
    // A background tab gets no animation frames. The tones are scheduled
    // on the audio clock ahead of time, so they must not need them.
    const capture = await runProbeWorkout(page, async () => {
      // Let the get-ready countdown end and the workout start, as it would
      // before a user switches to another tab.
      await page.waitForTimeout(GET_READY_MS + 500);
      await page.evaluate(() => {
        window.requestAnimationFrame = () => 0;
      });
    });

    expectCleanWorkout(capture);
  });

  test('tones that overlap stay under full scale', async ({ page }) => {
    // Two skips in a row start two start beeps almost together: the same
    // pitch at full scale. How much they add up depends on their phase,
    // which a click cannot control, so the test does it several times.
    const DOUBLE_SKIPS = 8;

    const capture = await runProbeWorkout(
      page,
      async () => {
        await page.waitForTimeout(GET_READY_MS + 1500);
        await page.evaluate(async (count) => {
          const skip = document.querySelector<HTMLElement>(
            '[aria-label="Skip to next interval"]',
          );
          for (let i = 0; i < count; i++) {
            skip?.click();
            skip?.click();
            await new Promise((resolve) => setTimeout(resolve, 400));
          }
        }, DOUBLE_SKIPS);
      },
      makeSequence(DOUBLE_SKIPS * 2 + 4),
    );

    // No check that the record is complete: sixteen skips keep the page
    // busy and the recorder can miss a block. A missed block can only hide
    // samples. It cannot make a peak that was not there.
    const single = capture.events[0].peak;
    const loudest = Math.max(...capture.events.map((e) => e.peak));

    // At least one pair added up: something is louder than one beep alone.
    expect(loudest, 'tones overlapped').toBeGreaterThan(single * 1.02);
    expect(loudest, 'the output stays under full scale').toBeLessThan(1);
  });
});
