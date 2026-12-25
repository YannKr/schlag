/**
 * Free text or a saved Sequence to a ClassPlan.
 *
 * Instructors write plans the way they talk: "5 min warm up, 8 x 40/20, hill,
 * jungle", or they paste a page of headings, lists and advice. The text is
 * cut into lines and blocks first, each line is read on its own, and the
 * lengths the text states ("20 minutes", "for a total of") are kept apart: a
 * stated length checks the reading, it is never an interval by itself.
 *
 * `notes` tell what was assumed. Anything we are not sure about goes into
 * `problems` and makes the confidence 'check'. The text is untrusted: size,
 * nesting and class length are capped, and nothing here throws.
 *
 * planText.ts holds the vocabulary, planTree.ts the repeats.
 */

import type { Sequence } from '../../types/sequence';
import { flattenSequenceToTimeline } from '../timer/timerCalculations';
import {
  CLASS_WORDS, clean, clockSeconds, COOL, dropMeasures, MAX_TEXT, PART_WORD, REST, ROUND_WORD, say, spoken, takeStyle, UNIT, WARM,
} from './planText';
import {
  ASSUMED, buildTree, classify, DEFAULT_LABEL, doubt, flatten, group, intensityOf, isMain, lengthOf, makeSeg, MAX_LABEL, Reader,
  shareTimes, type Clause, type Context, type Heading, type Name, type Node, type Seg,
} from './planTree';
import type { ClassPlan, PlanSegment, StyleId } from './types';

/** Longest class read from text. The rest is cut off, with a problem. */
export const MAX_CLASS_SECONDS = 3 * 3600;

/**
 * A Sequence on infinite repeat is written out as enough rounds to fill this,
 * at least 2 and at most 99. Must match `sequenceForMusic` in lib/audio.
 */
export const INFINITE_REPEAT_SECONDS = 45 * 60;

export interface ParsedPlan {
  plan: ClassPlan;
  style: StyleId | null;
  /** 'check' when the person should look at the result; `problems` says why. */
  confidence: 'sure' | 'check';
  notes: string[];
  problems: string[];
}

// ---------------------------------------------------------------- lines and blocks

const TIME_UNIT = String.raw`(\d+(?:\.\d+)?|\d{1,2}:\d{2}) *-? *(${UNIT})?`;
const HAS_TIME = new RegExp(`(?:^| ):\\d\\d|\\d+ (?:on|off|work|rest)\\b|\\b(?:rest|off) \\d|\\d *-? *${UNIT}\\b|\\d *[/:] *\\d`);
const HAS_COUNT = new RegExp(`\\d+ *(?:x\\b|(?:${ROUND_WORD}|${PART_WORD})\\b)|\\bx *\\d|\\b${ROUND_WORD}: *\\d`);
/** Advice around a plan. Its times are examples, not intervals. */
const ADVICE =
  /\b(?:you can|you may|you should|should|if you|if it|aim|make sure|recommend|take you|takes|taking|will|e\.g|for example|such as|may|might|modify|option|optional|once you|hold|halfway|features?|per week|calories|increase your|for each|for every|depending|no need|instead|build up|designed|ideal|perfect|try to|remember|tip|note|instructions|average|around)\b/;
const SECTION = /\b(?:main|sets?|workout|intervals|interval training|training|circuit|block|part|section|finisher|core|session|routine|drills|hiit)\b/;
/** "20-Minute HIIT Workout" on top of a list: the sum of what follows. */
const TITLE_TOTAL = new RegExp(`(?:^|\\b)${TIME_UNIT}[ -]+(?:[\\w-]+ ){0,6}?(?:workout|routine|session|class|emom)\\b|\\b(?:workout|routine|session|total time|total|duration)\\b *[:-] *${TIME_UNIT}$`);

interface Line {
  text: string;
  /** 1 for a new line, 2 after a blank one. */
  gap: number;
}

function toSeconds(value: string, unit: string | undefined): number {
  if (value.includes(':')) return clockSeconds(value);
  return Number(value) * (unit?.startsWith('h') ? 3600 : unit?.startsWith('s') ? 1 : 60);
}

function splitLines(text: string): Line[] {
  const lines: Line[] = [];
  let gap = 1;
  for (const raw of text.split('\n')) {
    let line = raw.replace(/[ |]+$/, '').replace(/^[ |]+/, '');
    // Table columns without a unit are levels and speeds.
    if (HAS_TIME.test(line)) line = line.replace(/\| *\d[\d. -]*(?=\||$)/g, '').replace(/[ |]+$/, '');
    if (line === '') {
      gap = raw.includes('|') ? gap : 2;
      continue;
    }
    const last = lines[lines.length - 1];
    // A table pasted cell by cell: "30 seconds" and "Jumping rope" below it.
    if (last && new RegExp(`^${TIME_UNIT}$`).test(last.text) && /[a-z]/.test(last.text) && !/\d/.test(line) && line.split(' ').length <= 6) {
      last.text = `${last.text} ${line}`;
    } else {
      lines.push({ text: line, gap });
    }
    gap = 1;
  }
  return lines;
}

/** "Warm-up (5 min)", "Cool down 3:00", "Intervals (20 minutes):". */
function readHeading(line: string): Heading | null {
  const text = line.replace(/[: ]+$/, '').replace(/\b(circuit|block|set|part|section|round|station|workout) \d+\b/, '$1');
  const match =
    new RegExp(`^(?:the )?([^\\d]{2,60}?)[ :(|-]*(?:${TIME_UNIT})?[ )]*$`).exec(text) ??
    new RegExp(`^()${TIME_UNIT} ([a-z -]{4,30})$`).exec(text);
  if (!match) return null;
  // "5 sets" is a count, "warm up 5" can only be minutes.
  const isBare = match[2] !== undefined && !match[3] && !match[2].includes(':');
  if (isBare && !WARM.test(text) && !COOL.test(text)) return null;
  const title = (match[1] || match[4] || '').trim().replace(/[,-]+$/, '');
  const seconds = match[2] ? toSeconds(match[2], match[3]) : null;
  // "Then a continuous run for 20 minutes:" is the sum of the lines under it.
  if (seconds !== null && line.endsWith(':') && !line.includes('(') && !WARM.test(title) && !COOL.test(title) && !REST.test(title)) {
    return { kind: 'main', seconds, title: title.split(' ').slice(-4).join(' ') };
  }
  if (title.split(' ').length > 6 || /[.,;]/.test(title)) return null;
  const ends = WARM.test(title) || COOL.test(title);
  if (ends) return title.split(' ').length <= 3 ? { kind: COOL.test(title) ? 'cooldown' : 'warmup', seconds, title } : null;
  if (!SECTION.test(title) || REST.test(title) || /\b(?:repeat|perform|complete|do)\b/.test(title)) return null;
  if (seconds !== null && !line.includes('(') && !line.endsWith(':')) return null;
  return { kind: 'main', seconds, title };
}

/** "1 minute: walk to recover", "2 minutes -- level 8 in a half squat". */
function readLabelled(line: string): Seg | null {
  const match = new RegExp(`^${TIME_UNIT} *(?::|--?|\\|) *(\\S.*)$`).exec(line);
  if (!match || (!match[2] && !match[1].includes(':'))) return null;
  const seconds = toSeconds(match[1], match[2]);
  const label = match[3];
  const others = [...label.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?) *-? *(${UNIT})\\b`, 'g'))].map((other) => toSeconds(other[1], other[2]));
  if (others.some((other) => other !== seconds) || HAS_COUNT.test(label)) return null;
  // The first sentence is the instruction, the rest talks about it.
  const words = label.split(/[.;!]/)[0].replace(/\([^)]*\)/g, ' ').replace(/[^a-z' /-]/g, ' ');
  return makeSeg(seconds, words.replace(/\s+/g, ' ').trim());
}

/** "Rest for 2 minutes, then repeat (3 times)". */
function readAgain(sentence: string): Clause['again'] | null {
  const match = new RegExp(`^(?:take a )?(?:rest|break|recover)\\b[^\\d]*${TIME_UNIT}\\b.*?\\b(?:then|and|before) repeat(?:ing)?\\b(.*)$`).exec(sentence);
  if (!match) return null;
  const count = new RegExp(`(\\d+)(?:-\\d+)? *(?:x|${ROUND_WORD})`).exec(match[3]);
  return { rest: toSeconds(match[1], match[2]), count: count ? Number(count[1]) : 2 };
}

/** The clauses of the whole text, line by line. */
function readLines(lines: Line[], ctx: Context): Clause[] {
  const clauses: Clause[] = [];
  const isList = lines.length > 2;
  let force = 0;

  const add = (text: string, gap: number): void => {
    clauses.push(...new Reader(text, ctx).clauses(gap));
  };

  for (const [i, line] of lines.entries()) {
    const gap = Math.max(line.gap, force);
    force = 0;
    const title = isList ? TITLE_TOTAL.exec(line.text) : null;
    const isWhole = title !== null && (/-/.test(title[0]) || /\b(?:workout|routine|total|duration|emom)\b/.test(title[0]));
    if (title && isWhole && !line.text.includes('(') && !HAS_COUNT.test(line.text) && !readAgain(line.text)) {
      ctx.stated = toSeconds(title[1] ?? title[3], title[2] ?? title[4]);
      continue;
    }
    const heading = lines.length > 1 ? readHeading(line.text) : null;
    if (heading) {
      clauses.push({ tokens: [], gap, then: false, colon: false, heading });
      continue;
    }
    const cells = new RegExp(`^([^|\\d]+)\\| *${TIME_UNIT} *\\| *${TIME_UNIT}(?: *- *\\d+ *(${UNIT}))?$`).exec(line.text);
    if (cells?.[3] && (cells[5] ?? cells[6])) {
      // A table row with two lengths. The head of the table says which is the rest.
      const isKnown = lines.some(({ text }) => /\b(?:work|on|effort)\b.*\|.*\b(?:rest|off|recovery)\b/.test(text));
      if (!isKnown) doubt(ctx, 'Read the second time in each table row as the rest. Is that right?');
      const pair = [makeSeg(toSeconds(cells[2], cells[3]), cells[1].trim(), 'work'), makeSeg(toSeconds(cells[4], cells[5] ?? cells[6]), 'rest', 'rest')];
      clauses.push({ tokens: [{ t: 'sub', nodes: pair }], gap, then: false, colon: false });
      continue;
    }
    const labelled = readLabelled(line.text);
    if (labelled) {
      clauses.push({ tokens: [{ t: 'sub', nodes: [labelled] }], gap, then: false, colon: false });
      continue;
    }

    let { text } = line;
    // "Warm-up: 2 min easy; 1 min harder" is all warm-up, "Main set: ..." isn't special.
    const named = /^(?:the )?([a-z -]{2,20}?): *(?=\S)/.exec(text);
    if (named && lines.length > 1 && HAS_TIME.test(text)) {
      const isEnd = WARM.test(named[1]) || COOL.test(named[1]);
      if (isEnd && !HAS_COUNT.test(text)) {
        text = text.slice(named[0].length);
        clauses.push({ tokens: [], gap, then: false, colon: false, heading: { kind: COOL.test(named[1]) ? 'cooldown' : 'warmup', seconds: null, title: named[1] } });
        force = 2;
      } else if (/^(?:main(?: set)?|workout|intervals?|set|circuit|block)$/.test(named[1])) {
        text = text.slice(named[0].length);
      }
    }

    let part = gap;
    for (const sentence of text.split(/(?<=[a-z)\d])[.!?] +|[.!?]$/).filter((piece) => piece?.trim())) {
      const again = readAgain(sentence);
      const starts = new RegExp(`^${TIME_UNIT}`).test(sentence);
      if (again) {
        clauses.push({ tokens: [], gap: part, then: false, colon: false, again });
      } else if (isList && !HAS_TIME.test(sentence) && !HAS_COUNT.test(sentence) && !/\brepeat\b/.test(sentence)) {
        // No time and no count: worth keeping only when it could be a name.
        if (/\d/.test(sentence) && !ctx.byReps) doubt(ctx, `Not sure about the number in "${sentence.trim().slice(0, 40)}".`);
        if (i > 0 && sentence.split(' ').length <= 4) add(sentence, part);
        else continue;
      } else if (ADVICE.test(sentence) && !HAS_COUNT.test(sentence) && !starts && sentence.split(' ').length > 7) {
        for (const time of sentence.matchAll(new RegExp(`(\\d+(?:\\.\\d+)?) *-? *(${UNIT})\\b`, 'g'))) ctx.claims.add(toSeconds(time[1], time[2]));
      } else {
        const known = clauses.length;
        add(sentence, part);
        if (sentence.split(' ').length > 16 && /\b(?:a|an|the|you|your|is|are|this|that|which|it)\b/.test(sentence) && clauses.slice(known).some(({ tokens }) => tokens.some(({ t }) => t === 'dur' || t === 'pair'))) {
          doubt(ctx, `Read the times out of a long sentence: "${sentence.trim().slice(0, 40)}..."`);
        }
      }
      part = 0;
    }
  }
  return clauses;
}

// ---------------------------------------------------------------- lists by the clock

const CLOCK = String.raw`(\d{1,3}(?::\d{2}){0,2})`;
const CLOCK_RANGE = new RegExp(`^([^\\d]{0,24}?)${CLOCK} *(?:min(?:ute)?s?|m)? *- *${CLOCK} *(?:(?:min(?:ute)?s?|m)\\b)? *[:.|)]? *(.*)$`);
const CLOCK_START = /^(\d{1,3}(?::\d{2}){1,2}) *[:.|)-]? *(.*)$/;

interface Row {
  from: number;
  to: number | null;
  words: string;
  /** Says that the rows above repeat up to the next row. */
  again: boolean;
}

/** The words of a table row, without the columns that hold only numbers. */
function rowWords(cells: string): string {
  // Only the first sentence of a cell: "Active recovery. Push your heels down."
  return cells.split('|').map((cell) => cell.split(/[.!] /)[0]).filter((cell) => /[a-z]{2}/.test(cell)).join(' ').trim();
}

/**
 * "0:00-5:00 warm up", "0:00 warm up / 5:00 sprint" or a table by the minute:
 * each row says when it starts, not how long it is. Recognised by starting at
 * zero and joining up.
 */
function readClock(lines: Line[], ctx: Context): Node[] | null {
  const left: string[] = [];
  const rows: Row[] = [];
  const pieces = lines.length > 1 ? lines.map((line) => line.text) : (lines[0]?.text ?? '').split(/;|,(?= *\d)/).map((piece) => piece.trim());
  for (const piece of pieces) {
    const range = CLOCK_RANGE.exec(piece);
    const start = range ? null : CLOCK_START.exec(piece);
    const last = rows[rows.length - 1];
    if (range) {
      const seconds = (value: string): number => clockSeconds(value) * (value.includes(':') ? 1 : 60);
      rows.push({ from: seconds(range[2]), to: seconds(range[3]), words: `${range[1]} ${rowWords(range[4])}`, again: false });
    } else if (start) {
      const length = new RegExp(`^${TIME_UNIT} *\\|`).exec(start[2]);
      const from = clockSeconds(start[1]);
      rows.push({ from, to: length?.[2] ? from + toSeconds(length[1], length[2]) : null, words: rowWords(length ? start[2].slice(length[0].length) : start[2]), again: false });
    } else if (last && /\brepeat\b/.test(piece)) {
      last.again = true;
    } else if (HAS_TIME.test(piece) && rows.length > 0) {
      left.push(piece);
    }
  }
  if (rows.length < 2 || rows[0].from !== 0) return null;

  const nodes: Node[] = [];
  let fresh = 0;
  for (const [i, row] of rows.entries()) {
    const next = rows[i + 1];
    if (next && next.from <= row.from) return null;
    // A last start time with no end is the finish line: "30:00 done".
    const to = row.to ?? next?.from ?? null;
    if (to === null) break;
    if (to <= row.from || (next && to > next.from) || (next && to < next.from && !row.again)) return null;
    nodes.push(readRow(row.words, to - row.from, ctx));
    if (!row.again) continue;
    // "Repeat the above until 15:00": the last work and rest fill the gap.
    const body = nodes.splice(Math.max(fresh, nodes.length - 2));
    const length = lengthOf(body);
    const span = next ? next.from - to + length : 0;
    const said = pieces.map((piece) => (/\brepeat\b/.test(piece) ? new RegExp(`(\\d+) *(?:x|${ROUND_WORD})`).exec(piece) : null)).filter(Boolean)[rows.slice(0, i).filter((other) => other.again).length];
    const count = next ? span / length : Number(said?.[1] ?? 2);
    if (!Number.isInteger(count)) doubt(ctx, 'The repeats in the clock list don\'t fill the time to the next row.');
    nodes.push(group(Math.max(1, Math.round(count)), body));
    fresh = nodes.length;
  }
  for (const piece of left.slice(0, 3)) doubt(ctx, `"${piece.slice(0, 40)}" is not part of the clock list, so it was left out.`);
  return nodes.length > 0 ? nodes : null;
}

/** A row can hold a list of its own: "alternate 1 min hard, 1 min easy". */
function readRow(words: string, seconds: number, ctx: Context): Node {
  if (HAS_TIME.test(words)) {
    const quiet: Context = { ...ctx, notes: new Set(), problems: new Set(), claims: new Set(), counts: new Set() };
    const inner = buildTree(new Reader(words, quiet).clauses(), quiet);
    const times = seconds / Math.max(1, lengthOf(inner));
    const [only] = inner;
    if (inner.length === 1 && only.t === 'seg' && times === 1) return only;
    if (Number.isInteger(times) && (times === 1 || inner.length > 1 || only.t === 'group')) return group(times, inner);
    doubt(ctx, `The list inside "${words.slice(0, 40)}" doesn't add up to ${spoken(seconds)}.`);
  }
  return makeSeg(seconds, words.replace(/[^a-z' -]/g, ' ').replace(/\s+/g, ' ').trim());
}

// ---------------------------------------------------------------- minute lists

/** "Minute 1: 10 push ups, minute 2: ..." with the length said elsewhere. */
function readMinutes(lines: Line[], ctx: Context): Node[] | null {
  const names: string[] = [];
  let last = 0;
  let rounds = 0;
  let length = 0;
  let every = 0;
  for (const { text } of lines) {
    const row = /^min(?:ute)?s? (\d+)(?: *- *(\d+))? *[:-] *(.*)$/.exec(text);
    if (row) {
      const from = Number(row[1]);
      if (from > 240) return null;
      last = Math.max(last, Math.min(240, Number(row[2] ?? from)));
      if (!/\brepeat\b/.test(row[3])) names[from - 1] = row[3].replace(/\([^)]*\)/g, ' ').replace(/^[\d -]+/, '');
      continue;
    }
    const isEmom = /\be\d*mom\b|\beach minute\b|\bevery minute\b/.test(text);
    if (isEmom) every++;
    for (const time of text.matchAll(/(\d+)[ -]*min(?:ute)?s?\b/g)) if (Number(time[1]) > 1) length = Math.max(length, Number(time[1]));
    const count = new RegExp(`(\\d+) *${ROUND_WORD}`).exec(text);
    if (count) rounds = Math.max(rounds, Number(count[1]));
  }
  if (names.filter(Boolean).length < 2 || (every === 0 && length === 0 && rounds === 0)) return null;
  const listed = names.length;
  const total = Math.min(240, length > 0 ? length : Math.max(last, rounds * listed));
  if (length > 0 && rounds > 0 && rounds * listed !== length) {
    doubt(ctx, `${rounds} rounds of ${listed} min isn't ${length} min. Used ${length} min.`);
  }
  if (total % listed !== 0) doubt(ctx, `${total} min is not a whole number of rounds of ${listed} min.`);
  return Array.from({ length: total }, (_, i) => makeSeg(60, (names[i % listed] ?? '').trim(), 'work'));
}

// ---------------------------------------------------------------- filling a class

function roundTo(seconds: number, step: number): number {
  return Math.max(step, Math.round(seconds / step) * step);
}

function sumOf(segments: Seg[]): number {
  return segments.reduce((sum, seg) => sum + seg.seconds, 0);
}

/** Interval blocks for a class that only has a type and a length. */
const FILLERS: Record<string, { work: number; rest: number; rounds: number; gap: number }> = {
  Tabata: { work: 20, rest: 10, rounds: 8, gap: 60 },
  HIIT: { work: 40, rest: 20, rounds: 6, gap: 60 },
  Bootcamp: { work: 40, rest: 20, rounds: 6, gap: 60 },
  Circuit: { work: 40, rest: 20, rounds: 6, gap: 60 },
  Boxing: { work: 180, rest: 60, rounds: 1, gap: 0 },
};

/** What to put into `space` seconds of a class that has nothing planned there. */
function fillBlocks(space: number, names: string[], hasMain: boolean, blocksFirst: boolean, ctx: Context): Seg[] {
  const blocks: Seg[] = [];
  const filler = !hasMain && names.length === 0 ? FILLERS[ctx.classType] : undefined;
  if (filler) {
    const one = (filler.work + filler.rest) * filler.rounds + filler.gap;
    const count = Math.floor((space + filler.gap) / one);
    for (let block = 0; block < count; block++) {
      if (block > 0 && filler.gap > 0) blocks.push(makeSeg(filler.gap, 'rest', 'rest'));
      for (let round = 0; round < filler.rounds; round++) {
        blocks.push(makeSeg(filler.work, '', 'work'), makeSeg(filler.rest, 'rest', 'rest'));
      }
    }
    if (count > 0) return blocks;
  }

  const labels = names.length > 0 ? names : ctx.classType === 'Spin' ? ['Climb', 'Flat road'] : ['Steady block'];
  const recovery = space < 300 ? 0 : ctx.total >= 1800 ? 90 : 60;
  const count = Math.max(1, names.length, Math.round(space / (300 + recovery)));
  const gaps = hasMain ? count : count - 1;
  const fair = (space - gaps * recovery) / count;
  const pause = fair >= 45 ? recovery : 0;
  const step = fair >= 120 ? 30 : 15;
  const each = fair >= 45 ? Math.floor(fair / step) * step : Math.max(1, Math.floor(space / count));
  for (let block = 0; block < count; block++) {
    const work = makeSeg(each, labels[block % labels.length].toLowerCase(), 'work');
    const before = pause > 0 && !blocksFirst && (block > 0 || hasMain);
    const after = pause > 0 && blocksFirst && (block < count - 1 || hasMain);
    if (before) blocks.push(makeSeg(pause, 'recovery', 'rest'));
    blocks.push(work);
    if (after) blocks.push(makeSeg(pause, 'recovery', 'rest'));
  }
  return blocks;
}

/** Stretch the listed parts to the length the instructor asked for. */
function fillClass(listed: Seg[], names: string[], namesFirst: boolean, ctx: Context): Seg[] {
  const total = Math.min(ctx.total, MAX_CLASS_SECONDS);
  let warmEnd = 0;
  while (warmEnd < listed.length && listed[warmEnd].kind === 'warmup') warmEnd++;
  let coolStart = listed.length;
  while (coolStart > warmEnd && listed[coolStart - 1].kind === 'cooldown') coolStart--;
  // An untimed "warm up" gets whatever length suits this class.
  const warm = listed.slice(0, warmEnd).filter((seg) => seg.words !== ASSUMED);
  const cool = listed.slice(coolStart).filter((seg) => seg.words !== ASSUMED);
  const main = listed.slice(warmEnd, coolStart);

  const gap = total - sumOf(warm) - sumOf(main) - sumOf(cool);
  if (gap < 1) {
    if (gap < 0) doubt(ctx, `The listed parts come to ${spoken(total - gap)}, more than the ${spoken(total)} you gave. Kept the parts.`);
    return [...warm, ...main, ...cool];
  }

  let warmUp = warm.length > 0 ? 0 : Math.min(600, roundTo(total * 0.12, total >= 1200 ? 60 : 30));
  let coolDown = cool.length > 0 ? 0 : Math.min(480, roundTo(total * 0.1, total >= 1200 ? 60 : 30));
  const needed = 60 * Math.max(1, names.length);
  let blocks: Seg[] = [];
  if (names.length === 0 && main.length > 0 && gap - warmUp - coolDown < 180 && warmUp + coolDown > 0) {
    // Only the ends are missing.
    const share = warmUp / (warmUp + coolDown);
    warmUp = coolDown === 0 ? gap : Math.min(gap, gap >= 120 && share > 0 ? roundTo(gap * share, 30) : Math.round(gap * share));
    coolDown = gap - warmUp;
  } else {
    if (gap - warmUp - coolDown < needed && warmUp + coolDown > 0) {
      const scale = Math.max(0, gap - needed) / (warmUp + coolDown);
      warmUp = Math.floor(warmUp * Math.min(1, scale));
      coolDown = Math.floor(coolDown * Math.min(1, scale));
    }
    blocks = fillBlocks(gap - warmUp - coolDown, names, main.length > 0, namesFirst, ctx);
    // Rounding leaves a little over; the ends take it so the total is exact.
    const over = gap - warmUp - coolDown - sumOf(blocks);
    if (coolDown > 0) coolDown += over;
    else if (warmUp > 0) warmUp += over;
    else blocks[blocks.length - 1].seconds += over;
  }

  const added: string[] = [];
  const works = blocks.filter((seg) => seg.kind === 'work');
  if (warmUp > 0) added.push(`a ${spoken(warmUp)} warm-up`);
  if (works.length > 0) {
    const labels = [...new Set(works.map((seg) => (seg.label === DEFAULT_LABEL.work ? 'intervals' : seg.label.toLowerCase())))];
    added.push(`${works.length} x ${spoken(works[0].seconds)} ${labels.join(' and ')}${blocks.length > works.length ? ' with recoveries' : ''}`);
  }
  if (coolDown > 0) added.push(`a ${spoken(coolDown)} cool-down`);
  say(ctx.notes, `To fill ${spoken(total)}, added ${added.join(', ')}.`);

  return [
    ...(warmUp > 0 ? [makeSeg(warmUp, DEFAULT_LABEL.warmup, 'warmup')] : warm),
    ...(namesFirst ? [...blocks, ...main] : [...main, ...blocks]),
    ...(coolDown > 0 ? [makeSeg(coolDown, DEFAULT_LABEL.cooldown, 'cooldown')] : cool),
  ].filter((seg) => seg.seconds > 0);
}

// ---------------------------------------------------------------- entry points

function titleOf(raw: string, classType: string): string {
  const lines = raw.slice(0, MAX_TEXT).split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length > 1 && !/\d/.test(lines[0]) && lines[0].length <= 60 && !WARM.test(lines[0].toLowerCase())) {
    const title = lines[0].replace(/[^\p{L}\p{N}\s'&,.!-]/gu, '').replace(/\s+/g, ' ').trim();
    if (title) return title;
  }
  return classType || 'Class';
}

function toPlanSegment(seg: Seg): PlanSegment {
  return { kind: seg.kind, seconds: Math.round(seg.seconds * 1000) / 1000, label: seg.label, intensity: seg.intensity };
}

/** "10 min easy" at either end of a session is the warm-up or cool-down. */
function markEnds(nodes: Node[], ctx: Context): void {
  const timed = nodes.filter((node) => node.t !== 'name');
  if (timed.length < 3) return;
  for (const kind of ['warmup', 'cooldown'] as const) {
    const node = kind === 'warmup' ? timed[0] : timed[timed.length - 1];
    if (node.t !== 'seg' || !isMain(node) || node.seconds < 120) continue;
    if (!/\b(?:easy|jog|jogging|stretch|stretching|stretches|gentle|mobility|walk)\b/.test(node.words)) continue;
    if (/\b(?:recovery|rest)\b/.test(node.words)) continue;
    node.kind = kind;
    node.intensity = intensityOf(kind, '');
    say(ctx.notes, `Took "${node.label}" (${spoken(node.seconds)}) as the ${DEFAULT_LABEL[kind].toLowerCase()}.`);
  }
}

/** All lengths that something in the tree has: parts, rounds, repeats. */
function lengthsOf(nodes: Node[], out: Set<number>): Set<number> {
  for (const node of nodes) {
    out.add(lengthOf([node]));
    if (node.t !== 'group') continue;
    out.add(lengthOf(node.items));
    if (node.between) out.add(node.between.seconds);
    lengthsOf(node.items, out);
  }
  return out;
}

/** All numbers of repeats, and of exercises in a round. */
function countsOf(nodes: Node[], out: Set<number>): Set<number> {
  out.add(nodes.filter((node) => node.t !== 'seg' || node.kind === 'work').length);
  for (const node of nodes) {
    if (node.t !== 'group') continue;
    out.add(node.count);
    countsOf(node.items, out);
  }
  return out;
}

/** Compare every length the text states with what was built. */
function checkClaims(nodes: Node[], segments: Seg[], ctx: Context): void {
  const known = lengthsOf(nodes, new Set());
  const whole = sumOf(segments);
  const inner = sumOf(segments.filter((seg) => isMain(seg)));
  known.add(whole).add(inner);
  for (const claim of ctx.claims) {
    if (claim > 0 && ![...known].some((length) => Math.abs(length - claim) <= (claim >= 300 ? claim * 0.05 : 1))) {
      doubt(ctx, `The text mentions ${spoken(claim)}, which doesn't match anything in this plan.`);
      break;
    }
  }
  if (ctx.isEqual) doubt(ctx, 'It asks for a rest as long as the work. Write those rests as times.');
  const parts = countsOf(nodes, new Set([segments.filter((seg) => seg.kind === 'work').length]));
  const lost = [...ctx.counts].find((count) => !parts.has(count));
  if (lost !== undefined) doubt(ctx, `The text says ${lost} times, rounds or parts, but nothing here repeats ${lost} times.`);
  if (ctx.stated > 0 && ![whole, inner].some((length) => Math.abs(length - ctx.stated) <= ctx.stated * 0.05)) {
    doubt(ctx, `The text says ${spoken(ctx.stated)}, but this plan is ${spoken(whole)}.`);
  }
}

/** Signs of more than one workout: two of the same family. */
const LEVELS = [/\b(?:beginners?|intermediate|advanced)\b/g, /\bweek \d+/g, /\bday \d+/g, /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/g, /\boption (?:\d|[a-c]\b)/g];

/** What makes a plan look wrong whatever the text said. */
function checkShape(segments: Seg[], text: string, ctx: Context): void {
  if (LEVELS.some((family) => new Set(text.match(family)).size > 1)) doubt(ctx, 'This looks like several versions of a workout. Paste just one.');
  if (segments.length === 0) {
    doubt(ctx, 'No times found. Try something like "5 min warm up, 8 x 40/20, 5 min cool down".');
  } else if (!segments.some((seg) => seg.kind === 'work')) {
    doubt(ctx, 'Found no work intervals, only easy parts.');
  }
  if (sumOf(segments) > 2 * 3600) doubt(ctx, `This comes to ${spoken(sumOf(segments))}. Is that right?`);
  const ends = segments.findIndex((seg) => seg.kind === 'cooldown');
  if (ends !== -1 && segments.slice(ends).some((seg) => seg.kind === 'work' || seg.kind === 'warmup')) {
    doubt(ctx, 'There is work after the cool-down. Is this more than one workout?');
  }
}

/** Small repairs that need the whole tree. */
function tidy(nodes: Node[], ctx: Context): Node[] {
  for (const node of nodes) {
    if (node.t === 'group' && node.count === 1 && node.pair && node.items.length === 1 && node.items[0].t === 'seg' && node.items[0].label === 'Every round') {
      node.count = 10;
      doubt(ctx, 'No length given for the EMOM, so it runs 10 rounds.');
    }
  }
  // "A 4 minute workout of 8 rounds of 20/10": a sum that slipped through.
  for (const [i, node] of nodes.entries()) {
    if (node.t === 'name' || !isMain(node)) continue;
    if (node.t !== 'seg' || node.kind !== 'work' || node.seconds < 120) break;
    const after = nodes.slice(i + 1).filter((other) => other.t !== 'name' && isMain(other));
    const times = lengthOf(after) / node.seconds;
    if (Math.abs(times - 1) > 0.02 || (after.length < 2 && after[0]?.t !== 'group')) break;
    doubt(ctx, `Took the ${spoken(node.seconds)} as the length of what follows, not as an interval of its own.`);
    return tidy(nodes.filter((other) => other !== node), ctx);
  }
  // A title such as "Workout two: 20/40s" above the 20/40s themselves.
  const [title] = nodes;
  const same = (node: Node): boolean => node.t === 'group' && node.count > 1 && lengthOf(node.items) === lengthOf([title]);
  if (title?.t === 'group' && title.pair && title.count === 1 && nodes.slice(1).some(same)) return nodes.slice(1);
  return nodes;
}

function readText(raw: string, ctx: Context): { segments: Seg[]; style: StyleId | null } {
  if (raw.length > MAX_TEXT) doubt(ctx, `Only the first ${MAX_TEXT} characters were read.`);
  const remarks = { notes: ctx.notes, problems: ctx.styleProblems };
  const taken = takeStyle(clean(raw), remarks);
  const lines = splitLines(dropMeasures(taken.text));
  const joined = lines.map((line) => line.text).join('\n');
  ctx.classType = CLASS_WORDS.find(([pattern]) => pattern.test(joined))?.[1] ?? '';

  ctx.byReps = /\bamrap\b|\be\d*mom\b|\b(?:each|every) minute\b/.test(joined);

  ctx.isEqual = /\b(?:equal|same|matching) (?:amounts? of )?(?:\w+ )?(?:rest|recovery|time)\b|\bhalf (?:the|that) (?:time|work)\b|\brest as needed\b/.test(joined);

  const tree = readClock(lines, ctx) ?? readMinutes(lines, ctx) ?? buildTree(readLines(lines, ctx), ctx);
  const nodes = tidy(shareTimes(tree, ctx), ctx);
  markEnds(nodes, ctx);

  const names = nodes.filter((node): node is Name => node.t === 'name');
  const firstMain = nodes.findIndex((node) => node.t !== 'name' && isMain(node));
  const namesFirst = names.length > 0 && firstMain > nodes.indexOf(names[0]);
  const budget = { left: MAX_CLASS_SECONDS, cut: false };
  let segments: Seg[] = [];
  flatten(nodes, segments, budget);

  if (segments.length > 0 && !segments.some((seg) => seg.kind === 'work')) {
    // "Walk for 30 minutes" between warm-up and cool-down is the workout.
    const longest = segments.reduce((best, seg) => (seg.kind === 'rest' && seg.seconds > best.seconds ? seg : best), { ...segments[0], seconds: 0 });
    if (longest.seconds >= 480) {
      longest.kind = 'work';
      longest.intensity = 0.6;
    }
  }

  if (ctx.total > 0) {
    const before = sumOf(segments);
    segments = fillClass(segments, names.slice(0, 12).map((name) => name.label), namesFirst, ctx);
    // On a pasted list a big gap more likely means we missed something.
    if (lines.length > 2 && sumOf(segments) - before > ctx.total * 0.25) {
      doubt(ctx, `Only ${spoken(before)} of the ${spoken(ctx.total)} is in the list; the rest was filled in.`);
    }
  } else {
    for (const seg of segments) {
      if (seg.words === ASSUMED) doubt(ctx, `No time given for the ${seg.label.toLowerCase()}, so it is ${spoken(seg.seconds)}.`);
    }
    // In a long list these are titles; in a short one they are parts.
    if (lines.length <= 2 && !ctx.byReps) {
      for (const name of names.slice(0, 3)) doubt(ctx, `No time given for "${name.label}", so it was left out.`);
    }
  }
  if (budget.cut || ctx.total > MAX_CLASS_SECONDS) doubt(ctx, 'A class can be at most 3 hours; the rest was cut off.');
  checkClaims(nodes, segments, ctx);
  checkShape(segments, clean(raw), ctx);
  return { segments, style: taken.style };
}

/** Read a class plan written in plain words. Never throws. */
export function parsePlan(text: string): ParsedPlan {
  const ctx: Context = {
    notes: new Set(), problems: new Set(), styleProblems: new Set(), total: 0, stated: 0, classType: '', byReps: false, isEqual: false, claims: new Set(), counts: new Set(),
  };
  const raw = typeof text === 'string' ? text : '';
  let segments: Seg[] = [];
  let style: StyleId | null = null;
  try {
    ({ segments, style } = readText(raw, ctx));
  } catch {
    // Untrusted text must never take the app down, whatever we missed.
    ctx.problems.add('This plan could not be read.');
  }
  return {
    plan: { title: titleOf(raw, ctx.classType), segments: segments.map(toPlanSegment) },
    style,
    confidence: ctx.problems.size > 0 ? 'check' : 'sure',
    notes: [...ctx.notes],
    problems: [...ctx.problems, ...ctx.styleProblems],
  };
}

/** Palette colours the builder and templates use for resting. */
const REST_COLORS = new Set(['#00B4D8', '#475569', '#71717A', '#E2E8F0']);
const PLAIN_NAME = /^(?:(?:new )?interval(?: \d+)?|untitled|\d+)?$/;

/**
 * A saved Sequence as the timer plays it: one segment per timeline entry, in
 * the same order, nothing merged or dropped, because the player follows the
 * timer by that index. Not capped in length for the same reason. Infinite
 * repeat is written out first, see INFINITE_REPEAT_SECONDS.
 */
export function planFromSequence(sequence: Sequence): ClassPlan {
  let finite = sequence;
  if (sequence.repeat_count === 0) {
    const once = sequence.intervals.reduce((sum, interval) => sum + interval.duration_seconds, 0) + sequence.rest_between_sets_seconds;
    const rounds = Math.ceil(INFINITE_REPEAT_SECONDS / Math.max(1, once));
    finite = { ...sequence, repeat_count: Math.min(99, Math.max(2, rounds)) };
  }
  const segments = flattenSequenceToTimeline(finite).map(({ interval, indexInRound, isRestBetweenSets }): PlanSegment => {
    const name = interval.name.trim();
    const words = name.toLowerCase();
    const previous = indexInRound > 0 ? sequence.intervals[indexInRound - 1] : undefined;
    let kind = isRestBetweenSets ? 'rest' : classify(words);
    // Without a telling name, a quiet colour after another colour means rest.
    if (PLAIN_NAME.test(words) && previous && previous.color !== interval.color && REST_COLORS.has(interval.color.toUpperCase())) {
      kind = 'rest';
    }
    return {
      kind,
      seconds: interval.duration_seconds,
      label: name.slice(0, MAX_LABEL) || DEFAULT_LABEL[kind],
      intensity: intensityOf(kind, words),
    };
  });
  return { title: sequence.name, segments };
}
