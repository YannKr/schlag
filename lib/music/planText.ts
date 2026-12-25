/**
 * The words side of reading a class plan: vocabulary, spelling, units and
 * music styles. Turns whatever was pasted into plain, predictable text.
 */

import type { StyleId } from './types';

export const MAX_TEXT = 6000;

/** Things to tell the person who typed the plan. */
export interface Remarks {
  notes: Set<string>;
  problems: Set<string>;
}

const MAX_MESSAGES = 12;

export function say(set: Set<string>, message: string): void {
  if (set.size < MAX_MESSAGES) set.add(message);
}

/** 90 to "1:30", 300 to "5 min", 40 to "40 s". */
export function spoken(seconds: number): string {
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} s`;
  if (whole % 60 === 0) return `${whole / 60} min`;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')} min`;
}

export const WARM = /\bwarm(?:ing|ed)?[\s-]*ups?\b|\bwarmups?\b|\bw\/u\b|\bwu\b/;
export const COOL = /\b(?:cool|warm)(?:ing|ed)?[\s-]*downs?\b|\bcooldowns?\b|\bc\/d\b|\bcd\b/;
export const REST =
  /\b(?:rests?|resting|off|recover|recovery|recoveries|recovering|rec|breaks?|breather|breathe|pause|relax|easy|walk|walking(?!.{0,12}\blunges?)|slow|slowly|slower(?! than)|float|zone1|low[ -]intensity)\b/;
/** Rest only next to something harder: "sprint 15s, spin 45s". */
export const SOFT = /\b(?:spin|spinning|jog|jogging|walking|light|steady|low|gentle|gently|flat|moderate|march|marching|zone2|spots?)\b/;
export const HARD = /\b(?:hard|sprints?|sprinting|max|fast|on|work|effort|all[\s-]out|push|power|tempo|threshold|hill|climb|faster|zone[4-7]|high[ -]intensity)\b/;

export const CLASS_WORDS: [RegExp, string][] = [
  [/\btabatas?\b/, 'Tabata'],
  [/\b(?:spin|spinning|cycling|cycle|indoor bike|bike|ride)\b/, 'Spin'],
  [/\b(?:boxing|kickboxing|boxercise|muay thai|heavy bag|pads)\b/, 'Boxing'],
  [/\bboot[\s-]?camp\b/, 'Bootcamp'],
  [/\bhiit\b/, 'HIIT'],
  [/\bcircuits?\b/, 'Circuit'],
  [/\b(?:running|run|treadmill|fartlek)\b/, 'Run'],
  [/\b(?:rowing|row|rower)\b/, 'Row'],
  [/\b(?:strength|weights|body ?pump)\b/, 'Strength'],
];

/** These say "this is the length of the whole class", not of one interval. */
export const TOTAL_STRONG =
  /\b(?:total|class|session|workout|spin|spinning|cycling|hiit|boot[\s-]?camp|boxing|kickboxing|circuits?|long|altogether|tabatas?|fartlek|body ?pump|yoga|pilates|zumba|crossfit|lesson|training)\b/;
export const TOTAL_WEAK = /\b(?:ride|run|row|cardio|strength|step|cycle|bike|treadmill)\b/;

/** Longer names first, because each one is taken out of the text. */
const STYLES: [RegExp, StyleId][] = [
  [/\b(?:drum\s*(?:and|&|n|'n'|\+)\s*bass|d\s*(?:&|n|'n'|and|\+)\s*b|dnb|liquid funk|neurofunk)\b/, 'dnb'],
  [/\b(?:old\s*skool jungle|ragga jungle|jungle(?! gym))\b/, 'jungle'],
  [/(?<!\b(?:my|the|home|our) )\b(?:uk garage|speed garage|garage(?! gym)|ukg|2[\s-]?step|bassline)\b/, 'garage'],
  [/\b(?:grime|dub\s?step)\b/, 'grime'],
  [/\b(?:soca|dancehall|carnival|calypso|bashment)\b/, 'soca'],
  [/\b(?:synth[\s-]?wave|retro[\s-]?wave|outrun|80'?s (?:music|synths?|vibes?|pop|retro|style|sound)|eighties)\b/, 'synthwave'],
  [/\b(?:hard[\s-]?style|happy hardcore|hardcore|gabber|hard dance)\b/, 'hardstyle'],
  [/\b(?:techno|tekno)\b/, 'techno'],
  [/\b(?:psy[\s-]?trance|trance|goa)\b/, 'trance'],
  [/(?<!\b(?:my|the|full|at|open|our) )\b(?:(?:deep|tech|afro|acid|funky|progressive|french|piano) house|house(?: music)?|hosue|disco)\b/, 'house'],
];
const STYLE_NAMES = ['techno', 'trance', 'jungle', 'garage', 'synthwave', 'hardstyle'];
const OTHER_MUSIC = /\b(?:hip[\s-]?hop|rock|metal|pop|reggaeton|r&b|rnb|country|edm|rap|punk|funk|reggae|afrobeats?|amapiano|latin|salsa|trap)\b/g;

/** Words worth a spelling check, so "recvoery" and "mintues" still count. */
const SPELLING = [
  'minutes', 'minute', 'seconds', 'second', 'recovery', 'rounds', 'round', 'between',
  'warmup', 'cooldown', 'tabata', 'pyramid', 'sprint', 'sprints', 'repeat', 'every', 'boxing',
  'burpees', 'squats', 'followed', 'interval', 'intervals', 'session', ...STYLE_NAMES,
];
/** Real words one slip away from the list above. */
const NOT_TYPOS = new Set(['rounded', 'sprinter', 'garbage', 'jingle', 'juggle', 'sessions', 'trace', 'repeats', 'squat', 'burpee']);

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40, 'forty-five': 45,
  fifty: 50, sixty: 60, ninety: 90,
};

export const UNIT = String.raw`(?:hours?|hrs?|h|minutes?|mins?|mns?|m|seconds?|secs?|s)`;
/** What gets repeated as a whole, and what one of them is made of. */
export const ROUND_WORD = String.raw`(?:rounds?|rnds?|rds?|sets?|times|circuits?|cycles?|blocks?|laps?|series|repeats?|repetitions?|reps?)`;
export const PART_WORD = String.raw`(?:exercises?|stations?|moves?|movements?|drills?|intervals?|efforts?)`;
export const NOISE = new Set(
  ('a an the of with w for and then at in on to per by each every is are x or my our your this that as so it ' +
    'min mins sec secs total time class session workout set sets round rounds block blocks music style playlist ' +
    'followed repeat repeats times main part section please plan format approx about around roughly plus ' +
    'spin spinning hiit bootcamp boxing tabata tabatas circuit circuits cardio training vibes tracks bpm all same ' +
    'again long full after you ll get there interval intervals exercise exercises').split(' '),
);

/** "4:30" or "1:05:00" to seconds. */
export function clockSeconds(text: string): number {
  return text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
}

// ---------------------------------------------------------------- cleaning

/** True for one wrong, missing, extra or swapped letter. */
function oneSlip(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const restA = a.slice(i);
  const restB = b.slice(i);
  if (restA.slice(1) === restB.slice(1) || restA.slice(1) === restB || restA === restB.slice(1)) return true;
  return restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2);
}

function fixSpelling(text: string): string {
  return text.replace(/[a-z]{5,}/g, (word) => {
    if (SPELLING.includes(word) || NOT_TYPOS.has(word)) return word;
    // The first letter is almost never the wrong one, and it rules out most real words.
    return SPELLING.find((known) => known[0] === word[0] && oneSlip(word, known)) ?? word;
  });
}

export function clean(raw: string): string {
  const text = raw
    .slice(0, MAX_TEXT)
    .replace(/½/g, '.5')
    .replace(/¼/g, '.25')
    .replace(/¾/g, '.75')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\r\n?/g, '\n')
    .replace(/[×✕✖⨯х]/g, ' x ')
    .replace(/(\d)\s*\*\s*(?=\d)/g, '$1 x ')
    .replace(/[‐-―−]/g, '-')
    .replace(/[‘’´`′]/g, "'")
    .replace(/[“”″]|''/g, '"')
    // 1'30" and 45" and 3', the running coach's way.
    .replace(/(\d+)\s*'\s*(\d{1,2})\s*"?(?!\d)/g, '$1 min $2 sec ')
    .replace(/(\d+)\s*"/g, '$1 sec ')
    .replace(/(\d+)\s*'(?!s)/g, '$1 min ')
    .replace(/["<>{}\\*]/g, ' ')
    .replace(/^[ \t]*(?:[-•·▪●○]|\d{1,2}[.)](?=\s))[ \t]*/gm, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/(\d ?(?:min|mins|sec|secs|hr|hrs))\./g, '$1');
  const words = Object.keys(NUMBER_WORDS).sort((a, b) => b.length - a.length).join('|');
  return fixSpelling(text)
    // "between each one" is not a number.
    .replace(/\beach one\b/g, 'each')
    .replace(/\bhalf an hour\b|\bhalf hour\b/g, '30 min')
    .replace(/\b(?:an|one|1) hour and (?:a half|30)\b/g, '90 min')
    .replace(/\bhalf a minute\b/g, '30 sec')
    .replace(/\b(?:a|an) (?:full |whole )?(minute|min|hour)\b/g, '1 $1')
    // A list pasted from a PDF breaks lines inside a time: "90\nseconds".
    .replace(/(\d) *\n(?=(?:min|sec|hour)[a-z]*\b)/g, '$1 ')
    .replace(/\bon the (?:minute|min)\b/g, ' ')
    .replace(new RegExp(`\\b(?:${words})\\b`, 'g'), (word) => String(NUMBER_WORDS[word]))
    .replace(/\b(\d+) and a half (min|hour)/g, '$1.5 $2')
    .replace(/\btwice\b/g, '2 times')
    .replace(/\bthrice\b/g, '3 times')
    // "2 minutes and 45 seconds" is one time.
    .replace(/(\d ?(?:minutes?|mins?|hours?)) and (?=\d+ ?(?:s|m)(?:ec|in)?)/g, '$1 ')
    .replace(/(\d),(\d)(?=\s*(?:min|hour|hr|h\b))/g, '$1.$2')
    // "2- to 5-minutes", "3-4 rounds", "2 or 3 times"
    .replace(/(\d)[ -]*to[ -]*(?=\d)/g, '$1-')
    .replace(/(\d-\d+)-(?=min|sec|hour)/g, '$1 ')
    .replace(/\b(\d+) (?:additional|extra|more) (?=min|sec)/g, '$1 ')
    .replace(/\bbetween (?:the |all |your )?\d+ (?=sets|rounds|circuits|blocks|intervals|efforts)/g, 'between ')
    .replace(/\b(\d+) (?:rounds|sets|times) (?:per|of|for|on|each) (?:each )?(?:exercise|move|station|drill)\b/g, 'x $1')
    .replace(/\b(alternat\w*|switch\w*) between\b/g, '$1')
    // "In between each round, take 2 minutes" to "take 2 minutes between rounds".
    .replace(/(^|[.\n] *)(?:in )?between (?:each |every |all |the )?(round|set|circuit|block|exercise|interval|rep)s?,? ([^.\n]*\d[^.\n]*)/g, '$1$3 between $2s')
    // "2 more times" comes on top of the first time through.
    .replace(/\b(\d+) (?:more|additional|extra) times?\b/g, (_, n: string) => `${Number(n) + 1} times`)
    .replace(/\b(\d+) total (rounds|times|sets)\b/g, '$1 $2')
    .replace(/\b(?:for )?a total of (?=\d+ (?:times|rounds|sets|intervals|repeats|circuits|cycles)\b)/g, '')
    .replace(/\b(\d+) times total\b/g, '$1 times')
    // "After 20 rounds, rest" and "until the 15-minute mark" repeat what was said.
    .replace(/\bafter (?:the |all )?\d+ (?:rounds|sets|times)\b/g, ' ')
    .replace(/,? ?\buntil (?:you )?[^,.\n]*\bmark\b/g, ' ')
    .replace(/(\d) or (\d)/g, '$1-$2');
}

/** Effort, speed and heart-rate numbers aren't times; take them out early. */
export function dropMeasures(text: string): string {
  return text
    // "3 min at 60%" is the easy half.
    .replace(/(?:\bat|@) *(\d{2})(?: *- *\d{2,3})? *%(?! *(?:incline|grade|1?rm))(?: *(?:of *)?(?:your *)?(?:ftp|mhr|hrmax|max(?:imum)?(?: *(?:hr|heart rate))?))?/g, (all, low: string) => (Number(low) <= 65 ? ' zone1 ' : all))
    .replace(/\b(?:run|walk|hard|recovery|easy) ?: ?\d+(?:\.\d+)?(?:-\d+)?(?![\d:]| *(?:min|sec|s\b|m\b|x))/g, ' ')
    .replace(/\d+(?:\.\d+)?(?: *- *\d+(?:\.\d+)?)? *(?:%|per ?cent\b)(?: *(?:of *)?(?:your *)?(?:ftp|mhr|hrmax|max(?: *(?:hr|heart rate))?|incline|effort|1?rm)\b)?/g, ' ')
    .replace(/\brpe *(?:of|:)? *(\d+)(?: *- *\d+)?(?: *\/ *10)?/g, ' rpe$1 ')
    .replace(/\b(\d+) out of 10\b/g, ' rpe$1 ')
    .replace(/\b(?:spm|rpm|stroke rate|damper) *:? *\d+(?: *- *\d+)?/g, ' ')
    .replace(/\b(incline|speed|resistance) (?:down |up )?(?:to|by) \d+(?:\.\d+)?(?! *(?:min|sec))/g, '$1')
    .replace(/\bat (?:a |the )?(?:speed|incline|resistance|level|pace) (?:of )?\d+(?:\.\d+)?/g, ' ')
    .replace(/\b\d\/\d (?=pace|effort|speed)/g, ' ')
    // Zones say how hard, and the easiest one is a recovery.
    .replace(/\b(?:zones?|z) ?(\d)(?: ?[-/] ?\d)?(?!\d)/g, ' zone$1 ')
    .replace(/\b(\d)(?: *- *\d+)? *\/ *10\b(?! *(?:x|s\b|sec|for|\d))/g, ' rpe$1 ')
    .replace(/\b(?:level|lvl|effort|gear|resistance|incline|speed|cadence) *:? *\d+(?! *(?:min|sec|s\b|m\b|x))(?:\.\d+)?(?: *[-/] *\d+(?:\.\d+)?)?(?! *(?:x|min|sec))/g, ' ')
    .replace(/\d+(?:\.\d+)?(?: *- *\d+(?:\.\d+)?)? *(?:rpm|mph|miles (?:per|an) hour|kph|km\/h|kmh|watts?|w\/kg|kgs?|lbs?|kcal|cals?|calories|spm|strokes? per minute|bpm)\b\+?/g, ' ')
    .replace(/\b(?:\d+(?:\.\d+)? *k|mile|marathon|half marathon) (?:race )?(?:pace|effort|speed)\b/g, ' ')
    .replace(/\b(?:round|set|block|circuit|part|station|weeks?|day|exercise|interval|song|track|example|tabata|workout) *#? *\d+(?: and \d+)? *(?=[:.)|-]|$|\n)/gm, ' ')
    .replace(/\b(exercise|station|move) \d+\b/g, '$1')
    .replace(/\badd \d+(?:\.\d+)?(?= )/g, 'add')
    .replace(/# *\d+/g, ' ');
}

function styleForTempo(bpm: number): StyleId {
  if (bpm >= 156) return 'dnb';
  if (bpm >= 146) return 'hardstyle';
  if (bpm >= 139) return 'grime';
  if (bpm >= 134) return 'trance';
  return bpm >= 129 ? 'techno' : 'house';
}

export function takeStyle(text: string, ctx: Remarks): { text: string; style: StyleId | null } {
  const found: { at: number; style: StyleId }[] = [];
  let rest = text;
  for (const [pattern, style] of STYLES) {
    // Same length back, so positions still tell which style came first.
    rest = rest.replace(new RegExp(pattern.source, 'g'), (word: string, at: number) => {
      found.push({ at, style });
      return ' '.repeat(word.length);
    });
  }
  found.sort((a, b) => a.at - b.at);
  let style: StyleId | null = found.length > 0 ? found[0].style : null;
  if (new Set(found.map((hit) => hit.style)).size > 1) {
    say(ctx.notes, `Several music styles named; used the first, ${found[0].style}.`);
  }

  // DJs call the grime and dubstep tempo just "140".
  const tempo = /(?:@\s*)?\b(\d{2,3})(?:\s*-\s*\d{2,3})?\s*bpm\b|(?<=^|[,;\n]\s*)(140|170|174)(?=\s*(?:$|[,;\n]))/g;
  rest = rest.replace(tempo, (_, bpm: string | undefined, alone: string | undefined) => {
    const value = Number(bpm ?? alone);
    if (!style) {
      style = styleForTempo(value);
      say(ctx.notes, `Read ${value} as a tempo and picked ${style}.`);
    }
    return ' ';
  });

  const other = rest.match(OTHER_MUSIC);
  if (other && !style) {
    say(ctx.problems, `There is no ${other[0]} style yet, so the music style is still open.`);
    rest = rest.replace(OTHER_MUSIC, ' ');
  }
  return { text: rest, style };
}
