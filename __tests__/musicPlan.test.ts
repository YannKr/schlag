import { flattenSequenceToTimeline } from '@/lib/timer/timerCalculations';
import { sequenceForMusic } from '@/lib/audio/musicSync';
import type { Sequence } from '@/types/sequence';
import { buildGrid } from '../lib/music/grid';
import { MAX_CLASS_SECONDS, parsePlan, planFromSequence } from '../lib/music/plan';

/** "w40 r20": kind and seconds of every segment. */
function short(text: string): string {
  const letter = { warmup: 'U', work: 'w', rest: 'r', cooldown: 'C' };
  return parsePlan(text).plan.segments.map((s) => letter[s.kind] + s.seconds).join(' ');
}

function times(count: number, body: string, between?: string): string {
  return Array.from({ length: count }, () => body).join(between ? ` ${between} ` : ' ');
}

function total(text: string): number {
  return parsePlan(text).plan.segments.reduce((sum, s) => sum + s.seconds, 0);
}

describe('parsePlan', () => {
  it.each([
    ['30/30 x 10', times(10, 'w30 r30')],
    ['8 × 40/20', times(8, 'w40 r20')],
    ['40 on 20 off x 8', times(8, 'w40 r20')],
    ['Tabata x 8', times(8, 'w20 r10')],
    ['EMOM 10', times(10, 'w60')],
    ['every 90 seconds for 15 minutes', times(10, 'w90')],
    ['12 x 3 min rounds 1 min rest boxing, grime', times(12, 'w180 r60')],
    ['3 x (45/15 x 6) 2:00 between blocks', times(3, times(6, 'w45 r15'), 'r120')],
    ['2 sets of 8 x 20/10, 2 min between sets', times(2, times(8, 'w20 r10'), 'r120')],
    ['pyramid 20-40-60-40-20 with 20 rest', 'w20 r20 w40 r20 w60 r20 w40 r20 w20 r20'],
    [
      '5 min warm up, 4 rounds of 40s squats 20s rest 40s burpees 20s rest, 1 min between rounds, 5 min cool down',
      `U300 ${times(4, 'w40 r20 w40 r20', 'r60')} C300`,
    ],
    ['Warm up 5:00\nClimb 4:00\nRest 1:00\nSprint 0:30\nCool down 3:00', 'U300 w240 r60 w30 C180'],
    ['0:00 warm up\n5:00 climb\n9:00 recovery\n10:30 sprint\n11:00 end', 'U300 w240 r90 w30'],
    ['0-5 warm up\n5-15 tempo\n15-20 cool down', 'U300 w600 C300'],
    ['10’ easy, 6×3’ hard / 90” easy, 10’ easy', `U600 ${times(6, 'w180 r90')} C600`],
    ['40/20: squats, lunges, plank x 2 rounds', times(6, 'w40 r20')],
    ['1 min 30 hill, 30 secs recvoery x6, then 2 mintues all out', `${times(6, 'w90 r30')} w120`],
    ['warm up 5, 4 x 45/15 rest 1 min, cool down 5', `U300 ${times(4, 'w45 r15')} r60 C300`],
  ])('reads %j', (text, expected) => {
    expect(short(text)).toBe(expected);
    expect(parsePlan(text)).toMatchObject({ problems: [], confidence: 'sure' });
  });

  it.each([
    [
      'a repeat covers its own block only',
      'Block A\n40s squats\n20s rest\nRepeat 4 times\nBlock B\n30s burpees\n30s rest\nRepeat 5 times',
      `${times(4, 'w40 r20')} ${times(5, 'w30 r30')}`,
    ],
    [
      'heading minutes are a sum',
      'Warm up (1 minute)\nJog - 30 seconds\nJumping jacks - 30 seconds\nIntervals (4 minutes)\nHigh knees - 30 seconds work, 30 seconds rest\nRepeat (4 times total)\nCool down (2 minutes)',
      `U30 U30 ${times(4, 'w30 r30')} C120`,
    ],
    ['a stated total is a sum', '10 min warm up\nAlternate 20 seconds fast with 40 seconds slow for a total of 10 times (10 minutes)\n5 min cool down', `U600 ${times(10, 'w20 r40')} C300`],
    ['minutes of a pair', '12 minutes of 30/30', times(12, 'w30 r30')],
    ['a joined pair repeats whole', '45s squats + 15s rest x 6', times(6, 'w45 r15')],
    ['rounds times exercises', '4 rounds. 6 exercises. 40 seconds on, 20 seconds off. 1 minute rest between rounds.', times(4, times(6, 'w40 r20'), 'r60')],
    ['zones and brackets as recovery', '6 x 3 min @ Z5, 3 min Z1', times(6, 'w180 r180')],
    ['off before the number', '10 x 1 min on, off 30 secs', times(10, 'w60 r30')],
    ['a heading with the time below', 'Warm-up:\n10 minutes easy jog\n\nMain set:\n5 x 1 min hard, 1 min easy\n\nCool-down:\n10 minutes easy jog', `U600 ${times(5, 'w60 r60')} C600`],
    ['a line ending in a colon states a sum', 'Then a continuous effort for 9 minutes:\n5 minutes hard / 1 minute easy\n2 minutes hard / 1 minute easy', 'w300 r60 w120 r60'],
    ['"4 intervals" after repeat means rounds', 'Work hard for 4 minutes\nRecover for 3 minutes\nRepeat the cycle for a total of 4 intervals', times(4, 'w240 r180')],
    ['between can come first', '3 rounds of the following. In between each round, take 2 minutes for recovery.\n1 min squats\n1 min lunges', times(3, 'w60 w60', 'r120')],
    ['an EMOM length in a sentence', 'This EMOM lasts 12 minutes. Do 10 burpees each minute.', times(12, 'w60')],
    ['a table by the minute', 'Minutes | Level | What to do |\n0 to 3 | Level 4 | Easy warm-up. |\n3 to 6 | Level 6 | Pick up the pace. |\n6 to 8 | Level 5 | Active recovery. |', 'U180 w180 r120'],
  ])('knows that %s', (_, text, expected) => {
    expect(short(text)).toBe(expected);
    expect(parsePlan(text).confidence).toBe('sure');
  });

  it.each([
    ['a sum that disagrees', 'Intervals (20 minutes)\n40 seconds work, 20 seconds rest\nRepeat 8 times'],
    ['a count that got lost', '6 x 800m with 90 secs rest, 10 min run'],
    ['a number it did not use', '5 min warm up\n30/30 x 10\nfinish on 37'],
    ['the three-hour cap', '100 x 5 min hard 5 min easy'],
    ['rest without a time', '1 min, 2 min, 3 min hard with equal recovery'],
    ['a list that could end two ways', '30s squats, 30s lunges, 30s plank x 3'],
    ['several workouts at once', 'Beginner: 30 seconds on, 30 seconds off x 8\nAdvanced: 45 seconds on, 15 seconds off x 8'],
    ['a total that looks like an interval', 'A 4 minute workout with 8 rounds of 20 seconds hard and 10 seconds rest'],
    ['nothing to read', 'hello there'],
  ])('asks for a check on %s', (_, text) => {
    const { confidence, problems } = parsePlan(text);
    expect(confidence).toBe('check');
    expect(problems.length).toBeGreaterThan(0);
  });

  it.each([
    ['30/30 x 10, drum and bass', 'dnb'], ['30/30 x 10 d&b', 'dnb'], ['30/30 x 10, UKG', 'garage'],
    ['30/30 x 10, soca', 'soca'], ['30/30 x 10, 140', 'grime'], ['30/30 x 10, tech house', 'house'],
    ['30/30 x 10, hardstlye', 'hardstyle'], ['30/30 x 10 174bpm', 'dnb'], ['30/30 x 10', null],
    ['30/30 x 10 in the garage gym', null], ['30/30 x 10, country', null],
  ])('finds the style in %j', (text, style) => {
    expect(parsePlan(text).style).toBe(style);
  });

  it('fills a class to its stated length and says so', () => {
    const { plan, style, notes } = parsePlan('45 min spin, 8 x 40/20, hill, jungle');
    expect(total('45 min spin, 8 x 40/20, hill, jungle')).toBe(2700);
    expect(style).toBe('jungle');
    expect(plan.segments[0].kind).toBe('warmup');
    expect(plan.segments[plan.segments.length - 1].kind).toBe('cooldown');
    expect(plan.segments.some((s) => s.label === 'Hill')).toBe(true);
    expect(plan.segments.filter((s) => s.seconds === 40)).toHaveLength(8);
    expect(notes.join(' ')).toMatch(/To fill 45 min, added/);
  });

  it.each(['45 min spin', '30 min HIIT', '20 min tabata', '50 min class: 10 min warm up, 6 x 3 min climb'])(
    'makes %j exactly as long as asked', (text) => {
      expect(total(text)).toBe(Number(text.slice(0, 2)) * 60);
    },
  );

  it('says what it could not read instead of guessing', () => {
    expect(parsePlan('8 x 400m with 90 sec rest').problems[0]).toMatch(/distance/);
    expect(parsePlan('8 x 40/20, hill').problems[0]).toMatch(/Hill/);
    expect(parsePlan('').problems).toHaveLength(1);
  });

  it('caps the class at three hours', () => {
    const { problems } = parsePlan('100 x 5 min hard 5 min easy');
    expect(total('100 x 5 min hard 5 min easy')).toBe(MAX_CLASS_SECONDS);
    expect(problems.join(' ')).toMatch(/3 hours/);
  });

  it('survives hostile and random input', () => {
    const bits = ['(', ')', 'x', '8', '40/20', '-', ':', '\n', '\n\n', ' min', 's', 'rounds', 'rest', 'between', 'warm up', '0', '99999999999', '.', ',', '/', 'emom', 'tabata', 'every', '×', '½', '’', '<b>', '\u0000', '😀', '45 min spin', 'repeat', 'then'];
    // A fixed sequence, so a failure can be repeated.
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 1500; i++) {
      const text = Array.from({ length: 1 + random(25) }, () => bits[random(bits.length)]).join(random(2) ? ' ' : '');
      const { plan, problems } = parsePlan(text);
      expect(problems).not.toContain('This plan could not be read.');
      expect(plan.segments.every((s) => s.seconds > 0 && Number.isFinite(s.seconds))).toBe(true);
      expect(plan.segments.reduce((sum, s) => sum + s.seconds, 0)).toBeLessThanOrEqual(MAX_CLASS_SECONDS + 1e-6);
    }
    for (const text of ['('.repeat(9000), '9 x ('.repeat(2000), '1/'.repeat(4000), '1 '.repeat(4000), 'a'.repeat(9000)]) {
      const start = Date.now();
      parsePlan(text);
      expect(Date.now() - start).toBeLessThan(1000);
    }
    expect(() => parsePlan(undefined as unknown as string)).not.toThrow();
  });
});

describe('planFromSequence', () => {
  const sequence = (overrides: Partial<Sequence>): Sequence => ({
    id: 's', name: 'Legs', description: '', repeat_count: 3, rest_between_sets_seconds: 60, auto_advance: true,
    intervals: [
      { id: 'a', name: 'Warm-up', duration_seconds: 60, color: '#F6AE2D', note: '' },
      { id: 'b', name: 'Squats', duration_seconds: 40, color: '#E63946', note: '' },
      { id: 'c', name: 'Interval 3', duration_seconds: 20, color: '#00B4D8', note: '' },
      { id: 'd', name: 'Rest', duration_seconds: 20, color: '#E63946', note: '' },
    ],
    audio_config: { use_voice_countdown: false, use_builtin_beeps: true } as Sequence['audio_config'],
    created_at: '', updated_at: '', last_used_at: null, ...overrides,
  });

  it.each([[1, 60], [3, 60], [3, 0], [99, 10], [0, 30], [0, 0]])(
    'has one segment per timer entry, %i rounds with %i s between', (repeat_count, rest_between_sets_seconds) => {
      const seq = sequence({ repeat_count, rest_between_sets_seconds });
      const entries = flattenSequenceToTimeline(sequenceForMusic(seq));
      const plan = planFromSequence(seq);
      expect(plan.segments.map((s) => s.seconds)).toEqual(entries.map((e) => e.interval.duration_seconds));
      expect(planFromSequence(sequenceForMusic(seq))).toEqual(plan);
      expect(buildGrid(plan, { min: 120, ideal: 126, max: 132 }).sections).toHaveLength(entries.length);
    },
  );

  it('tells work from rest by name, then by colour', () => {
    const { segments, title } = planFromSequence(sequence({ repeat_count: 2 }));
    expect(title).toBe('Legs');
    expect(segments.map((s) => s.kind)).toEqual([
      'warmup', 'work', 'rest', 'rest', 'rest', 'warmup', 'work', 'rest', 'rest',
    ]);
  });
});
