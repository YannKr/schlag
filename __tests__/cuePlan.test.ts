/**
 * Unit tests for the cue plan: which tone plays at which moment.
 *
 * The rule under test is one tone per moment. Each case pins a boundary
 * where two tones used to play together.
 */

import { computeUpcomingCues, CUE_STALE_MS, type CuePlanOptions } from '@/lib/timer/cuePlan';
import type { Sequence } from '@/types/sequence';
import type { TimerState } from '@/types/timer';

const T0 = 1_000_000;

function makeSequence(overrides: Partial<Sequence> = {}): Sequence {
  return {
    id: 'seq-1',
    name: 'Test',
    description: '',
    repeat_count: 1,
    rest_between_sets_seconds: 0,
    auto_advance: true,
    intervals: [
      { id: 'a', name: 'A', duration_seconds: 5, color: '#E63946', note: '' },
      { id: 'b', name: 'B', duration_seconds: 5, color: '#00B4D8', note: '' },
    ],
    audio_config: {
      use_voice_countdown: false,
      use_builtin_beeps: true,
      announce_interval_names: false,
      halfway_alert: false,
    },
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    last_used_at: null,
    ...overrides,
  };
}

function makeState(overrides: Partial<TimerState> = {}): TimerState {
  return {
    status: 'running',
    sequenceId: 'seq-1',
    currentIntervalIndex: 0,
    currentRound: 1,
    absoluteStartTime: T0,
    pausedElapsed: 0,
    pausedAt: null,
    isRestBetweenSets: false,
    finishAfterRound: false,
    ...overrides,
  };
}

function options(overrides: Partial<CuePlanOptions> = {}): CuePlanOptions {
  return {
    now: T0,
    horizonMs: 600_000,
    beeps: true,
    halfway: false,
    startCueForCurrent: true,
    idPrefix: 'w1-',
    ...overrides,
  };
}

/** The plan as "offset-from-T0:tone" strings, in time order. */
function plan(sequence: Sequence, state: TimerState, opts: CuePlanOptions): string[] {
  return computeUpcomingCues(sequence, state, opts)
    .slice()
    .sort((x, y) => x.atMs - y.atMs)
    .map((c) => `${c.atMs - T0}:${c.tone}`);
}

describe('computeUpcomingCues', () => {
  it('plans a whole two-interval workout', () => {
    expect(plan(makeSequence(), makeState(), options())).toEqual([
      '0:intervalStart',
      '2000:countdown3',
      '3000:countdown2',
      '4000:countdown1',
      '5000:intervalEnd',
      '7000:countdown3',
      '8000:countdown2',
      '9000:countdown1',
      '10000:workoutComplete',
    ]);
  });

  it('never puts two tones on the same moment', () => {
    const sequence = makeSequence({
      repeat_count: 3,
      rest_between_sets_seconds: 4,
      audio_config: {
        use_voice_countdown: false,
        use_builtin_beeps: true,
        announce_interval_names: false,
        halfway_alert: true,
      },
      intervals: [
        { id: 'a', name: 'A', duration_seconds: 2, color: '#E63946', note: '' },
        { id: 'b', name: 'B', duration_seconds: 12, color: '#00B4D8', note: '' },
        { id: 'c', name: 'C', duration_seconds: 1, color: '#00B4D8', note: '' },
      ],
    });
    const times = computeUpcomingCues(sequence, makeState(), options({ halfway: true })).map(
      (c) => c.atMs,
    );
    expect(new Set(times).size).toBe(times.length);
  });

  it('gives every cue a different id', () => {
    const sequence = makeSequence({ repeat_count: 3, rest_between_sets_seconds: 4 });
    const ids = computeUpcomingCues(sequence, makeState(), options()).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => id.startsWith('w1-'))).toBe(true);
  });

  it('plays no start beep after an end double-beep', () => {
    const tones = plan(makeSequence(), makeState(), options());
    expect(tones).toContain('5000:intervalEnd');
    expect(tones).not.toContain('5000:intervalStart');
  });

  it('plays a start beep and no end beep when a rest ends', () => {
    const sequence = makeSequence({
      repeat_count: 2,
      rest_between_sets_seconds: 4,
      intervals: [{ id: 'a', name: 'A', duration_seconds: 5, color: '#E63946', note: '' }],
    });
    expect(plan(sequence, makeState(), options())).toEqual([
      '0:intervalStart',
      '2000:countdown3',
      '3000:countdown2',
      '4000:countdown1',
      '5000:intervalEnd',
      // Rest, 4 s: countdown warns that work is about to start.
      '6000:countdown3',
      '7000:countdown2',
      '8000:countdown1',
      '9000:intervalStart',
      '11000:countdown3',
      '12000:countdown2',
      '13000:countdown1',
      '14000:workoutComplete',
    ]);
  });

  it('leaves out a countdown beep that would land on the start of its interval', () => {
    const sequence = makeSequence({
      intervals: [{ id: 'a', name: 'A', duration_seconds: 2, color: '#E63946', note: '' }],
    });
    expect(plan(sequence, makeState(), options())).toEqual([
      '0:intervalStart',
      '1000:countdown1',
      '2000:workoutComplete',
    ]);
  });

  it('plays no start beep for an interval reached by auto-advance', () => {
    const state = makeState({ currentIntervalIndex: 1, absoluteStartTime: T0 });
    const tones = plan(makeSequence(), state, options({ startCueForCurrent: false }));
    expect(tones[0]).toBe('2000:countdown3');
  });

  it('adds the halfway beep to work intervals of 10 s or more', () => {
    const sequence = makeSequence({
      intervals: [
        { id: 'a', name: 'A', duration_seconds: 9, color: '#E63946', note: '' },
        { id: 'b', name: 'B', duration_seconds: 10, color: '#00B4D8', note: '' },
      ],
    });
    const tones = plan(sequence, makeState(), options({ halfway: true }));
    expect(tones.filter((t) => t.endsWith(':halfway'))).toEqual(['14000:halfway']);
  });

  it('keeps only the completion flourish when beeps are off', () => {
    expect(plan(makeSequence(), makeState(), options({ beeps: false }))).toEqual([
      '10000:workoutComplete',
    ]);
  });

  it('stops at the first boundary when auto-advance is off', () => {
    const tones = plan(makeSequence({ auto_advance: false }), makeState(), options());
    expect(tones[tones.length - 1]).toBe('5000:intervalEnd');
  });

  it('shifts every cue by the time spent paused', () => {
    const tones = plan(makeSequence(), makeState({ pausedElapsed: 700 }), options({ now: T0 + 700 }));
    expect(tones[0]).toBe('700:intervalStart');
    expect(tones[tones.length - 1]).toBe('10700:workoutComplete');
  });

  it('plans nothing while paused', () => {
    const state = makeState({ status: 'paused', pausedAt: T0 + 1000 });
    expect(plan(makeSequence(), state, options({ now: T0 + 1000 }))).toEqual([]);
  });

  it('drops cues older than the stale limit and keeps newer ones', () => {
    const now = T0 + 2000 + CUE_STALE_MS;
    const tones = plan(makeSequence(), makeState(), options({ now }));
    expect(tones[0]).toBe('2000:countdown3');

    const later = plan(makeSequence(), makeState(), options({ now: now + 1 }));
    expect(later[0]).toBe('3000:countdown2');
  });

  it('plans no further than the horizon', () => {
    const tones = plan(makeSequence(), makeState(), options({ horizonMs: 3500 }));
    expect(tones).toEqual(['0:intervalStart', '2000:countdown3', '3000:countdown2']);
  });

  it('plans across rounds in infinite mode until the horizon', () => {
    const sequence = makeSequence({ repeat_count: 0 });
    const tones = plan(sequence, makeState(), options({ horizonMs: 25_000 }));
    expect(tones.filter((t) => t.endsWith(':workoutComplete'))).toEqual([]);
    expect(tones).toContain('20000:intervalEnd');
  });

  it('gives only the flourish once the workout has completed, however late', () => {
    const state = makeState({ status: 'completed', currentIntervalIndex: 1, absoluteStartTime: T0 + 5000 });
    const cues = computeUpcomingCues(makeSequence(), state, options({ now: T0 + 3_600_000 }));
    expect(cues).toEqual([{ id: 'w1-r1-i1-work-end', atMs: T0 + 10000, tone: 'workoutComplete' }]);
  });

  it('gives no flourish when the user skipped out of the last interval', () => {
    const state = makeState({ status: 'completed', currentIntervalIndex: 1, absoluteStartTime: T0 + 5000 });
    expect(computeUpcomingCues(makeSequence(), state, options({ now: T0 + 6000 }))).toEqual([]);
  });

  it('uses the same id for the flourish before and after completion', () => {
    const running = makeState({ currentIntervalIndex: 1, absoluteStartTime: T0 + 5000 });
    const before = computeUpcomingCues(makeSequence(), running, options({ now: T0 + 9000 }));
    const after = computeUpcomingCues(
      makeSequence(),
      { ...running, status: 'completed' },
      options({ now: T0 + 10020 }),
    );
    expect(before.find((c) => c.tone === 'workoutComplete')).toEqual(after[0]);
  });
});

describe('voice cues', () => {
  const spoken = (sequence: Sequence, overrides: Partial<CuePlanOptions> = {}, state = makeState()) =>
    computeUpcomingCues(sequence, state, options({ voice: true, ...overrides }))
      .filter((cue) => cue.tone.startsWith('say:'))
      .map((cue) => [cue.tone, cue.atMs - T0]);

  it('counts down and names the next interval, each just after its beep', () => {
    expect(spoken(makeSequence())).toEqual([
      ['say:3', 2100],
      ['say:2', 3100],
      ['say:1', 4100],
      ['say:next B', 5230],
      ['say:3', 7100],
      ['say:2', 8100],
      ['say:1', 9100],
    ]);
  });

  it('is off unless asked for', () => {
    expect(spoken(makeSequence(), { voice: false })).toEqual([]);
  });

  it('still speaks when the beeps are off', () => {
    expect(spoken(makeSequence(), { beeps: false })).toHaveLength(7);
  });

  it('names the first interval only when names are announced', () => {
    expect(spoken(makeSequence(), { announceNames: true })[0]).toEqual(['say:next A', 230]);
  });

  it('gives a name the same id before and after the boundary, so it plays once', () => {
    const name = (cues: ReturnType<typeof computeUpcomingCues>) =>
      cues.find((cue) => cue.tone === 'say:next B');
    const before = name(computeUpcomingCues(makeSequence(), makeState(), options({ voice: true })));
    const after = name(
      computeUpcomingCues(
        makeSequence(),
        makeState({ currentIntervalIndex: 1, absoluteStartTime: T0 + 5000 }),
        options({ voice: true, now: T0 + 5010, announceCurrent: true }),
      ),
    );
    expect(before).toBeDefined();
    expect(after).toEqual(before);
  });

  it('does not name an interval too short to be named before its countdown', () => {
    const sequence = makeSequence();
    sequence.intervals[1].duration_seconds = 4;
    expect(spoken(sequence).map(([tone]) => tone)).not.toContain('say:next B');
  });

  it('says halfway when the alert is on', () => {
    const sequence = makeSequence();
    sequence.intervals[0].duration_seconds = 20;
    expect(spoken(sequence, { halfway: true })).toContainEqual(['say:halfway', 10_100]);
  });
});
