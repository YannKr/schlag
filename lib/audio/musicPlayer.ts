/**
 * MusicPlayer (native): not there yet.
 *
 * Phones need a player that can be fed while it plays, which expo-audio
 * does not have. Class music is on the web for now; the screens ask
 * MUSIC_SUPPORTED and say so. The types are shared with the web player.
 */

import type { MusicPlayer as WebPlayer, MusicPlayerOptions } from './musicPlayer.web';

export type {
  DuckWindow,
  ExportHandle,
  MusicPlayerOptions,
  PlayerState,
  TrackSpec,
} from './musicPlayer.web';

export const MUSIC_SUPPORTED: boolean = false;

export function createMusicPlayer(_options: MusicPlayerOptions): WebPlayer | null {
  return null;
}
