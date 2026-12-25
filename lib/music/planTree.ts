/**
 * The structure side of reading a class plan: tokens, clauses and a small
 * tree of segments and repeats. Knows nothing about totals of the class or
 * about filling it up; that is in plan.ts.
 */

import type { SegmentKind } from './types';
import {
  clockSeconds, COOL, HARD, NOISE, PART_WORD, REST, ROUND_WORD, SOFT, TOTAL_STRONG, TOTAL_WEAK, UNIT, WARM, say, spoken, type Remarks,
} from './planText';

const MAX_DEPTH = 6;
export const MAX_LABEL = 32;

export interface Seg {
  t: 'seg';
  kind: SegmentKind;
  seconds: number;
  label: string;
  intensity: number;
  words: string;
}

export interface Group {
  t: 'group';
  count: number;
  items: Node[];
  between: Seg | null;
  /** Goes between the exercises inside, once they are all known. */
  inner: Seg | null;
  /** Written as work and rest in one go: "40/20". */
  pair: boolean;
  /** "6 exercises": only a count when the exercises aren't listed. */
  weak: boolean;
  /** Repeated by "8 rounds", not by "x 8": more exercises go inside. */
  byRounds: boolean;
}

/** Something named without a time: "hill". */
export interface Name {
  t: 'name';
  label: string;
}

export type Node = Seg | Group | Name;

export interface Count {
  n: number;
  weak: boolean;
  /** "4 rounds" rather than "x 4". */
  round?: boolean;
}

export type Token =
  | { t: 'dur'; seconds: number }
  | { t: 'num'; n: number }
  | { t: 'pair'; work: number; rest: number }
  | { t: 'ladder'; steps: number[] }
  | { t: 'every'; every: number }
  | { t: 'x' }
  | { t: 'round'; weak: boolean }
  | { t: 'word'; text: string }
  /** A distance or a rep count: real, but without a length in time. */
  | { t: 'untimed'; text: string }
  | { t: 'sub'; nodes: Node[] }
  /** "for 20 minutes", "4 min of 20/10": repeat until this is full. */
  | { t: 'fill'; seconds: number }
  /** "(10 minutes)" after "10 times": a sum to check, never an interval. */
  | { t: 'total'; seconds: number };

export interface Clause {
  tokens: Token[];
  /** What stood before it: 0 comma, 1 new line, 2 blank line. */
  gap: number;
  then: boolean;
  colon: boolean;
  /** Starts a part of the class: "Warm-up", "Intervals (20 minutes)". */
  heading?: Heading;
  /** "Rest 2 min, then repeat": how often in all, and the rest between. */
  again?: { rest: number; count: number };
}

export interface Heading {
  kind: 'warmup' | 'cooldown' | 'main';
  /** The length it gives. The parts below add up to it, or it is the part. */
  seconds: number | null;
  title: string;
}

export interface Context extends Remarks {
  /** Class length to fill, in seconds, 0 if none was given. */
  total: number;
  classType: string;
  /** An EMOM or AMRAP: "10 burpees" needs no time of its own. */
  byReps: boolean;
  /** "With equal recovery": a rest without a number. */
  isEqual: boolean;
  /** Length of the whole thing according to a title: checked, never filled. */
  stated: number;
  /** Remarks about the music, which say nothing about the intervals. */
  styleProblems: Set<string>;
  /** Sums the text states. Each must match something we built. */
  claims: Set<number>;
  /** Every count read. Each must show up as a repeat or as a number of parts. */
  counts: Set<number>;
}

/** Something we are not sure about: the result needs a look. */
export function doubt(ctx: Remarks, message: string): void {
  say(ctx.problems, message);
}

export function group(count: number, items: Node[], extra: Partial<Group> = {}): Group {
  return { t: 'group', count, items, between: null, inner: null, pair: false, weak: false, byRounds: false, ...extra };
}

const FILLER_WORDS = new Set('of with w and then for at the a an to by as x - in each between per'.split(' '));

function cleanLabel(words: string, fallback: string): string {
  const parts = words
    .replace(/\brpe\d+\b/g, ' ')
    .replace(/[^\p{L}\p{N}\s'&-]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  while (parts.length > 0 && FILLER_WORDS.has(parts[0])) parts.shift();
  while (parts.length > 0 && FILLER_WORDS.has(parts[parts.length - 1])) parts.pop();
  const text = parts.join(' ');
  if (!/\p{L}/u.test(text)) return fallback;
  if (/^(?:amrap|emom)$/.test(text)) return text.toUpperCase();
  const short = text.length > MAX_LABEL ? text.slice(0, MAX_LABEL).replace(/\s+\S*$/, '') : text;
  return short.charAt(0).toUpperCase() + short.slice(1);
}

export function intensityOf(kind: SegmentKind, words: string): number {
  if (kind === 'warmup') return 0.4;
  if (kind === 'cooldown') return 0.2;
  if (kind === 'rest') return /\b(?:active|jog|jogging|easy|spin)\b/.test(words) ? 0.3 : 0.2;
  const rated = /\brpe(\d+)\b/.exec(words);
  if (rated) return Math.min(1, Math.max(0.3, Number(rated[1]) / 10));
  if (/\b(?:sprints?|sprinting|all[\s-]out|max|maximum|burpees?|tabata|flat out)\b/.test(words)) return 1;
  if (/\b(?:hard|fast|power|jumps?|attack|surge)\b/.test(words)) return 0.9;
  if (/\b(?:hills?|climbs?|climbing)\b/.test(words)) return 0.85;
  if (/\b(?:moderate|steady|jog|jogging|flat|endurance|stretch|core|plank)\b/.test(words)) return 0.6;
  return 0.8;
}

export function classify(words: string): SegmentKind {
  if (COOL.test(words)) return 'cooldown';
  if (WARM.test(words)) return 'warmup';
  const plain = words.replace(/\b(?:moderate|hard)(?: to |[\s/-]+)easy\b/g, 'moderate');
  return REST.test(plain) && !/\b(?:hard|sprints?|max)\b/.test(plain) ? 'rest' : 'work';
}

export const DEFAULT_LABEL: Record<SegmentKind, string> = {
  warmup: 'Warm-up',
  work: 'Work',
  rest: 'Rest',
  cooldown: 'Cool-down',
};

export function makeSeg(seconds: number, words: string, kind = classify(words)): Seg {
  const bare = words.split(/\s+/).every((word) => word === '' || FILLER_WORDS.has(word) || /^(?:rounds?|on|off|work|sets?|intervals?|reps?)$/.test(word));
  return {
    t: 'seg',
    kind,
    seconds,
    words,
    label: bare ? DEFAULT_LABEL[kind] : cleanLabel(words, DEFAULT_LABEL[kind]),
    intensity: intensityOf(kind, words),
  };
}

// ---------------------------------------------------------------- tokens

function unitSeconds(unit: string): number {
  if (unit.startsWith('h')) return 3600;
  return unit.startsWith('m') ? 60 : 1;
}

/** Bare numbers: "3/1" is boxing minutes, "40/20" is seconds. */
function bareSeconds(values: number[]): number[] {
  const inMinutes = Math.max(...values) <= 5 || Math.min(...values) <= 3;
  return values.map((value) => value * (inMinutes ? 60 : 1));
}

const TIME = String.raw`(?:\d{1,2}(?::\d{2}){1,2}|:\d{2}|\d+(?:\.\d+)?|\.\d+)`;
// Only spaces inside these, never \s: a time must not run on into the next line.
const RE_LADDER = new RegExp(`^${TIME} *(?:${UNIT}\\b)? *([-/,]) *${TIME} *(?:${UNIT}\\b)?(?: *\\1 *${TIME} *(?:${UNIT}\\b)?){1,30}(?![\\d:])`);
const RE_PAIR = new RegExp(`^(${TIME}) *(${UNIT}\\b)? *([/-]) *(${TIME}) *(${UNIT}\\b)?`);
const RE_TIME = new RegExp(`^(${TIME}) *-? *(${UNIT}(?![a-z]))?`);
const RE_COUNT_WORD = new RegExp(`^(?:(${ROUND_WORD})|(${PART_WORD}))(?![a-z])`);
const RE_EVERY = new RegExp(
  `^(?:(emom|every (?:minute|min)\\b)|e(\\d)mom|e(\\d{2,3})s?(?:om)?\\b|every (${TIME}) *(${UNIT}\\b)?)`,
);
const RE_DISTANCE = /^(?:\d+(?:\.\d+)? *(?:km|k|met(?:er|re)s?|miles?|mi|yards?|yds?)|(?:[1-9]\d{2,}|50|75) *m)\b/;

function readTime(value: string, unit: string | undefined): number | null {
  if (value.startsWith(':')) return Number(value.slice(1));
  if (value.includes(':')) return clockSeconds(value);
  return unit ? Number(value) * unitSeconds(unit) : null;
}

/** "20-40-60-40-20" or "1-2-3-2-1 min": efforts of changing length. */
function readLadder(source: string): number[] | null {
  const parts = source.split(/[-/,]/).map((part) => RE_TIME.exec(part.trim()));
  const steps: (number | null)[] = [];
  let unit: string | undefined;
  // Backwards, so the unit at the end covers the bare numbers before it.
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (!part) return null;
    unit = part[2] ?? unit;
    steps.unshift(readTime(part[1], unit));
  }
  if (steps.every((step): step is number => step !== null)) return steps.every((step) => step > 0) ? steps : null;
  const bare = parts.map((part) => Number(part?.[1]));
  if (bare.some((value) => !(value > 0))) return null;
  const scale = Math.max(...bare) <= 10 ? 60 : 1;
  return bare.map((value) => value * scale);
}

export class Reader {
  private at = 0;

  constructor(private text: string, private ctx: Context, private depth = 0) {}

  clauses(firstGap = 1): Clause[] {
    const clauses: Clause[] = [];
    let current: Token[] = [];
    let gap = firstGap;
    let then = false;

    const flush = (nextGap: number, colon = false): void => {
      if (current.length > 0) {
        clauses.push({ tokens: current, gap, then, colon });
        current = [];
        gap = nextGap;
        then = false;
      } else {
        gap = Math.max(gap, nextGap);
      }
    };

    while (this.at < this.text.length) {
      const rest = this.text.slice(this.at, this.at + 300);
      let match: RegExpExecArray | null;
      if (rest[0] === '(' || rest[0] === '[') {
        this.at++;
        this.bracket(current);
        continue;
      }
      if ((match = /^ *\n\s*/.exec(rest))) {
        flush(match[0].split('\n').length > 2 ? 2 : 1);
      } else if ((match = /^\s+/.exec(rest))) {
        // Spaces only separate.
      } else if ((match = /^(?:and )?(?:then|after (?:that|this|which)|next|finish(?:ing)? with|finally|start(?:ing)? with)\b/.exec(rest))) {
        flush(0);
        then = true;
      } else if ((match = /^(?:followed by|plus)\b/.exec(rest))) {
        flush(0);
      } else if ((match = /^\+ */.exec(rest))) {
        // "4 x 1 min + 1 min easy" and "20 s on + 10 s off x 8" are one thing,
        // "(5 x 2 min) + (4 x 1 min)" and "40/20 x 8 + 5 min hill" are two.
        if (/^\+ *(?:\(|\d+ *(?:x|rounds|sets)\b)/.test(rest) || (current[current.length - 2]?.t === 'x' && current[current.length - 1].t === 'num')) flush(0);
      } else if ((match = this.sum(rest, current))) {
        // Pushed by sum().
      } else if ((match = this.time(rest, current))) {
        // Pushed by time().
      } else if ((match = /^x(?=[\s\d(:]|$)/.exec(rest))) {
        current.push({ t: 'x' });
      } else if ((match = RE_COUNT_WORD.exec(rest))) {
        current.push({ t: 'round', weak: match[2] !== undefined }, { t: 'word', text: match[0] });
      } else if ((match = /^- /.exec(rest))) {
        // "Climb - 4 min" is one thing, "40 s on - 20 s off" is two.
        if (current.some(isTimed) && /^[^,\n]*\d/.test(rest)) flush(0);
      } else if ((match = /^[,;.]/.exec(rest))) {
        // "Run hard, above race pace for 75 seconds" is one effort.
        const said = current.every((token) => token.t === 'word') ? wordsOf(current) : '';
        const alone = said !== '' && new RegExp(`^, *${TIME} *${UNIT} *(?:[,.;\\n]|$)`).test(rest);
        if (!alone && !((HARD.test(said) || SOFT.test(said) || REST.test(said)) && /^, *[a-z][^,\n]*\d/.test(rest))) flush(0);
      } else if (rest[0] === '|') {
        // A table: "5 min | climb" is one row, "40 s on | 20 s off" two times.
        match = /^\|/.exec(rest);
        if (current.some((token) => token.t !== 'word') && current.some((token) => token.t === 'word')) flush(0);
      } else if (rest[0] === ':') {
        // "Rest: 60 sec" is one thing; "3 rounds:" introduces what follows.
        const counted = current.some((token) => token.t !== 'word' && token.t !== 'round');
        const heading = /^:\s*(?:\n|$)/.test(rest) || (WARM.test(wordsOf(current)) && !counted && !/^:\s*\d[^,\n]*(?:\n|$)/.test(rest));
        if (counted || heading) flush(0, true);
      } else {
        match = /^(?:w\/u|c\/d|[\p{L}&][\p{L}\p{N}'&-]*)/u.exec(rest);
        if (match) current.push({ t: 'word', text: match[0] });
      }
      this.at += Math.max(1, match ? match[0].length : 1);
    }
    flush(1);
    return clauses;
  }

  /** Repeated brackets become one block; others are just part of the line. */
  private bracket(current: Token[]): void {
    let level = 1;
    let end = this.at;
    while (end < this.text.length && level > 0) {
      if ('(['.includes(this.text[end])) level++;
      else if (')]'.includes(this.text[end])) level--;
      end++;
    }
    const inside = this.text.slice(this.at, level === 0 ? end - 1 : end);
    const before = current[current.length - 1];
    // "8 times (4 minutes)" gives the sum again.
    const sum = new RegExp(`^ *(${TIME}) *(${UNIT})(?: total)? *$`).exec(inside);
    const isCounted = current.some((token) => token.t === 'x' || token.t === 'round') && current.filter(isTimed).length > 1;
    if (sum && (/total/.test(inside) || isCounted || (before?.t === 'word' && (before.text === 'times' || (/^(?:rounds?|sets?)$/.test(before.text) && current.some(isTimed)))))) {
      current.push({ t: 'total', seconds: readTime(sum[1], sum[2]) ?? 0 });
      this.at = end;
      return;
    }
    // Remarks: "(low resistance)", "(24k men / 16k women)", "(so if your last was 3)".
    const useful = new RegExp(`\\d *-? *${UNIT}\\b|\\d */ *\\d|\\bx *\\d|\\d *x\\b|\\d+ *${ROUND_WORD}|\\d:\\d`).test(inside);
    if (!useful && !(REST.test(inside) && inside.length < 24) && !(WARM.test(inside) && inside.split(' ').length <= 3)) {
      this.at = end;
      return;
    }
    const counted =
      before?.t === 'x' ||
      (before?.t === 'word' && /^(?:of|rounds?|sets?|times)$/.test(before.text)) ||
      /^ *(?:x *\d|\d+ *x|\d+ (?:rounds|sets|times))/.test(this.text.slice(end, end + 24));
    // "(4 sets) 5 x 40 s": a bare count is no block.
    const onlyCount = new RegExp(`^\\s*\\d+ *(?:x|${ROUND_WORD})?\\s*$`).test(inside);
    if (counted && !onlyCount && this.depth < MAX_DEPTH) {
      const reader = new Reader(inside, this.ctx, this.depth + 1);
      current.push({ t: 'sub', nodes: buildTree(reader.clauses(), this.ctx) });
      this.at = end;
      return;
    }
    // Read on inside, as if the brackets weren't there.
    this.text = `${this.text.slice(0, this.at)}${inside} ${this.text.slice(end)}`;
  }

  /** A length for the whole of something: "for a total of 20 minutes". */
  private sum(rest: string, current: Token[]): RegExpExecArray | null {
    const said = new RegExp(`^(?:(?:for |in )?(?:a )?total(?: of| time)?:? *(?:a )?|= *)(${TIME}) *-? *(${UNIT})\\b(?: total)?`).exec(rest);
    const length = said ?? new RegExp(`^for (?:the next |another )?(${TIME}) *-? *(${UNIT})\\b(?! *(?:each|per))`).exec(rest);
    const after = new RegExp(`^(${TIME}) *-? *(${UNIT})\\b *(?:total|in total|(?:block |blocks |sets? )?(?:of(?= \\d)|,? *(?:comprising|alternating|made up of|which (?:switches|alternates))))`).exec(rest);
    const match = length ?? after;
    const seconds = match ? readTime(match[1], match[2]) : null;
    if (!match || !seconds) return null;
    const isRepeat = current.some((token) => token.t === 'word' && /^(?:alternat|repeat|continue|switch)/.test(token.text));
    const counted = current.some((token) => token.t === 'x' || token.t === 'round' || token.t === 'every');
    const parts = current.filter(isTimed).length;
    if (after && !/total/.test(match[0])) current.push({ t: 'fill', seconds });
    else if (isRepeat || (parts >= 2 && !counted)) current.push({ t: 'fill', seconds });
    else if (said && (parts > 0 || counted)) current.push({ t: 'total', seconds });
    else return said ? null : this.keepFor(match, current, seconds);
    return match;
  }

  /** "Jog for 3 minutes": an ordinary time after all. */
  private keepFor(match: RegExpExecArray, current: Token[], seconds: number): RegExpExecArray {
    if (new RegExp(`${UNIT}$`).test(match[0]) && current[current.length - 1]?.t !== 'dur') current.push({ t: 'word', text: 'for' });
    current.push({ t: 'dur', seconds });
    return match;
  }

  /** Any kind of time, or a bare number. */
  private time(rest: string, current: Token[]): RegExpExecArray | null {
    let match = RE_EVERY.exec(rest);
    if (match) {
      let every = 60;
      if (match[2]) every = Number(match[2]) * 60;
      else if (match[3]) every = Number(match[3]);
      else if (match[4]) every = readTime(match[4], match[5]) ?? bareSeconds([Number(match[4])])[0];
      if (every > 0) {
        current.push({ t: 'every', every });
        return match;
      }
    }
    if (!/^[\d.:]/.test(rest)) return null;

    match = RE_LADDER.exec(rest);
    // "5 min, 10 min, 5 min easy" is three things said in turn, not a ladder.
    const spoke = match !== null && new RegExp(`${UNIT}\\s*,`).test(match[0]) && /^ *(?!with|w\b|x\b|on\b|work\b)[a-z]/.test(rest.slice(match[0].length));
    const steps = match && !spoke ? readLadder(match[0]) : null;
    if (match && steps) {
      current.push({ t: 'ladder', steps });
      return match;
    }

    match = RE_DISTANCE.exec(rest);
    if (match && !/^\s*(?:spin|class|session|workout|hiit)/.test(rest.slice(match[0].length))) {
      current.push({ t: 'untimed', text: match[0] });
      return match;
    }

    match = RE_PAIR.exec(rest);
    if (match && this.pair(match, rest.slice(match[0].length), current)) return match;

    match = RE_TIME.exec(rest);
    if (!match) return null;
    const [, value, unit] = match;
    // "40:20 x 8" can't mean forty minutes eight times over.
    const colon = /^(\d{2}):(\d{2})\s*x\s*(\d+)/.exec(rest);
    if (colon && Number(colon[1]) >= 15 && Number(colon[2]) > 0 && clockSeconds(value) * Number(colon[3]) > 5400) {
      current.push({ t: 'pair', work: Number(colon[1]), rest: Number(colon[2]) });
      say(this.ctx.notes, `Read "${value}" as ${colon[1]} s work and ${colon[2]} s rest.`);
      return match;
    }
    const seconds = readTime(value, unit);
    const last = current[current.length - 1];
    if (seconds === null) {
      current.push({ t: 'num', n: Number(value) });
    } else if (last?.t === 'dur' && unit && ((unit.startsWith('s') && last.seconds % 60 === 0 && seconds < 60) || (unit.startsWith('m') && last.seconds % 3600 === 0 && seconds < 3600))) {
      // "2 min 45 sec" is one time.
      last.seconds += seconds;
    } else if (seconds > 0) {
      current.push({ t: 'dur', seconds });
    }
    return match;
  }

  /** Two numbers side by side: work and rest, or a range such as "10-15 min". */
  private pair(match: RegExpExecArray, after: string, current: Token[]): boolean {
    const [, a, unitA, sign, b, unitB] = match;
    const plain = !unitA && !unitB && !a.includes(':') && !b.includes(':');
    const bare = bareSeconds([Number(a), Number(b)]);
    // "2 min/30" means 30 seconds, "3 min/1" means a minute.
    const inherited = unitA?.startsWith('m') && Number(b) >= 10 ? 's' : unitA;
    const work = plain ? bare[0] : readTime(a, unitA ?? unitB) ?? Number(a);
    const rest = plain ? bare[1] : readTime(b, unitB ?? inherited) ?? Number(b);
    if (!(work > 0) || !(rest > 0)) return false;

    if (sign === '-' && work < rest) {
      current.push(plain ? { t: 'num', n: Number(a) } : { t: 'dur', seconds: work });
      say(this.ctx.notes, `Took the lower number of ${match[0].trim()}.`);
      return true;
    }
    const counted = /^\s*(?:x|\(|rounds|sets|times)/.test(after) || current.some((token) => token.t === 'x' || token.t === 'round');
    if (sign === '-' && plain && !counted) return false;
    current.push({ t: 'pair', work, rest });
    return true;
  }
}

// ---------------------------------------------------------------- one clause

export interface Read {
  nodes: Node[];
  /** Outermost first. */
  prefix: Count[];
  suffix: Count[];
  words: string;
  between: { seg: Seg; outer: boolean } | null;
  untimed: string | null;
  fill: number;
}

function wordsOf(tokens: Token[]): string {
  return tokens
    .map((token) => (token.t === 'word' ? token.text : ''))
    .filter(Boolean)
    .join(' ');
}

function isTimed(token: Token | undefined): boolean {
  return token !== undefined && ['dur', 'pair', 'ladder', 'sub', 'every'].includes(token.t);
}

const TIME_WORD = /^(?:on|off|work|rest|recovery|easy|hard|between|recover|break|sprint)$/;

/** Bare numbers beside "on", "off" or "rest" are times; give them a unit. */
function settleNumbers(tokens: Token[], ctx: Context): Token[] {
  const out = tokens.map((token) => ({ ...token }));
  const isTimeWord = (token: Token | undefined): boolean => token?.t === 'word' && TIME_WORD.test(token.text);
  const bare: { at: number; n: number }[] = [];
  out.forEach((token, i) => {
    if (token.t !== 'num') return;
    const next = out[i + 1];
    const prev = out[i - 1];
    const restCount = prev?.t === 'word' && /^(?:rest|off|recovery|easy)$/.test(prev.text) && next?.t === 'x' && out[i + 2]?.t === 'num';
    if (restCount) {
      // "squats 40 rest 20 x 3"
      bare.push({ at: i, n: token.n });
      return;
    }
    if (next?.t === 'x' || next?.t === 'round' || (prev?.t === 'x' && !isTimeWord(next))) return;
    if (prev?.t === 'dur' && prev.seconds % 60 === 0 && token.n >= 10 && token.n < 60 && !(isTimeWord(next) && next?.t === 'word' && next.text === 'off')) {
      // "1 min 30"
      prev.seconds += token.n;
      out[i] = { t: 'word', text: '' };
    } else if (isTimeWord(next) || (prev?.t === 'word' && /^(?:rest|off|recovery|work|on|with|w)$/.test(prev.text) && next?.t !== 'word')) {
      bare.push({ at: i, n: token.n });
    }
  });
  if (bare.length === 0) {
    // "warm up 5" can only be minutes.
    const words = wordsOf(out);
    const lone = out.findIndex((token) => token.t === 'num');
    const number = out[lone];
    const isAmrap = /\bamrap\b/.test(words) && out[lone + 1]?.t !== 'word';
    if (number?.t === 'num' && number.n <= 60 && !out.some((token) => isTimed(token) || token.t === 'x' || token.t === 'round') && (WARM.test(words) || COOL.test(words) || isAmrap)) {
      out[lone] = { t: 'dur', seconds: number.n * 60 };
      say(ctx.notes, `Read "${number.n}" as ${spoken(number.n * 60)}.`);
    }
    return out;
  }

  const values = bare.map(({ n }) => n);
  const inSeconds = out.some(
    (token) => (token.t === 'dur' && token.seconds < 60) || token.t === 'pair' || (token.t === 'ladder' && token.steps[0] < 60),
  );
  const seconds = inSeconds || (values.length === 1 && values[0] > 5) ? values : bareSeconds(values);
  bare.forEach(({ at, n }, k) => {
    out[at] = { t: 'dur', seconds: Math.max(1, seconds[k]) };
    say(ctx.notes, `Read "${n}" as ${spoken(seconds[k])}.`);
  });
  return out;
}

/** Take "8 x", "x 8", "4 rounds" and "circuits: 4" out of the tokens. */
function takeCounts(tokens: Token[], read: Read): Token[] {
  const used = new Set<number>();
  const firstTimed = tokens.findIndex(isTimed);
  tokens.forEach((token, i) => {
    if (token.t !== 'num' || used.has(i)) return;
    const n = Math.round(token.n);
    if (n < 1) return;
    const after = tokens[i + 1];
    const before = tokens[i - 1];
    const twoBack = tokens[i - 2];
    const timedLater = tokens.slice(i + 1).some(isTimed);
    const leads = firstTimed === -1 || i < firstTimed;
    if (after?.t === 'round') {
      (leads ? read.prefix : read.suffix).push({ n, weak: after.weak, round: true });
      used.add(i).add(i + 1).add(i + 2);
      if (before?.t === 'x') used.add(i - 1);
    } else if (before?.t === 'x' && !used.has(i - 1)) {
      if (twoBack?.t === 'num' && !used.has(i - 2) && !timedLater) {
        // "3 x 10 squats"
        read.untimed = `${twoBack.n} x ${n}`;
        used.add(i - 2);
      } else {
        (leads && timedLater ? read.prefix : read.suffix).push({ n, weak: false });
      }
      used.add(i).add(i - 1);
    } else if (after?.t === 'x' && (timedLater || tokens[i + 2]?.t !== 'num')) {
      (leads ? read.prefix : read.suffix).push({ n, weak: false });
      used.add(i).add(i + 1);
    } else if (leads && before?.t !== 'x' && (after?.t === 'pair' || after?.t === 'sub' || after?.t === 'dur')) {
      // "ten 30/30s", "6 one-minute hills"
      read.prefix.push({ n, weak: false });
      used.add(i);
    } else if (before?.t === 'word' && twoBack?.t === 'round' && leads && !timedLater) {
      read.prefix.push({ n, weak: twoBack.weak, round: !twoBack.weak });
      used.add(i).add(i - 1);
    }
  });
  return tokens.filter((_, i) => !used.has(i));
}

const TABATA_ROUND = (): Node[] => [makeSeg(20, 'tabata', 'work'), makeSeg(10, 'rest', 'rest')];

/** "EMOM 10", "every 90 seconds for 15 minutes", "tabata x 8". */
function readFormat(left: Token[], read: Read, ctx: Context): boolean {
  const every = left.find((token) => token.t === 'every');
  const number = left.find((token) => token.t === 'num');
  const counts = [...read.prefix, ...read.suffix];
  if (every?.t === 'every') {
    const length = left.find((token) => token.t === 'dur' || token.t === 'fill' || token.t === 'total');
    let count = counts.length > 0 ? counts[0].n : 10;
    if (length && 'seconds' in length) count = Math.max(1, Math.round(length.seconds / every.every));
    else if (number?.t === 'num') count = Math.max(1, Math.round((number.n * 60) / every.every));
    else if (counts.length === 0) count = 1;
    read.nodes = [group(count, [makeSeg(every.every, 'every round', 'work')], { pair: true })];
  } else if (/\btabatas?\b/.test(read.words) && !left.some(isTimed)) {
    const n = counts.length > 0 ? counts[0].n : number?.t === 'num' ? number.n : 0;
    if (n >= 6 || n < 1) {
      say(ctx.notes, `Tabata means ${n || 8} rounds of 20 s work and 10 s rest.`);
      read.nodes = [group(n || 8, TABATA_ROUND(), { pair: true })];
    } else {
      const blocks = n === 1 ? '1 Tabata block' : `${n} Tabata blocks with 1 min rest between them`;
      say(ctx.notes, `Read as ${blocks}, each 8 rounds of 20 s work and 10 s rest.`);
      read.nodes = [group(n, [group(8, TABATA_ROUND(), { pair: true })], { between: makeSeg(60, 'rest', 'rest') })];
    }
  } else {
    return false;
  }
  read.prefix = [];
  read.suffix = [];
  return true;
}

/**
 * "15 s sprint, 45 s spin": next to something hard, the soft part is the
 * recovery. "Moderate" and "steady" only when there is nothing else to choose.
 */
function soften(nodes: Node[]): Node[] {
  const isHard = (node: Node): boolean => node.t === 'seg' && node.kind === 'work' && HARD.test(node.words);
  if (!nodes.some(isHard)) return nodes;
  return nodes.map((node) => {
    if (node.t !== 'seg' || node.kind !== 'work' || HARD.test(node.words) || !SOFT.test(node.words)) return node;
    const onlyLess = !/\b(?:jog|jogging|spin|spinning|walking|light|gentle|gently|low|march|marching)\b/.test(node.words);
    return onlyLess && nodes.length > 2 ? node : makeSeg(node.seconds, node.words, 'rest');
  });
}

/** Hand every time in the clause the words that belong to it. */
function chunk(left: Token[]): { token: Token; words: string }[] {
  const matters = left.filter((token) => token.t !== 'word' || !NOISE.has(token.text));
  // "squats 40s, rest 20s" against "40s squats, 20s rest".
  const wordsFirst =
    left.filter(isTimed).length > 1 && matters[0]?.t === 'word' && isTimed(matters[matters.length - 1]);
  const chunks: { token: Token; words: string[] }[] = [];
  let waiting: string[] = [];
  for (const [i, token] of left.entries()) {
    if (isTimed(token)) {
      chunks.push({ token, words: waiting });
      waiting = [];
    } else if (token.t === 'word') {
      const last = chunks[chunks.length - 1];
      // "45/15 rest 1 min", "40 s squats rest 20 s": this rest looks ahead.
      const ahead =
        chunks.length > 0 && /^(?:rest|recover|recovery)$/.test(token.text) && isTimed(left[i + 1]) &&
        left[i + 2]?.t !== 'word' && (last.token.t === 'pair' || last.words.length > 0);
      if (wordsFirst || chunks.length === 0 || ahead) waiting.push(token.text);
      else chunks[chunks.length - 1].words.push(token.text);
    }
  }
  return chunks.map(({ token, words }) => ({ token, words: words.filter(Boolean).join(' ') }));
}

function readClause(clause: Clause, ctx: Context): Read {
  const tokens = settleNumbers(clause.tokens, ctx);
  const read: Read = { nodes: [], prefix: [], suffix: [], words: wordsOf(tokens), between: null, untimed: null, fill: 0 };
  const left = takeCounts(tokens, read).filter((token) => {
    if (token.t === 'fill' && !tokens.some((other) => other.t === 'every')) read.fill = token.seconds;
    else if (token.t === 'total') ctx.claims.add(token.seconds);
    else return true;
    return false;
  });
  for (const { n, weak } of [...read.prefix, ...read.suffix]) if (n > 1 || !weak) ctx.counts.add(n);
  for (const token of left) {
    if (token.t === 'dur') ctx.claims.add(token.seconds);
    if (token.t === 'pair') ctx.claims.add(token.work).add(token.rest);
  }
  const distance = left.find((token) => token.t === 'untimed');
  if (distance?.t === 'untimed') read.untimed = distance.text;
  if (readFormat(left, read, ctx)) return read;

  const lost = left.find((token, i) => token.t === 'num' && (!left.some(isTimed) || left[i + 1]?.t !== 'word'));
  if (lost?.t === 'num' && read.untimed === null) {
    const next = left[left.indexOf(lost) + 1];
    // In an EMOM or AMRAP the clock runs on whatever the reps are.
    const isReps = ctx.byReps && next?.t === 'word';
    if (!isReps) doubt(ctx, `Not sure what "${lost.n}${next?.t === 'word' ? ` ${next.text}` : ''}" means, so it was left out.`);
  }

  const chunks = chunk(left);
  for (const { token, words } of chunks) {
    if (token.t === 'dur') {
      const seg = makeSeg(token.seconds, words);
      if (/\b(?:each|per) (?:side|leg|arm)\b/.test(words)) say(ctx.notes, '"Each side" was counted once: the time covers both sides.');
      const between =
        /\bbetween\b(?:\s+(?:each|every|the|all|of|your))*\s*([a-z]*)/.exec(words) ?? /\bafter (?:each|every)\b\s*([a-z]*)/.exec(words);
      if (between && isMain(seg)) {
        // "In between each round" says it before the time, "between sets" after.
        const outer = new RegExp(`^${ROUND_WORD}$`).test(between[1]) && !/^rep/.test(between[1]);
        read.between = { seg: makeSeg(token.seconds, 'rest', 'rest'), outer };
      } else {
        read.nodes.push(seg);
      }
    } else if (token.t === 'pair') {
      const label = words.replace(/\b(?:rest|off|recovery|easy|on|work)\b/g, '').trim();
      read.nodes.push(group(1, [makeSeg(token.work, label, 'work'), makeSeg(token.rest, 'rest', 'rest')], { pair: true }));
    } else if (token.t === 'ladder') {
      const label = words.replace(/\b(?:with|w|pyramid|ladder|on|work)\b/g, '').trim();
      read.nodes.push(group(1, token.steps.map((step) => makeSeg(step, label, 'work'))));
    } else if (token.t === 'sub') {
      read.nodes.push(...token.nodes);
    }
  }

  if (chunks.length > 1 && chunks.slice(1).some(({ token, words }) => token.t === 'dur' && words === '') && !hasRest(read.nodes) && read.between === null) {
    doubt(ctx, 'Two times next to each other, but not which one is the rest.');
  }

  const [first, second] = read.nodes;
  if (read.nodes.length === 2 && second.t === 'seg') {
    if (first.t === 'group' && !first.pair && first.count === 1 && second.kind === 'rest') {
      // A ladder with one rest: it follows every step.
      read.nodes = [group(1, first.items.flatMap((item) => [item, { ...second }]))];
    } else {
      read.nodes = soften(read.nodes);
    }
  }
  return read;
}

// ---------------------------------------------------------------- clauses to tree

function hasRest(nodes: Node[]): boolean {
  return nodes.some((node) => {
    if (node.t === 'seg') return node.kind === 'rest';
    return node.t === 'group' && (node.between !== null || hasRest(node.items));
  });
}

/** Everything except warm-up and cool-down. */
export function isMain(node: Node): boolean {
  return node.t !== 'seg' || (node.kind !== 'warmup' && node.kind !== 'cooldown');
}

/** Put a rest between the exercises of one round. */
function interleave(items: Node[], rest: Seg): Node[] {
  return items.flatMap((item, i) => (i < items.length - 1 ? [item, { ...rest }] : [item]));
}

function repeat(count: Count, body: Node[]): Node[] {
  const [only] = body;
  const isPair = body.length === 1 && only.t === 'group' && only.pair && only.count === 1;
  return isPair ? [{ ...only, count: count.n, byRounds: count.round === true }] : [group(count.n, soften(body), { byRounds: count.round === true })];
}

function withKind(nodes: Node[], kind: SegmentKind): Node[] {
  return nodes.map((node) => {
    if (node.t === 'group') return { ...node, items: withKind(node.items, kind) };
    return node.t === 'seg' ? { ...node, kind, intensity: intensityOf(kind, '') } : node;
  });
}

/** Something an instructor would call a part of the class. */
function isName(words: string): boolean {
  const real = words.split(/\s+/).filter((word) => word.length > 1 && !NOISE.has(word) && /\p{L}/u.test(word));
  // "Increase the resistance slightly" is advice, not an exercise.
  const isOrder = /\b(?:increase|decrease|reduce|keep|add|start|return|set|turn|pick|focus|stay|adjust|slightly|same|try|choose|aim)\b/.test(words);
  return real.length > 0 && real.length <= 4 && !isOrder && !REST.test(words);
}

/** "5 min warm up 8 x 40/20": a count after a time starts a new clause. */
function splitClauses(clauses: Clause[]): Clause[] {
  const out: Clause[] = [];
  for (const clause of clauses) {
    const { tokens } = clause;
    let start = 0;
    // "5 min rest, then a 12 min block of 1 min / 3 min": only what follows fills it.
    const fill = tokens.findIndex((token) => token.t === 'fill');
    if (fill > 0 && tokens.slice(0, fill).some(isTimed) && tokens.slice(fill).some(isTimed)) {
      out.push({ ...clause, tokens: tokens.slice(0, fill), colon: false });
      start = fill;
    }
    for (let i = 1; i < tokens.length - 1; i++) {
      const next = tokens[i + 1];
      if (tokens[i].t !== 'num' || (next.t !== 'x' && next.t !== 'round') || tokens[i - 1].t === 'x') continue;
      if (!tokens.slice(start, i).some(isTimed)) continue;
      const tail = tokens.slice(i + 2);
      const timed = tail.findIndex(isTimed);
      if (timed === -1) continue;
      // "40/20 8 rounds with 1 min rest" still counts backwards.
      if (next.t === 'round' && tail.slice(0, timed).some((token) => token.t === 'word' && /^(?:with|w|rest)$/.test(token.text))) continue;
      out.push({ ...clause, tokens: tokens.slice(start, i), colon: false, ...(start > 0 && { gap: 0, then: false }) });
      start = i;
    }
    out.push({ ...clause, tokens: tokens.slice(start), ...(start > 0 && { gap: 0, then: false }) });
  }
  return out;
}

/** Marks a warm-up or cool-down whose length was our guess. */
export const ASSUMED = '#assumed';

/**
 * Builds the tree block by block. A block is what stands under one heading or
 * between blank lines; a repeat never reaches back past the start of its
 * block, past an earlier repeat, or into the warm-up.
 */
class TreeBuilder {
  private out: Node[] = [];
  /** The "4 rounds of" that is still collecting its exercises. */
  private open: Group | null = null;
  /** The open round has content on its own line, so the next line isn't its. */
  private openInline = false;
  /** Where "repeat 3 times" reaches back to. */
  private mark = 0;
  /** Where the current line started. */
  private line = 0;
  private block: { heading: Heading | null; from: number; explicit: boolean } = { heading: null, from: 0, explicit: false };
  /** "Rest 2 min, then repeat", said before the exercises. */
  private later: { rest: number; count: number } | null = null;

  constructor(private clauses: Clause[], private reads: Read[], private ctx: Context) {}

  build(): Node[] {
    for (let i = 0; i < this.clauses.length; i++) i = this.add(i);
    this.endBlock();
    return this.out;
  }

  private list(): Node[] {
    return this.open ? this.open.items : this.out;
  }

  private close(): void {
    const { open } = this;
    if (!open) return;
    const works = open.items.filter((item) => item.t !== 'seg' || item.kind === 'work').length;
    const [before, final] = open.items.slice(-2);
    if (open.items.length > 2 && open.count > 1 && isRest(before) && isRest(final)) {
      doubt(this.ctx, `Read the ${spoken(final.seconds)} rest as part of each of the ${open.count} rounds. Is that right?`);
    }
    if (open.weak && works > 1) open.count = 1;
    if (open.inner) open.items = interleave(open.items, open.inner);
    open.items = soften(open.items);
    if (open.items.length === 0) {
      this.out = this.out.filter((node) => node !== open);
      const last = this.out[this.out.length - 1];
      const rest = open.between ?? open.inner;
      if (rest && last?.t === 'group' && last.count > 1 && !last.between) last.between = rest;
      else doubt(this.ctx, `Not sure what the ${open.count} rounds are.`);
    }
    this.open = null;
    const at = this.out.indexOf(open);
    // A finished "3 rounds of" is done; a later repeat is about something else.
    this.mark = Math.min(this.out.length, Math.max(this.mark, open.count > 1 ? at + 1 : at));
  }

  private start(count: Count, items: Node[], inline: boolean): Group {
    // "5 rounds: 3 min hard, 90 s easy / 5 min rest / 5 rounds:": the second rest stands between the two.
    const extra = this.open && this.open.items.slice(-2).every(isRest) && this.open.items.length > 2 ? this.open.items.pop() : undefined;
    this.close();
    if (extra) this.out.push(extra);
    this.block.explicit = true;
    const next = group(count.n, items, { weak: count.weak });
    this.out.push(next);
    this.open = next;
    this.openInline = inline;
    return next;
  }

  /** Index of the first thing a repeat may cover. */
  private reach(from: number): number {
    let at = from;
    // Not the warm-up, and not a rest that closes the block before.
    while (at < this.out.length && (!isMain(this.out[at]) || (at > this.block.from && at === from && isRest(this.out[at])))) at++;
    return at;
  }

  private takePending(from = this.mark): Node[] {
    return this.out.splice(this.reach(from));
  }

  /** Check the block against the length its heading gave. */
  private endBlock(): void {
    this.close();
    const { heading, from, explicit } = this.block;
    if (this.later) {
      const { rest, count } = this.later;
      this.later = null;
      this.out.push(group(count, this.takePending(from), { between: rest > 0 ? makeSeg(rest, 'rest', 'rest') : null }));
    }
    const body = this.out.slice(from);
    const length = lengthOf(body);
    if (heading?.seconds) {
      const total = heading.seconds;
      const times = length > 0 ? total / length : 0;
      if (length === 0) {
        this.out.push(makeSeg(total, heading.title, 'work'));
      } else if (Math.abs(total - length) > 1) {
        const last = this.out[this.out.length - 1];
        if (!explicit && Number.isInteger(times) && times <= 20) {
          this.out.splice(from, body.length, group(times, body));
          doubt(this.ctx, `Repeated the ${heading.title || 'part'} list ${times} times, because it says ${spoken(total)}.`);
        } else if (!isRest(last) || Math.abs(total - (length - last.seconds)) > 1) {
          doubt(this.ctx, `"${heading.title || 'This part'}" says ${spoken(total)}, but what is listed comes to ${spoken(length)}.`);
        }
      }
    }
    this.mark = this.out.length;
    this.block = { heading: null, from: this.out.length, explicit: false };
  }

  /** Read one clause and return the index of the last one used. */
  private add(i: number): number {
    const clause = this.clauses[i];
    const read = this.reads[i];
    const counts = [...read.prefix, ...read.suffix];
    const { open } = this;

    if (clause.heading) return this.addHeading(i, clause.heading);
    if (clause.gap >= 1) this.line = this.out.length;
    if (clause.gap === 2) {
      if (open && open.items.length > 0) this.close();
      if (!this.block.heading) this.endBlock();
      this.mark = this.out.length;
    } else if (open && open.items.length > 1 && clause.then && hasRest(open.items.slice(-1))) {
      this.close();
    } else if (open && open.items.length > 0 && clause.gap >= 1 && this.openInline && counts.length + read.nodes.length > 0) {
      this.close();
    }

    if (clause.again) {
      this.again(clause.again);
      return i;
    }
    if (this.isTotal(i)) return i;
    if (read.untimed !== null && !read.nodes.some((node) => node.t !== 'seg' || node.kind === 'work')) {
      const what = `${counts.length > 0 ? `${counts[0].n} x ` : ''}${read.untimed}`;
      doubt(this.ctx, `"${what}" is a distance or a number of reps. Give it a time; it was left out.`);
      return i;
    }
    if (read.nodes.length === 0 && !read.between) {
      if (read.fill > 0) this.fillPending(read.fill);
      else if (counts.length > 0 || /\brepeat(?:ed)?\b/.test(read.words)) this.addCounts(i, counts);
      else if (WARM.test(read.words) || COOL.test(read.words)) return this.addHeading(i, { kind: COOL.test(read.words) ? 'cooldown' : 'warmup', seconds: null, title: '' });
      else if (isName(read.words)) this.list().push({ t: 'name', label: cleanLabel(read.words, 'Block') });
      return i;
    }
    if (read.nodes.length > 0) this.addNodes(clause, read);
    // "3 min rounds. 4 rounds with 1 min rest between"
    else for (const count of counts) this.addCount(i, count);
    if (read.between) this.addBetween(i, read.between.seg, read.between.outer);
    return i;
  }

  /**
   * "Warm-up", "Warm-up (3 minutes)", "Intervals (20 minutes)". The lines
   * below belong to a warm-up when they add up to its length, or, without a
   * length, while they are plain single times.
   */
  private addHeading(i: number, heading: Heading): number {
    this.endBlock();
    const { kind, seconds } = heading;
    if (kind === 'main') {
      this.block.heading = heading;
      return i;
    }
    const end = this.coveredUntil(i, kind, seconds);
    if (end > i) {
      const inner = new TreeBuilder(this.clauses.slice(i + 1, end + 1), this.reads.slice(i + 1, end + 1), this.ctx);
      this.out.push(...withKind(inner.build(), kind).filter((node) => node.t !== 'name'));
    } else {
      const seg = makeSeg(seconds ?? 300, DEFAULT_LABEL[kind], kind);
      this.out.push(seconds ? seg : { ...seg, words: ASSUMED });
    }
    this.mark = this.out.length;
    this.block.from = this.out.length;
    return end;
  }

  /** Index of the last clause that is part of the warm-up at `i`. */
  private coveredUntil(i: number, kind: 'warmup' | 'cooldown', seconds: number | null): number {
    let sum = 0;
    let end = i;
    for (let k = i + 1; k < this.clauses.length; k++) {
      const clause = this.clauses[k];
      const read = this.reads[k];
      const counts = [...read.prefix, ...read.suffix];
      if (clause.heading || clause.again || (clause.gap === 2 && sum > 0) || (clause.gap === 0 && sum === 0)) break;
      const plain = read.nodes.length > 0 && read.nodes.every((node) => node.t === 'seg') && !read.between && counts.length === 0;
      if (plain) {
        const other = read.nodes.some((node) => node.t === 'seg' && node.kind === (kind === 'warmup' ? 'cooldown' : 'warmup'));
        if (other || (sum > 0 && seconds === null && HARD.test(read.words))) break;
        sum += lengthOf(read.nodes);
      } else if (read.nodes.length === 0 && sum > 0 && (counts.length === 1 || /\brepeat\b/.test(read.words))) {
        sum *= counts[0]?.n ?? 2;
      } else if (read.nodes.length > 0 || read.between) {
        break;
      } else {
        continue;
      }
      if (seconds === null || Math.abs(sum - seconds) <= 1) end = k;
      if (seconds !== null && sum > seconds) break;
    }
    if (seconds === null || end === i) return end;
    // "10 min warm-up, 1, 2, 3, 4 min hard" adds up by chance: a warm-up list ends where something new starts.
    const next = this.clauses[end + 1];
    return !next || next.heading || next.gap === 2 || this.reads[end + 1].nodes.length === 0 ? end : i;
  }

  /** "Break for 2 minutes, then repeat": the whole block again. */
  private again(what: { rest: number; count: number }): void {
    this.close();
    if (this.reach(this.block.from) >= this.out.length) {
      this.later = what;
      return;
    }
    const body = this.takePending(this.block.from);
    this.out.push(group(what.count, body, { between: what.rest > 0 ? makeSeg(what.rest, 'rest', 'rest') : null }));
    this.mark = this.out.length;
    this.block.explicit = true;
  }

  /** How many times `body` fits into `seconds`. */
  private countFor(seconds: number, body: Node[]): number {
    const exact = seconds / Math.max(1, lengthOf(body));
    const count = Math.max(1, Math.round(exact));
    if (Math.abs(exact - count) * lengthOf(body) > 1) {
      doubt(this.ctx, `${spoken(seconds)} is not a whole number of rounds of ${spoken(lengthOf(body))}, so it runs ${count}.`);
    }
    return count;
  }

  private fillPending(seconds: number): void {
    this.close();
    const body = this.takePending();
    if (body.length === 0) {
      doubt(this.ctx, `Not sure what to repeat for ${spoken(seconds)}.`);
      return;
    }
    this.out.push(...repeat({ n: this.countFor(seconds, body), weak: false }, body));
    this.block.explicit = true;
    this.mark = this.out.length;
  }

  /** "45 min spin" or "total 30 min": the length of the class. */
  private isTotal(i: number): boolean {
    const { nodes, words, prefix, suffix } = this.reads[i];
    const [seg] = nodes;
    if (nodes.length !== 1 || seg.t !== 'seg' || seg.kind !== 'work' || seg.seconds < 480) return false;
    if (prefix.length + suffix.length > 0 || this.open) return false;
    const isFirst = this.out.every((node) => node.t === 'name');
    const moreWork = this.reads
      .slice(i + 1)
      .some((read) => (read.nodes.length > 0 ? read.nodes.some((node) => node.t !== 'seg' || node.kind === 'work') : isName(read.words)));
    const total =
      /\b(?:total|altogether|class|session|workout)\b/.test(words) ||
      (isFirst && TOTAL_STRONG.test(words)) ||
      (isFirst && moreWork && (TOTAL_WEAK.test(words) || (words === '' && seg.seconds >= 1200)));
    if (total) this.ctx.total = Math.max(this.ctx.total, seg.seconds);
    return total;
  }

  /** "plank x 3 rounds" or "4 rounds of 3 drills": counts without a time. */
  private addCounts(i: number, counts: Count[]): void {
    const { tokens } = this.clauses[i];
    const words = wordsOf(tokens.filter((token, k) => !(token.t === 'word' && tokens[k - 1]?.t === 'round')));
    const all = this.reads[i].words;
    const isInstruction = /\b(?:repeat|perform|complete|do|following)\b/.test(all);
    const name: Name | null =
      counts.length > 0 && isName(words) && !isInstruction && !/bag|pads/.test(words) ? { t: 'name', label: cleanLabel(words, 'Block') } : null;
    const nameFirst = tokens.findIndex((token) => token.t === 'word' && !NOISE.has(token.text)) < tokens.findIndex((token) => token.t === 'num');
    if (name && nameFirst) this.list().push(name);
    if (counts.length === 0) this.repeatUncounted();
    // "Repeat the cycle for 4 intervals": here intervals are rounds.
    const isRepeat = /\brepeat\b/.test(all);
    for (const count of counts) this.addCount(i, isRepeat ? { ...count, weak: false } : count);
    if (name && !nameFirst) this.list().push(name);
  }

  /** Just "Repeat": as often as the heading's length says, otherwise twice. */
  private repeatUncounted(): void {
    this.close();
    const body = this.takePending();
    if (body.length === 0) return;
    const total = this.block.heading?.seconds;
    if (!total) doubt(this.ctx, 'It says "repeat" but not how often, so it runs twice.');
    this.out.push(...repeat({ n: total ? this.countFor(total, body) : 2, weak: false }, body));
    this.block.explicit = true;
    this.mark = this.out.length;
  }

  /** A count with nothing timed beside it: a header, or "repeat 3 times". */
  private addCount(i: number, count: Count): void {
    const { open } = this;
    const { words } = this.reads[i];
    const everything = /\b(?:whole|entire|everything|all)\b/.test(words) && /\b(?:repeat|complete|perform|do)\b/.test(words);
    const tail = this.out[this.out.length - 1];
    if (count.weak && !open && (tail?.t === 'group' || isRest(tail)) && this.multiplyPair(count)) return;
    const pending = open ? open.items.length > 0 : this.out.slice(this.reach(everything ? this.block.from : this.mark)).some((node) => node.t !== 'name');
    if ((this.clauses[i].colon && !/\brepeat\b/.test(words)) || /\bfollowing\b/.test(words) || !pending) {
      this.addHeader(i, count);
      return;
    }
    if (count.weak) {
      if (this.list().filter((node) => node.t === 'seg' && node.kind === 'work').length < count.n) this.multiplyPair(count);
      return;
    }
    this.block.explicit = true;
    if (open) {
      if (open.count === 1) {
        open.count = count.n;
      } else {
        open.items = [group(open.count, open.items, { between: open.between, inner: open.inner })];
        open.count = count.n;
        open.between = null;
        open.inner = null;
      }
      this.close();
    } else {
      // On the line of its exercises it means that line, otherwise the list.
      const own = this.clauses[i].gap === 0 && this.reach(this.line) < this.out.length ? Math.max(this.line, this.mark) : this.mark;
      this.out.push(...repeat(count, this.takePending(everything ? this.block.from : own)));
    }
    this.mark = this.out.length;
  }

  /** "40/20, 4 circuits, 6 exercises per circuit": six times the pair, inside the circuit. */
  private multiplyPair(count: Count): boolean {
    const list = this.list();
    const last = list[list.length - 1];
    const host = last?.t === 'group' && last.count > 1 && !last.pair ? last.items : list;
    const pair = host.slice(-2);
    if (last?.t === 'group' && last.count > 1 && !last.byRounds) {
      // "20/10 x 8, 4 exercises"
      list[list.length - 1] = group(count.n, [last]);
    } else if (last?.t === 'group' && last.pair && last.count > 1) {
      // Rounds were counted first and went onto the pair itself.
      list[list.length - 1] = group(last.count, [group(count.n, last.items, { pair: true })], { between: last.between });
    } else if (isOnePair(pair[pair.length - 1])) {
      host.push(...repeat(count, host.splice(-1)));
    } else if (isPlainWork(pair[0]) && isRest(pair[1])) {
      host.push(...repeat(count, host.splice(-2)));
    } else {
      return false;
    }
    return true;
  }

  /** "3 rounds:" before the exercises. */
  private addHeader(i: number, count: Count): void {
    const { open } = this;
    const { words } = this.reads[i];
    if (open && open.items.length === 0) {
      // "4 rounds, 6 exercises, 40/20": the next times are one exercise.
      const next = this.reads[i + 1];
      if (next && next.nodes.length > 0 && next.prefix.length + next.suffix.length === 0) {
        open.items.push(group(count.n, next.nodes, { pair: true }));
        next.nodes = [];
        next.words = '';
      } else if (!count.weak) {
        open.count = Math.min(999, open.count * count.n);
      }
      return;
    }
    const next = this.start(count, [], false);
    const timesFollow = this.reads.slice(i + 1).some((read) => read.nodes.some(isMain));
    if (!timesFollow && /boxing|bag|pads/i.test(`${words} ${this.ctx.classType}`)) {
      next.items.push(makeSeg(180, 'boxing', 'work'), makeSeg(60, 'rest', 'rest'));
      say(this.ctx.notes, 'No round length given, so boxing rounds are 3 min with 1 min rest.');
    }
  }

  private addNodes(clause: Clause, read: Read): void {
    const counts = read.prefix.length + read.suffix.length;
    let { nodes } = read;
    if (read.fill > 0) {
      // "10 min of 30/30": the pair repeats until the time is full.
      const pair = nodes.length === 2 && isRest(nodes[1]);
      nodes = nodes.length === 1 && nodes[0].t === 'group' ? repeat({ n: this.countFor(read.fill, nodes), weak: false }, nodes)
        : [group(this.countFor(read.fill, nodes), soften(nodes), { pair })];
      this.block.explicit = true;
    }

    // Warm-ups and cool-downs never belong to a round.
    if (counts === 0 && !isMain(nodes[0])) {
      if (this.block.heading === null) this.endBlock();
      this.close();
      for (const node of nodes) {
        this.out.push(node);
        if (!isMain(node)) this.mark = this.out.length;
      }
      if (this.block.heading === null) this.block.from = this.mark;
      return;
    }

    const [lone] = nodes;
    if (this.out.length === 0 && counts === 0 && nodes.length === 1 && isRest(lone) && lone.seconds >= 120 && this.reads.length > 2) {
      // "5 min easy rowing" as the very first line.
      this.out.push(...withKind(nodes, 'warmup'));
      this.mark = 1;
      this.block.from = 1;
      say(this.ctx.notes, `Took the first ${spoken(lone.seconds)} as the warm-up.`);
      return;
    }

    if (this.open && this.open.items.length === 0 && clause.gap === 0) this.openInline = true;
    const last = this.list()[this.list().length - 1];
    let [first] = nodes;
    const effort = last?.t === 'group' && last.count > 1 && last.items.length === 1 ? last.items[0] : null;
    if (nodes.length === 1 && counts === 0 && !clause.then && effort?.t === 'seg' && first.t === 'seg' && first.seconds <= effort.seconds) {
      // "6 x 1 min hill, 1 min jog down"
      first = soften([effort, first])[1];
      nodes = [first];
    }
    const loneRest = nodes.length === 1 && first.t === 'seg' && first.kind === 'rest';
    if (loneRest && counts === 0 && !clause.then && last?.t === 'group' && last !== this.open && !hasRest([last])) {
      // A rest right after "5 x 3 min" belongs to each of the five.
      if (last.count > 1) {
        let host = last;
        while (host.items.length === 1 && host.items[0].t === 'group') host = host.items[0];
        host.items.push(first);
        return;
      }
      if (last.items.length > 1) {
        last.items = last.items.flatMap((item) => [item, { ...first }]);
        return;
      }
    }

    // "10 x 1 min hard/1 min easy 5 min cool down" in one breath.
    let after = nodes.length;
    while (after > 1 && !isMain(nodes[after - 1])) after--;
    // "4 x 45/15 rest 1 min": the pair has its rest, this one follows the four.
    const own = nodes[0].t === 'group' && nodes[0].pair && nodes[1] !== undefined && isRest(nodes[1]) && !read.between;
    if (own) after = 1;
    const tail = nodes.slice(after);
    nodes = nodes.slice(0, after);

    const complete = nodes.some((node) => node.t === 'group');
    const rounds = clause.tokens.some((token) => token.t === 'round') && read.prefix.length === 1 && read.suffix.length === 0;
    if (rounds && !complete && !read.between && tail.length === 0) {
      this.start(read.prefix[0], nodes, true);
      return;
    }

    let body = nodes;
    const suffix = [...read.suffix];
    // "3 rounds of 45/15 x 5": the plain "x 5" is inside the rounds.
    if (read.prefix[0]?.round && suffix.length > 0 && !suffix[0].round) body = repeat(suffix.splice(0, 1)[0], body);
    for (const count of [...read.prefix].reverse()) body = repeat(count, body);
    if (suffix.length > 0 && read.prefix.length === 0) body = this.reachBack(clause, body, loneRest);
    for (const count of suffix) body = repeat(count, body);
    this.list().push(...body, ...tail);
    if (counts > 0) this.block.explicit = true;
    if (suffix.length > 0 && !this.open) this.mark = this.out.length;
    if (tail.some((node) => !isMain(node))) {
      this.close();
      this.mark = this.out.length;
    }
  }

  /** What "x 10" at the end of a list covers besides its own clause. */
  private reachBack(clause: Clause, body: Node[], loneRest: boolean): Node[] {
    const pending = this.open ? this.open.items : this.out.slice(this.reach(Math.max(this.mark, clause.gap === 0 ? this.line : 0)));
    if (pending.length === 0) return body;
    const take = (): Node[] => [...(this.open ? this.open.items.splice(0) : this.out.splice(this.out.length - pending.length)), ...body];
    // "1 min hard, 1 min easy x 10"
    if (loneRest) return take();
    if (clause.gap !== 0) return body;
    // "squats 40 s rest 20 s, lunges 40 s rest 20 s x 3"
    if (body.length === 2 && isNamedPair(body) && isNamedPair(pending.slice(-2))) return take();
    if (/\b(?:do this|do these|repeat)\b/.test(wordsOf(clause.tokens))) return take();
    const works = [...pending, ...body];
    if (!works.every((node) => node.t === 'seg')) return body;
    // "30 s squats, 30 s lunges, 30 s plank x 3", but not "5 min jog, 30 s sprint x 10".
    const lengths = works.map((node) => lengthOf([node]));
    const alike = Math.max(...lengths) <= 2 * Math.min(...lengths);
    doubt(this.ctx, alike ? 'Read the repeat at the end as the whole list. Is that right?' : 'Read the repeat at the end as the last part only. Is that right?');
    return alike ? take() : body;
  }

  private addBetween(i: number, rest: Seg, outer: boolean): void {
    const next = this.reads[i + 1];
    const { open } = this;
    if (!open && outer && next && next.nodes.length === 0 && !next.between && next.prefix.length === 1 && this.reach(this.mark) < this.out.length) {
      // "..., 1 min between rounds, 3 rounds": count first, then the rest.
      this.out.push(group(next.prefix[0].n, this.takePending(), { between: rest }));
      this.mark = this.out.length;
      this.block.explicit = true;
      next.prefix = [];
      next.words = '';
      return;
    }
    const items = this.list();
    const tail = items[items.length - 1];
    if (open && (outer || tail?.t !== 'group')) {
      const single = open.items.length === 1;
      if (outer || single) open.between = rest;
      else open.inner = rest;
      if (open.items.length > 0 && (outer || single)) this.close();
    } else if (tail?.t === 'group' && (tail.count > 1 || tail.items.length > 1)) {
      // "Between sets" is the outermost repeat, "between each" the innermost.
      let host = tail;
      while (!outer && host.items.length === 1 && host.items[0].t === 'group' && !hasRest(host.items)) host = host.items[0];
      if (host.count > 1) host.between = rest;
      else host.items = interleave(host.items, rest);
    } else {
      const body = this.takePending();
      if (body.length > 1 && !hasRest(body)) {
        this.out.push(...interleave(body, rest));
      } else {
        this.out.push(...body, rest);
        doubt(this.ctx, `Not sure what the ${spoken(rest.seconds)} rest goes between.`);
      }
    }
  }
}

export function buildTree(input: Clause[], ctx: Context): Node[] {
  const clauses = splitClauses(input);
  return new TreeBuilder(clauses, clauses.map((clause) => readClause(clause, ctx)), ctx).build();
}

// ---------------------------------------------------------------- tree to list

function rename(node: Node, label: string): Node {
  if (node.t === 'group') return { ...node, items: node.items.map((item) => rename(item, label)) };
  if (node.t === 'name' || node.kind !== 'work') return { ...node };
  return { ...node, label, intensity: intensityOf('work', label.toLowerCase()) };
}

function isPlainWork(node: Node | undefined): node is Seg {
  return node?.t === 'seg' && node.kind === 'work' && node.label === DEFAULT_LABEL.work;
}

function isNamedPair(nodes: Node[]): boolean {
  const [work, rest] = nodes;
  return nodes.length === 2 && work.t === 'seg' && work.kind === 'work' && !isPlainWork(work) && isRest(rest);
}

function isRest(node: Node | undefined): node is Seg {
  return node?.t === 'seg' && node.kind === 'rest';
}

function isOnePair(node: Node | undefined): node is Group & { count: 1 } {
  return node?.t === 'group' && node.pair && node.count === 1;
}

/** "40/20: squats, lunges, plank" gives every name the same work and rest. */
export function shareTimes(nodes: Node[], ctx: Remarks): Node[] {
  const out: Node[] = [];
  let i = 0;
  while (i < nodes.length) {
    const node = nodes[i];
    if (node.t !== 'name') {
      out.push(node.t === 'group' ? { ...node, items: shareTimes(node.items, ctx) } : node);
      i++;
      continue;
    }
    const names: string[] = [];
    for (let next = nodes[i]; next?.t === 'name'; next = nodes[++i]) names.push(next.label);
    const last = out[out.length - 1];
    const before = out[out.length - 2];
    const next = nodes[i];
    const after = nodes[i + 1];
    if (last?.t === 'seg' && last.label === 'AMRAP') {
      // The exercises inside an AMRAP share its time.
    } else if (isOnePair(last)) {
      if (last.items.some(isPlainWork)) out.pop();
      out.push(...names.map((name) => rename(last, name)));
    } else if (names.length > 1 && last?.t === 'group' && last.byRounds && last.items.length <= 2 && (last.count < 6 || last.count % names.length !== 0)) {
      // "3 rounds of 40/20: squats, lunges, plank": every round has them all.
      if (last.count % names.length === 0) doubt(ctx, `Read as ${last.count} rounds of all ${names.length} exercises. Is that right?`);
      out[out.length - 1] = { ...last, pair: false, items: names.flatMap((name) => last.items.map((item) => rename(item, name))) };
    } else if (names.length > 1 && last?.t === 'group' && last.pair && last.count % names.length === 0) {
      out[out.length - 1] = group(last.count / names.length, names.map((name) => rename({ ...last, count: 1 }, name)));
    } else if (names.length > 1 && isRest(last) && isPlainWork(before)) {
      out.splice(-2);
      out.push(...names.flatMap((name) => [rename(before, name), { ...last }]));
    } else if (names.length > 1 && isPlainWork(last)) {
      out.pop();
      out.push(...names.map((name) => rename(last, name)));
    } else if (names.length > 1 && isOnePair(next)) {
      out.push(...names.map((name) => rename(next, name)));
      i++;
    } else if (names.length > 1 && isPlainWork(next)) {
      out.push(...names.flatMap((name) => [rename(next, name), ...(isRest(after) ? [{ ...after }] : [])]));
      i += isRest(after) ? 2 : 1;
    } else {
      out.push(...names.map((label): Name => ({ t: 'name', label })));
    }
  }
  return out;
}

export function lengthOf(nodes: Node[]): number {
  let sum = 0;
  for (const node of nodes) {
    if (node.t === 'seg') sum += node.seconds;
    else if (node.t === 'group') sum += lengthOf(node.items) * node.count + (node.between?.seconds ?? 0) * (node.count - 1);
  }
  return sum;
}

export function flatten(nodes: Node[], out: Seg[], budget: { left: number; cut: boolean }): void {
  for (const node of nodes) {
    if (node.t === 'name' || lengthOf([node]) <= 0) continue;
    if (budget.left <= 0) {
      budget.cut = true;
      return;
    }
    if (node.t === 'seg') {
      const seconds = Math.min(node.seconds, budget.left);
      if (seconds < node.seconds) budget.cut = true;
      budget.left -= seconds;
      out.push({ ...node, seconds });
      continue;
    }
    for (let round = 0; round < node.count && !budget.cut; round++) {
      if (round > 0 && node.between) flatten([node.between], out, budget);
      flatten(node.items, out, budget);
    }
  }
}
