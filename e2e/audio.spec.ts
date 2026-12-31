import { test, expect, type Page } from '@playwright/test';

import { startWorkout } from './helpers';

/**
 * Tests of the real audio output.
 *
 * The unit tests mock the tone generator, so they cannot see what reaches
 * the speakers. These tests record everything the app sends to the Web
 * Audio destination during a real workout and check the signal itself:
 * that it never goes past full scale, that no tone is cut off with a click,
 * that each moment has one cue, and that the cues come at the right time.
 *
 * Chromium and Firefox, because their audio engines differ: a limiter that
 * was clean in Chromium made Firefox cut off every beep. The recording is
 * taken before a silent gain node, so the tests make no sound. WebKit is
 * left out: its Playwright build delivers no recorder blocks.
 */

test.skip(({ browserName }) => browserName === 'webkit', 'audio capture does not run in WebKit');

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
  /**
   * Largest step between two samples in a row. A clean tone here stays under
   * 0.07; a tone that is cut off jumps further, which is heard as a click.
   */
  maxJump: number;
}

interface Capture {
  events: SoundEvent[];
  /** False when the recorder missed a block; the events cannot be trusted. */
  contiguous: boolean;
  /** Number of recorded blocks. 0 when the audio clock never ran. */
  blocks: number;
  /** Text of every speechSynthesis.speak() call. */
  spoken: string[];
}

/**
 * Record what the app sends to the audio destination. Every connection to
 * the destination is routed through a recording node first, so the record
 * is the final signal, after the app's own output bus.
 *
 * The recorder is an AudioWorklet: it runs on the audio thread and gets
 * every sample, however busy the page is. (A ScriptProcessorNode runs on
 * the main thread and drops blocks on a slow machine.) The context is held
 * suspended until the recorder is in place, so the first beep is on record.
 */
async function installCapture(page: Page, sequence = makeSequence(), deviceDelayMs = 0) {
  await page.addInitScript(([seq, delayMs]) => {
    // react-native-mmkv on web: "<instance id>\\<key>" in localStorage.
    localStorage.setItem('schlag-storage\\schlag.sequences', JSON.stringify([seq]));

    const tap = {
      sampleRate: 0,
      blocks: [] as Array<{ frame: number; data: Float32Array }>,
      spoken: [] as string[],
    };
    (window as unknown as { __audioTap: typeof tap }).__audioTap = tap;

    const recorderSource = `
      registerProcessor('tap-recorder', class extends AudioWorkletProcessor {
        constructor() {
          super();
          this.buffer = new Float32Array(4096);
          this.filled = 0;
          this.startFrame = 0;
        }
        process(inputs) {
          const input = inputs[0] && inputs[0][0];
          if (this.filled === 0) this.startFrame = currentFrame;
          if (input) this.buffer.set(input, this.filled);
          else this.buffer.fill(0, this.filled, this.filled + 128);
          this.filled += 128;
          if (this.filled === this.buffer.length) {
            this.port.postMessage({ frame: this.startFrame, data: this.buffer.slice() });
            this.filled = 0;
          }
          return true;
        }
      });
    `;
    const recorderUrl = URL.createObjectURL(
      new Blob([recorderSource], { type: 'application/javascript' }),
    );

    const taps = new WeakMap<BaseAudioContext, AudioNode>();
    const connect = AudioNode.prototype.connect as (...args: unknown[]) => unknown;
    const NativeAudioContext = window.AudioContext;

    window.AudioContext = class extends NativeAudioContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        tap.sampleRate = this.sampleRate;

        const entry = this.createGain();
        const silent = this.createGain();
        silent.gain.value = 0;
        connect.call(entry, silent);
        connect.call(silent, this.destination);
        taps.set(this, entry);

        // Hold the context until the recorder listens.
        const resume = super.resume.bind(this);
        const ready = this.audioWorklet.addModule(recorderUrl).then(async () => {
          await new Promise((done) => setTimeout(done, delayMs));
          const recorder = new AudioWorkletNode(this, 'tap-recorder', {
            numberOfInputs: 1,
            numberOfOutputs: 0,
          });
          recorder.port.onmessage = (e) => tap.blocks.push(e.data);
          connect.call(entry, recorder);
        });
        this.resume = () => ready.then(resume);
        void super.suspend().then(() => this.resume());
      }
    };

    AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
      const entry = taps.get(this.context);
      if (args[0] instanceof AudioDestinationNode && entry && this !== entry) {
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
  }, [sequence, deviceDelayMs] as const);
}

/** Reduce the recording to its separate sounds. Runs in the page. */
async function readCapture(page: Page): Promise<Capture> {
  return page.evaluate(() => {
    const tap = (
      window as unknown as {
        __audioTap: {
          sampleRate: number;
          blocks: Array<{ frame: number; data: Float32Array }>;
          spoken: string[];
        };
      }
    ).__audioTap;
    const { sampleRate, blocks } = tap;

    const SILENCE = 1e-3;
    // Sounds closer than this are one cue: the end double-beep has a 50 ms
    // gap and the flourish has 30 ms gaps.
    const JOIN_MS = 100;

    const events: Array<{ startMs: number; durationMs: number; peak: number; maxJump: number }> = [];
    let contiguous = true;
    let current: { start: number; end: number; peak: number; maxJump: number } | null = null;
    let previous = 0;

    for (let b = 0; b < blocks.length; b++) {
      const block = blocks[b];
      if (b > 0 && block.frame !== blocks[b - 1].frame + blocks[b - 1].data.length) {
        contiguous = false;
      }
      for (let i = 0; i < block.data.length; i++) {
        const value = Math.abs(block.data[i]);
        const jump = Math.abs(block.data[i] - previous);
        previous = block.data[i];
        if (value <= SILENCE) {
          // The step down to silence belongs to the sound that just ended.
          if (current) current.maxJump = Math.max(current.maxJump, jump);
          continue;
        }
        const t = ((block.frame + i) / sampleRate) * 1000;
        if (current && t - current.end <= JOIN_MS) {
          current.end = t;
          current.peak = Math.max(current.peak, value);
          current.maxJump = Math.max(current.maxJump, jump);
        } else {
          if (current) {
            events.push({
              startMs: current.start,
              durationMs: current.end - current.start,
              peak: current.peak,
              maxJump: current.maxJump,
            });
          }
          current = { start: t, end: t, peak: value, maxJump: jump };
        }
      }
    }
    if (current) {
      events.push({
        startMs: current.start,
        durationMs: current.end - current.start,
        peak: current.peak,
        maxJump: current.maxJump,
      });
    }

    return { events, contiguous, blocks: blocks.length, spoken: tap.spoken };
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

/** A larger step between samples is a click. The flourish reaches 0.07. */
const MAX_CLEAN_JUMP = 0.09;

const WORKOUT_MS = INTERVAL_COUNT * INTERVAL_SECONDS * 1000;

/** Length of the default get-ready countdown (ms). */
const GET_READY_MS = 3000;

/** Start the probe workout and wait until its last cue has sounded. */
async function runProbeWorkout(
  page: Page,
  afterStart?: () => Promise<void>,
  sequence = makeSequence(),
  deviceDelayMs = 0,
): Promise<Capture> {
  await installCapture(page, sequence, deviceDelayMs);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await startWorkout(page, SEQUENCE_NAME);
  await afterStart?.();

  // Get-ready countdown, the workout, and the flourish.
  await page.waitForTimeout(GET_READY_MS + WORKOUT_MS + 1500);
  return readCapture(page);
}

function expectRecorded(capture: Capture) {
  expect(capture.blocks, 'audio was recorded (Firefox needs a sound device)').toBeGreaterThan(0);
  expect(capture.contiguous, 'the recorder missed a block').toBe(true);
}

function expectCleanWorkout(capture: Capture) {
  expectRecorded(capture);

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
    expect(event.maxJump, `cue ${i} has no click`).toBeLessThan(MAX_CLEAN_JUMP);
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

  test('the first beep plays when the sound device is slow to start', async ({ page }) => {
    // Bluetooth headphones and CI machines need a second or more. The app
    // must open the device during GET READY, not when the first beep is due.
    const capture = await runProbeWorkout(page, undefined, makeSequence(), 1500);

    expectCleanWorkout(capture);
  });

  test('nothing is spoken when the voice countdown is off', async ({ page }) => {
    const capture = await runProbeWorkout(page);

    expect(capture.spoken).toEqual([]);
  });

  test('the voice countdown plays recorded clips and no browser speech', async ({ page }) => {
    const sequence = makeSequence(2);
    sequence.audio_config.use_voice_countdown = true;
    sequence.intervals.forEach((interval, i) => {
      interval.duration_seconds = 5;
      interval.name = ['Work', 'My own name'][i];
    });
    const capture = await runProbeWorkout(page, undefined, sequence);

    // System speech bypasses the output bus and makes a noise in Firefox.
    expect(capture.spoken).toEqual([]);
    expectRecorded(capture);

    // A word follows its beep closely, so the two are one longer sound.
    const durations = capture.events.map((e) => e.durationMs);
    expect(durations, 'start, 3-2-1, next, 3-2-1, flourish').toHaveLength(9);
    expect(durations[0], 'the start beep has no word').toBeLessThan(100);
    for (const i of [1, 2, 3, 5, 6, 7]) {
      expect(durations[i], `cue ${i} has a word`).toBeGreaterThan(300);
    }
    expect(durations[4], 'the boundary announces the next interval').toBeGreaterThan(600);
    for (const event of capture.events) expect(event.peak).toBeLessThan(1);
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

    expectRecorded(capture);

    const single = capture.events[0].peak;
    const loudest = Math.max(...capture.events.map((e) => e.peak));

    // At least one pair added up: something is louder than one beep alone.
    expect(loudest, 'tones overlapped').toBeGreaterThan(single * 1.02);
    expect(loudest, 'the output stays under full scale').toBeLessThan(1);
  });
});
