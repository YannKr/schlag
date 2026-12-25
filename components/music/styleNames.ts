import type { SegmentKind, StyleId } from '@/lib/music/types';

/** What the styles are called on screen. */
export const STYLE_NAMES: Record<StyleId, string> = {
  house: 'House',
  techno: 'Techno',
  trance: 'Trance',
  dnb: 'Drum & bass',
  jungle: 'Jungle',
  garage: 'UK garage',
  grime: 'Grime',
  soca: 'Soca',
  synthwave: 'Synthwave',
  hardstyle: 'Hardstyle',
};

export const KIND_NAMES: Record<SegmentKind, string> = {
  warmup: 'Warm-up',
  work: 'Work',
  rest: 'Rest',
  cooldown: 'Cool-down',
};

/** Full-bleed colour of each kind of section, with a text colour that reads on it. */
export const KIND_COLORS: Record<SegmentKind, { background: string; text: string }> = {
  warmup: { background: '#E2A907', text: '#141416' },
  work: { background: '#D9290F', text: '#FFFFFF' },
  rest: { background: '#5B5BD6', text: '#FFFFFF' },
  cooldown: { background: '#12A594', text: '#141416' },
};
