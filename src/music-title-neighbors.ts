import type { MusicDisplayEntry } from "./music-catalog";
import { containsCjk } from "./html.ts";
import { MUSIC_SHELF_VIEW } from "./music-display-layout.ts";

/** Only a scheduling hint. Native layout still decides every font size, line
 * break and glyph position. Bound the work by a rack, not by library size. */
export function titleNeighbors(keys: readonly string[], slot: number, wraps: boolean,
  laneKey: (delta: number) => string | undefined, resolve: (key: string) => MusicDisplayEntry | undefined) {
  const result: MusicDisplayEntry[] = [];
  const seen = new Set([keys[slot]]);
  function consider(key?: string) {
    if (!key || seen.has(key)) return;
    seen.add(key);
    const item = resolve(key);
    if (!item) return;
    const title = item.track ? item.record.title : item.album?.title ?? item.record.title;
    if (title.length < 18 || title.length > 256 || (title.length < 36 && !containsCjk(title))) return;
    result.push(item);
  }
  // A lateral step returns to the user's remembered entry, not necessarily
  // the first album. Never navigate to a shelf just to measure its title.
  for (let i = 1; i <= MUSIC_SHELF_VIEW.slots / 2 && result.length < 4; i++) {
    consider(laneKey(i));
    if (result.length < 4) consider(laneKey(-i));
  }
  for (let i = 1; i < Math.min(MUSIC_SHELF_VIEW.slots, keys.length) && result.length < 4; i++) {
    consider(keys[wraps ? (slot + i) % keys.length : slot + i]);
    if (result.length < 4) consider(keys[wraps ? (slot - i + keys.length) % keys.length : slot - i]);
  }
  return result;
}
