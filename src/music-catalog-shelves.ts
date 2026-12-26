import { records, type ArchiveRecord } from "./data";
import { registerRenderCacheClear } from "./render-resource-cache";
import { MUSIC_ARRAY_VIEW, MUSIC_SHELF_VIEW } from "./music-display-layout";
import type { CanonicalSlot } from "./music-layout-transition";
import { rememberLayoutColumns } from "./music-layout-addresses";
import {
  getMusicCatalogGroups,
  getMusicCatalogOptions,
  getMusicCatalogVersion,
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
  shelves: MusicCatalogShelf[];
  origins: { group: MusicCatalogGroup; offset: number }[];
  slots: Map<string, CanonicalSlot>;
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
  const origins: ShelfCache["origins"] = [];
  for (const group of groups) {
    if (layout === "shelf") {
      for (let offset = 0, chunk = 0; offset < group.entryKeys.length; offset += SHELF_SLOTS, chunk += 1) {
        const entryKeys = group.entryKeys.slice(offset, offset + SHELF_SLOTS);
        origins.push({ group, offset });
        shelves.push({ id: `${group.key}:shelf:${chunk}`, groupKey: group.key, name: group.name,
          names: [group.name], entryKeys });
      }
    } else {
      origins.push({ group, offset: 0 });
      shelves.push({ id: `${group.key}:group`, groupKey: group.key, name: group.name,
        names: [group.name], entryKeys: group.entryKeys });
    }
  }

  // One immutable address per entry serves navigation, animation and picking.
  // The logical group position differs only by the continuation shelf offset.
  const slots = new Map<string, CanonicalSlot>();
  let order = 0;
  shelves.forEach((shelf, lane) => shelf.entryKeys.forEach((key, i) => {
    if (!slots.has(key)) slots.set(key, { lane, row: MUSIC_ARRAY_VIEW.firstRow + i, order });
    order++;
  }));
  rememberLayoutColumns(slots, shelves, MUSIC_ARRAY_VIEW.firstRow);
  return { source, catalogVersion, shelves, origins, slots };
}

function ensureShelfCache(layout = getMusicCatalogOptions().layout): ShelfCache {
  const catalogVersion = getMusicCatalogVersion();
  if (layout === "grid") layout = "array";
  if (cachedSource !== records) rememberedShelfSlots.clear();
  cachedSource = records;
  let cache = cachedByLayout.get(layout);
  if (!cache || cache.source !== records || cache.catalogVersion !== catalogVersion) {
    // Do not leave the other projection retaining an obsolete library.
    for (const [key, old] of cachedByLayout) if (old.catalogVersion !== catalogVersion || old.source !== records)
      cachedByLayout.delete(key);
    cache = rebuildShelves(records, catalogVersion, layout);
    cachedByLayout.set(layout, cache);
  }
  return cache;
}

export function getMusicCatalogShelves(layout?: MusicLayout): readonly MusicCatalogShelf[] {
  return ensureShelfCache(layout).shelves;
}

export function getMusicLayoutSlots(layout: MusicLayout): ReadonlyMap<string, CanonicalSlot> {
  return ensureShelfCache(layout).slots;
}

function groupPosition(cache: ShelfCache, key: string) {
  const location = cache.slots.get(key);
  if (!location) return;
  const { group, offset } = cache.origins[location.lane];
  return { group, slot: offset + location.row - MUSIC_ARRAY_VIEW.firstRow };
}

export function getMusicGroupPosition(key: string) {
  return groupPosition(ensureShelfCache(), key);
}

export interface MusicRulerItems {
  readonly key: string;
  readonly length: number;
  at(row: number): { index: number; title: string } | undefined;
}

const emptyRuler: MusicRulerItems = { key: "", length: 0, at: () => undefined };
const rulerItems = new WeakMap<MusicCatalogGroup, MusicRulerItems>();

/** A 12-tick ruler should not allocate and serialize a 50,000-track group.
 * Both projections share the logical order for a given catalog revision. */
export function getMusicRulerItems(group?: MusicCatalogGroup): MusicRulerItems {
  if (!group) return emptyRuler;
  let items = rulerItems.get(group);
  if (!items) {
    const keys = group.entryKeys;
    items = {
      key: `${getMusicCatalogVersion()}:${group.key}`,
      length: keys.length,
      at(row) {
        const id = keys[row];
        const entry = id === undefined ? undefined : getMusicEntryByKey(id);
        return entry && { index: entry.index, title: entry.record.title };
      },
    };
    rulerItems.set(group, items);
  }
  return items;
}

/** Unlike navigation, prefetch must not change the remembered row of a shelf. */
export function peekMusicEntryLocation(key: string) {
  const position = ensureShelfCache().slots.get(key);
  if (position) return { shelf: position.lane, slot: position.row - MUSIC_ARRAY_VIEW.firstRow };
}

/** Share the navigator's destination rule without recording a speculative visit. */
export function peekMusicLaneKey(lane: number, step: number, layout = getMusicCatalogOptions().layout) {
  const { shelves } = ensureShelfCache(layout);
  const shelf = shelves[layout === "array" ? wrapIndex(lane + step, shelves.length) : lane + step];
  if (!shelf?.entryKeys.length) return;
  return shelf.entryKeys[Math.min(shelf.entryKeys.length - 1, rememberedShelfSlots.get(shelf.id) ?? 0)];
}

export function getMusicEntryLocation(key: string, layout?: MusicLayout): MusicEntryLocation | null {
  const cache = ensureShelfCache(layout);
  const position = cache.slots.get(key);
  if (!position) return null;
  const slot = position.row - MUSIC_ARRAY_VIEW.firstRow;
  rememberedShelfSlots.set(cache.shelves[position.lane].id, slot);
  return { shelf: position.lane, slot };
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
  layout = getMusicCatalogOptions().layout,
): MusicDisplayEntry | undefined {
  const entry = getMusicFocusedEntry(recordIndex);
  const cache = ensureShelfCache(layout);
  const position = entry ? groupPosition(cache, entry.key) : undefined;
  const step = Math.trunc(direction);
  if (!entry || !position || !step) return undefined;
  const { group: currentGroup, slot: currentSlot } = position;
  const wraps = layout === "array";
  if (axis === "lane") {
    const location = getMusicEntryLocation(entry.key, layout);
    if (!location) return undefined;
    const key = peekMusicLaneKey(location.shelf, step, layout);
    const target = key && getMusicEntryByKey(key);
    if (!target || target.key === entry.key) return undefined;
    getMusicEntryLocation(target.key, layout);
    return target;
  }
  const requestedSlot = currentSlot + step;
  const targetSlot = wraps
    ? wrapIndex(requestedSlot, currentGroup.entryKeys.length)
    : Math.max(0, Math.min(currentGroup.entryKeys.length - 1, requestedSlot));
  const target = getMusicEntryByKey(currentGroup.entryKeys[targetSlot]);
  if (!target || target.key === entry.key) return undefined;

  // Keep the caller responsible for committing focus after logical navigation.
  getMusicEntryLocation(target.key, layout);
  return target;
}

function wrapIndex(value: number, count: number) {
  if (count <= 0) return 0;
  return ((value % count) + count) % count;
}
