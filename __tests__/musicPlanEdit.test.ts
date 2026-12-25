import {
  addRow,
  changeRow,
  duplicateRow,
  moveRow,
  parseLength,
  playheadShift,
  readRows,
  removeRow,
  repeatRows,
  toRows,
  type PlanRow,
} from '@/lib/music/planEdit';
import type { PlanSegment, SegmentKind } from '@/lib/music/types';

const seg = (kind: SegmentKind, seconds: number, label = ''): PlanSegment => ({
  kind,
  seconds,
  label,
  intensity: 0.5,
});
const short = (rows: PlanSegment[] | null) => rows?.map((r) => `${r.kind[0]}${r.seconds}`).join(' ');

let rows: PlanRow[];
beforeEach(() => {
  rows = toRows([seg('warmup', 60, 'Warm-up'), seg('work', 40, 'Work'), seg('rest', 20, 'Easy')]);
});

describe('changing rows', () => {
  it('adds, removes, duplicates, moves and repeats without touching the original', () => {
    const [a, b, c] = rows.map((row) => row.id);
    expect(short(addRow(rows))).toBe('w60 w40 r20 w40');
    expect(short(removeRow(rows, b))).toBe('w60 r20');
    expect(short(duplicateRow(rows, b))).toBe('w60 w40 w40 r20');
    expect(moveRow(rows, c, -1).map((row) => row.id)).toEqual([a, c, b]);
    expect(moveRow(rows, a, -1)).toBe(rows);
    const repeated = repeatRows(rows, 1, 2, 3);
    expect(short(repeated)).toBe('w60 w40 r20 w40 r20 w40 r20');
    expect(new Set(repeated.map((row) => row.id)).size).toBe(7);
    expect(short(rows)).toBe('w60 w40 r20');
  });

  it('gives a new kind its own energy, and its name if nobody chose one', () => {
    const [, work, easy] = rows;
    const rest = changeRow(rows, work.id, { kind: 'rest' })[1];
    expect(rest.label).toBe('Rest');
    expect(rest.intensity).toBeLessThan(0.5);
    expect(changeRow(rows, easy.id, { kind: 'work' })[2].label).toBe('Easy');
    expect(changeRow(rows, easy.id, { label: '  ' })[2].label).toBe('Rest');
  });

  it.each([
    ['0:40', 40], ['5:00', 300], ['1:05:00', 3900], ['90', 90], ['5', 300], [' 1:30 ', 90],
    ['0', null], ['0:00', null], ['1:75', null], ['2:00:01', null], ['abc', null], ['', null], ['-5', null],
  ])('reads the length %j', (text, seconds) => {
    expect(parseLength(text)).toBe(seconds);
  });
});

describe('playheadShift', () => {
  it('stays in its row when an earlier one gets longer, shorter or moves', () => {
    const [warm, , rest] = rows;
    expect(playheadShift(rows, changeRow(rows, warm.id, { seconds: 90 }), 70)).toBe(30);
    expect(playheadShift(rows, removeRow(rows, warm.id), 70)).toBe(-60);
    expect(playheadShift(rows, changeRow(rows, rest.id, { seconds: 60 }), 70)).toBe(0);
    expect(playheadShift(rows, moveRow(rows, rest.id, -1), 70)).toBe(20);
  });

  it('stays inside the class when its row is gone or shorter', () => {
    const [, work, rest] = rows;
    expect(70 + playheadShift(rows, changeRow(rows, work.id, { seconds: 5 }), 70)).toBe(64);
    expect(110 + playheadShift(rows, removeRow(rows, rest.id), 110)).toBe(99);
  });
});

describe('readRows', () => {
  const work = { kind: 'work', seconds: 40, label: 'Sprint' };
  const rest = { kind: 'rest', seconds: 20 };

  it('writes repeats out, without the rest after the last one if asked', () => {
    expect(short(readRows({ rows: [{ repeat: 3, rows: [work, rest] }] }))).toBe('w40 r20 w40 r20 w40 r20');
    expect(
      short(
        readRows([{ repeat: 2, rows: [{ repeat: 2, skipLastRest: true, rows: [work, rest] }, { kind: 'rest', seconds: 60 }] }]),
      ),
    ).toBe('w40 r20 w40 r60 w40 r20 w40 r60');
  });

  it('names what has no name and cleans the rest', () => {
    const read = readRows([rest, { ...work, label: ' Big\n\u202e climb ' }, { ...work, label: 'x'.repeat(60) }]);
    expect(read?.map((row) => row.label)).toEqual(['Rest', 'Big climb', 'x'.repeat(32)]);
  });

  it.each([
    ['no rows', { rows: [] }],
    ['not a list', 'warm up'],
    ['null', null],
    ['an unknown kind', [{ kind: 'sprint', seconds: 20 }]],
    ['no length', [{ kind: 'work' }]],
    ['a length as text', [{ kind: 'work', seconds: '40' }]],
    ['a length out of range', [{ kind: 'work', seconds: 7201 }]],
    ['half seconds', [{ kind: 'work', seconds: 1.5 }]],
    ['a name that is no text', [{ ...work, label: { a: 1 } }]],
    ['a very long name', [{ ...work, label: 'x'.repeat(81) }]],
    ['more than three hours', [{ kind: 'work', seconds: 7200 }, { kind: 'work', seconds: 7200 }]],
    ['a repeat that explodes', [{ repeat: 100, rows: [{ repeat: 100, rows: [{ kind: 'work', seconds: 1 }] }] }]],
    ['too deep', [{ repeat: 1, rows: [{ repeat: 1, rows: [{ repeat: 1, rows: [{ repeat: 1, rows: [work] }] }] }] }]],
    ['one bad row among good ones', [work, rest, {}]],
  ])('rejects %s', (_, value) => {
    expect(readRows(value)).toBeNull();
  });
});
