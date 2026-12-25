/** Class music: a plan and a style in, a finished track out, block by block. */

import { createRng } from './dsp';
import { buildGrid } from './grid';
import { Renderer, resolveMix } from './render';
import { SectionWriter, addCountdown, type Style } from './style';
import { dnb } from './styles/dnb';
import { garage } from './styles/garage';
import { grime } from './styles/grime';
import { hardstyle } from './styles/hardstyle';
import { house } from './styles/house';
import { jungle } from './styles/jungle';
import { soca } from './styles/soca';
import { synthwave } from './styles/synthwave';
import { techno } from './styles/techno';
import { trance } from './styles/trance';
import type { ClassPlan, StyleId, Track, TrackOptions } from './types';

/** Finished styles, in the order a picker should show them. */
export const STYLES: readonly Style[] = [
  house, jungle, dnb, garage, grime, soca, techno, trance, hardstyle, synthwave,
];

export function getStyle(id: StyleId): Style {
  const style = STYLES.find((candidate) => candidate.id === id);
  if (!style) throw new Error(`Unknown music style: ${id}`);
  return style;
}

/** `createTrack` for a style that is not in the list, as while writing one. */
export function createTrackWith(style: Style, plan: ClassPlan, options: Omit<TrackOptions, 'style'>): Track {
  const { seed, sampleRate = 44100, countdown = false, from = 0 } = options;
  // Empty segments have no music, so grid and plan keep the same rows.
  const segments = plan.segments
    .filter((segment) => Number.isFinite(segment.seconds) && segment.seconds > 0)
    .map((segment) => (Number.isFinite(segment.intensity) ? segment : { ...segment, intensity: 0.6 }));
  const rng = createRng(`${style.id}/${seed}`);
  const range = typeof style.bpm === 'function' ? style.bpm(rng.fork('tempo')) : style.bpm;
  const grid = buildGrid({ ...plan, segments }, range);
  const song = style.song({ rng: rng.fork('song'), grid, workCount: grid.drops.length });
  const renderer = new Renderer({
    grid,
    sampleRate,
    from,
    mix: resolveMix(style.mix),
    compose: (index) => {
      const writer = new SectionWriter(grid.sections[index], grid, rng.fork(`section ${index}`));
      style.compose(writer, song);
      if (countdown) addCountdown(writer);
      return writer.finish();
    },
  });
  return {
    plan: { ...plan, segments },
    grid,
    options: { style: style.id, seed, sampleRate, countdown, from },
    totalFrames: renderer.totalFrames,
    next: (frames) => renderer.next(frames),
  };
}

export function createTrack(plan: ClassPlan, options: TrackOptions): Track {
  return createTrackWith(getStyle(options.style), plan, options);
}
