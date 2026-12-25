/** Where the music must be for the state of the timer (web). */

import { musicSectionStarts, musicTarget, sequenceForMusic } from '@/lib/audio/musicSync';
import { planFromSequence } from '@/lib/music/plan';
import { TimerEngine } from '@/lib/timer/timerEngine';
import type { Sequence } from '@/types/sequence';

const T0 = 1_700_000_000_000;

function makeSequence(overrides: Partial<Sequence> = {}): Sequence {
  return {
    id: 's',
    name: 'Test',
    description: '',
    repeat_count: 3,
    rest_between_sets_seconds: 10,
    auto_advance: true,
    intervals: [
      { id: 'a', name: 'Work', duration_seconds: 40, color: '#E5484D', note: '' },
      { id: 'b', name: 'Rest', duration_seconds: 20, color: '#5B5BD6', note: '' },
    ],
    audio_config: {
      use_voice_countdown: false,
      use_builtin_beeps: true,
      announce_interval_names: false,
      halfway_alert: false,
    },
    created_at: '',
    updated_at: '',
    last_used_at: null,
    ...overrides,
  };
}

/** Drives the real timer engine, so this breaks if its semantics change. */
function harness(sequence: Sequence) {
  const engine = new TimerEngine();
  const starts = musicSectionStarts(sequence);
  engine.startWorkout(sequence);
  return {
    engine,
    at(ms: number) {
      jest.setSystemTime(T0 + ms);
      engine.tick();
      return musicTarget(sequence, engine.getState(), starts);
    },
  };
}

beforeEach(() => jest.useFakeTimers({ now: T0 }));
afterEach(() => jest.useRealTimers());

describe('musicTarget', () => {
  it('keeps one origin while the timer runs, across rounds and set rests', () => {
    const { at } = harness(makeSequence());
    for (const ms of [0, 39_990, 40_010, 60_010, 69_000, 70_020, 150_000, 199_000]) {
      expect(at(ms)).toEqual({ originMs: T0, untilSec: null });
    }
  });

  it('is silent while paused and shifts by the length of the pause', () => {
    const { engine, at } = harness(makeSequence());
    at(10_000);
    engine.pause();
    expect(at(12_000)).toBeNull();
    jest.setSystemTime(T0 + 15_000);
    engine.resume();
    expect(at(15_016)?.originMs).toBe(T0 + 5_000);
    expect(at(50_000)?.originMs).toBe(T0 + 5_000);
  });

  it('jumps to the start of the next section on a skip', () => {
    const { engine, at } = harness(makeSequence());
    at(10_000);
    engine.skip();
    // Second 40 of the track belongs to this instant.
    expect(at(10_000)?.originMs).toBe(T0 + 10_000 - 40_000);
  });

  it('is silent when the workout is over', () => {
    const { at } = harness(makeSequence({ repeat_count: 1 }));
    expect(at(59_000)).not.toBeNull();
    expect(at(60_010)).toBeNull();
  });

  it('stops at the end of the interval when the timer waits for a tap', () => {
    const { engine, at } = harness(makeSequence({ auto_advance: false }));
    expect(at(1_000)?.untilSec).toBe(40);
    at(45_000);
    engine.skip();
    expect(at(45_000)).toEqual({ originMs: T0 + 5_000, untilSec: 60 });
  });

  it('starts over when an open-ended workout outlasts the track', () => {
    const sequence = makeSequence({ repeat_count: 0 });
    const written = sequenceForMusic(sequence).repeat_count;
    expect(written).toBe(39); // 45 minutes of 70 s rounds
    const { at } = harness(sequence);
    const wrap = (written - 1) * 70_000;
    expect(at(wrap - 5_000)).toEqual({ originMs: T0, untilSec: (written - 1) * 70 });
    expect(at(wrap + 1_000)?.originMs).toBe(T0 + wrap);
  });

  it('ends with the round after "finish after this round"', () => {
    const { engine, at } = harness(makeSequence({ repeat_count: 0 }));
    at(71_000);
    engine.requestFinishAfterRound();
    expect(at(72_000)?.untilSec).toBe(130);
  });

  it('counts the same sections as the plan the engine gets', () => {
    for (const overrides of [
      {},
      { repeat_count: 1 },
      { repeat_count: 0 },
      { repeat_count: 0, rest_between_sets_seconds: 0 },
      { repeat_count: 99 },
    ]) {
      const sequence = makeSequence(overrides);
      const plan = planFromSequence(sequenceForMusic(sequence));
      const starts = musicSectionStarts(sequence);
      expect(plan.segments).toHaveLength(starts.length - 1);
      let start = 0;
      plan.segments.forEach((segment, i) => {
        expect(starts[i]).toBe(start);
        start += segment.seconds;
      });
    }
  });
});
