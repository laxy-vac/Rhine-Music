import { records, type ArchiveRecord } from "./data";
import { registerRenderCacheClear } from "./render-resource-cache";
import { MUSIC_SHELF_VIEW } from "./music-display-layout";
import {
  getMusicCatalogGroups,
  getMusicCatalogOptions,
  getMusicCatalogVersion,
  getMusicDisplayEntries,
  getMusicEntryByKey,
  getMusicFocusedEntry,
  type MusicCatalogGroup,
  type MusicDisplayEntry,
} from "./music-catalog";
import type { MusicLayout } from "./music-view-settings";

export interface MusicCatalogShelf {
  /** Stable identity of this logical group or its finite ARRAY continuation shelf. */
  readonly id: string;
  /** Category identity shared by every physical continuation shelf. */
  readonly groupKey: string;
  readonly name: string;
  readonly names: readonly string[];
  readonly entryKeys: readonly string[];
}

export interface MusicEntryLocation {
  shelf: number;
  slot: number;
}

const SHELF_SLOTS = MUSIC_SHELF_VIEW.slots;

type ShelfCache = {
  source: ArchiveRecord[];
  catalogVersion: number;
  groups: MusicCatalogGroup[];
  shelves: MusicCatalogShelf[];
  locations: Map<string, MusicEntryLocation>;
  groupPositions: Map<string, { group: MusicCatalogGroup; slot: number }>;
};

let cachedSource: ArchiveRecord[] | undefined;
const cachedByLayout = new Map<MusicLayout, ShelfCache>();
const rememberedShelfSlots = new Map<string, number>();

registerRenderCacheClear(() => {
  // Shelf/location maps are derived. Leave the source marker and remembered
  // navigation slots alone so clearing render assets does not clear history.
  cachedByLayout.clear();
});

function rebuildShelves(source: ArchiveRecord[], catalogVersion: number, layout: MusicLayout): ShelfCache {
  const groups = getMusicCatalogGroups();
  const shelves: MusicCatalogShelf[] = [];
  for (const group of groups) {
    if (layout === "shelf") {
      for (let offset = 0, chunk = 0; offset < group.entryKeys.length; offset += SHELF_SLOTS, chunk += 1) {
        const entryKeys = group.entryKeys.slice(offset, offset + SHELF_SLOTS);
        shelves.push({ id: `${group.key}:shelf:${chunk}`, groupKey: group.key, name: group.name,
          names: [group.name], entryKeys });
      }
    } else {
      shelves.push({ id: `${group.key}:group`, groupKey: group.key, name: group.name,
        names: [group.name], entryKeys: [...group.entryKeys] });
    }
  }

  const locations = new Map<string, MusicEntryLocation>();
  const groupPositions: ShelfCache["groupPositions"] = new Map();
  groups.forEach(group => group.entryKeys.forEach((key, slot) => groupPositions.set(key, { group, slot })));
  const entryKeys = new Set(getMusicDisplayEntries().map(entry => entry.key));
  shelves.forEach((shelf, shelfIndex) => {
    shelf.entryKeys.forEach((key, slot) => {
      if (entryKeys.has(key) && !locations.has(key))
        locations.set(key, { shelf: shelfIndex, slot });
    });
  });
  return { source, catalogVersion, groups, shelves, locations, groupPositions };
}

function ensureShelfCache(layout = getMusicCatalogOptions().layout): ShelfCache {
  const catalogVersion = getMusicCatalogVersion();
  if (cachedSource !== records) {
    rememberedShelfSlots.clear();
  }
  cachedSource = records;
  let cache = cachedByLayout.get(layout);
  if (!cache || cache.source !== records || cache.catalogVersion !== catalogVersion) {
    cache = rebuildShelves(records, catalogVersion, layout);
    cachedByLayout.set(layout, cache);
  }
  return cache;
}

export function getMusicCatalogShelves(layout?: MusicLayout): readonly MusicCatalogShelf[] {
  return ensureShelfCache(layout).shelves;
}

export function getMusicGroupPosition(key: string) {
  return ensureShelfCache().groupPositions.get(key);
}

const rulerItems = new WeakMap<MusicCatalogGroup, { index: number; id: string; title: string }[]>();
export function getMusicRulerItems(group: MusicCatalogGroup) {
  let items = rulerItems.get(group);
  if (!items) {
    items = group.entryKeys.map(id => {
      const entry = getMusicEntryByKey(id)!;
      return { index: entry.index, id, title: entry.record.title };
    });
    rulerItems.set(group, items);
  }
  return items;
}

/** Unlike navigation, prefetch must not change the remembered row of a shelf. */
export function peekMusicEntryLocation(key: string) {
  return ensureShelfCache().locations.get(key);
}

export function getMusicEntryLocation(key: string, layout?: MusicLayout): MusicEntryLocation | null {
  const cache = ensureShelfCache(layout);
  const location = cache.locations.get(key) ?? null;
  if (location) rememberedShelfSlots.set(cache.shelves[location.shelf].id, location.slot);
  return location ? { ...location } : null;
}

/** Compatibility lookup for album-level callers; TRACKS resolves through the focused entry. */
export function getMusicRecordLocation(recordIndex: number, layout?: MusicLayout): MusicEntryLocation | null {
  const entry = getMusicFocusedEntry(recordIndex);
  return entry ? getMusicEntryLocation(entry.key, layout) : null;
}

/** Lateral controls visit physical shelves; row navigation follows the category's entry order. */
export function navigateMusicEntry(
  recordIndex: number,
  axis: "row" | "lane",
  direction: number,
): MusicDisplayEntry | undefined {
  const entry = getMusicFocusedEntry(recordIndex);
  const layout = getMusicCatalogOptions().layout;
  const cache = ensureShelfCache(layout);
  const position = entry ? cache.groupPositions.get(entry.key) : undefined;
  const step = Math.trunc(direction);
  if (!entry || !position || !step) return undefined;
  const { group: currentGroup, slot: currentSlot } = position;
  const wraps = layout === "array";
  if (axis === "lane") {
    const location = cache.locations.get(entry.key);
    if (!location) return undefined;
    rememberedShelfSlots.set(cache.shelves[location.shelf].id, location.slot);
    const targetShelf = wraps ? wrapIndex(location.shelf + step, cache.shelves.length) : location.shelf + step;
    const shelf = cache.shelves[targetShelf];
    if (!shelf?.entryKeys.length) return undefined;
    const slot = Math.min(shelf.entryKeys.length - 1, rememberedShelfSlots.get(shelf.id) ?? 0);
    const target = getMusicEntryByKey(shelf.entryKeys[slot]);
    if (!target || target.key === entry.key) return undefined;
    getMusicEntryLocation(target.key);
    return target;
  }
  const requestedSlot = currentSlot + step;
  const targetSlot = wraps
    ? wrapIndex(requestedSlot, currentGroup.entryKeys.length)
    : Math.max(0, Math.min(currentGroup.entryKeys.length - 1, requestedSlot));
  const target = getMusicEntryByKey(currentGroup.entryKeys[targetSlot]);
  if (!target || target.key === entry.key) return undefined;

  // Keep the caller responsible for committing focus after logical navigation.
  getMusicEntryLocation(target.key);
  return target;
}

function wrapIndex(value: number, count: number) {
  if (count <= 0) return 0;
  return ((value % count) + count) % count;
}
