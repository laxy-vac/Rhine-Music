import { records, type ArchiveRecord } from "./data";
import { registerRenderCacheClear } from "./render-resource-cache";
import type { MusicAlbum, MusicTrack } from "./music-types";
import { leadMusicArtist } from "./music-order.ts";
import { musicApplication } from "./music-application-state";
import type { MusicViewSettings } from "./music-view-settings";
import {
  createCatalogFilterMatcher,
  getCatalogFilterChoices,
  type CatalogFilterDimension,
  type MusicCatalogFilterChoice,
  type ReadonlyMusicCatalogFilterState,
} from "./music-catalog-filters";

/** A theme-neutral display item backed by a canonical album and optional track. */
export interface MusicDisplayEntry {
  /** Position in the current, unfiltered display-entry array. */
  index: number;
  /** Stable identity for this album or track display item. */
  key: string;
  /** Canonical album identity, matching the current records compatibility bridge. */
  albumId: string;
  /** Track identity when this entry represents one track. */
  trackId?: string;
  /** Canonical index into the album-based records compatibility array. */
  recordIndex: number;
  /** Legacy display projection; track entries receive a copy, never mutate records. */
  record: ArchiveRecord;
  /** Canonical album object, kept by reference when available. */
  album?: MusicAlbum;
  /** Present when this entry represents one track. */
  track?: MusicTrack;
}

export interface MusicCatalogGroup {
  key: string;
  name: string;
  entryKeys: string[];
}

let cachedSource: ArchiveRecord[] | undefined;
let cachedVersion = -1;
let displayVersion = 0;
let clearedCatalogState: { source: ArchiveRecord[]; version: number } | undefined;
let cachedGroups: MusicCatalogGroup[] = [];
let catalogFingerprint: string | undefined;
let cachedEntrySource: ArchiveRecord[] | undefined;
let cachedEntryShow: MusicViewSettings["show"] | undefined;
let cachedDisplayEntries: MusicDisplayEntry[] = [];
let entriesByKey = new Map<string, MusicDisplayEntry>();
let visibleEntries = new Set<number>();
let firstVisibleByRecord = new Map<number, MusicDisplayEntry>();

registerRenderCacheClear(() => {
  // These are derived catalog projections. Keep the application's view,
  // query, filters, focus, revision, and source records untouched.
  if (cachedSource === records && cachedVersion === musicApplication.catalogRevision)
    clearedCatalogState = { source: records, version: cachedVersion };
  else if (clearedCatalogState?.source !== records || clearedCatalogState.version !== musicApplication.catalogRevision)
    clearedCatalogState = undefined;
  cachedSource = undefined;
  cachedVersion = -1;
  cachedGroups = [];
  catalogFingerprint = undefined;
  cachedEntrySource = undefined;
  cachedEntryShow = undefined;
  cachedDisplayEntries = [];
  entriesByKey = new Map();
  visibleEntries = new Set();
  firstVisibleByRecord = new Map();
});

const compareText = new Intl.Collator("zh-CN", { sensitivity: "base", numeric: true }).compare;

const albumOf = (entry: MusicDisplayEntry) => entry.album ?? entry.record.album;
const artistOf = (entry: MusicDisplayEntry) =>
  entry.track?.artist?.trim() || albumOf(entry)?.artist || entry.record.en || entry.record.lead || "";
const leadArtistOf = (entry: MusicDisplayEntry) => {
  if (entry.track) {
    if (entry.track.artists?.length) return leadMusicArtist(entry.track.artist, entry.track.artists);
    if (entry.track.artist?.trim()) return leadMusicArtist(entry.track.artist);
  }
  const album = albumOf(entry);
  if (album) return leadMusicArtist(album.artist, album.artists);
  return leadMusicArtist(entry.record.en || entry.record.lead || "");
};
const leadArtistKeyOf = (entry: MusicDisplayEntry) => leadArtistOf(entry)
  .normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("zh-CN");
const titleOf = (entry: MusicDisplayEntry) => entry.track
  ? trackTitle(entry.track)
  : albumOf(entry)?.title || entry.record.title || "";
const genreNameOf = (entry: MusicDisplayEntry) => String(entry.record.category || "").trim();
const albumTitleOf = (entry: MusicDisplayEntry) =>
  String(albumOf(entry)?.title || entry.record.title || "").trim();
const trackOrdinal = (track: MusicTrack | undefined) => {
  const disc = track && Number.isFinite(track.discNumber) ? track.discNumber! : 1;
  const number = track && Number.isFinite(track.trackNumber) ? track.trackNumber! : 0;
  return disc * 1000 + number;
};

function completeTitleOf(entry: MusicDisplayEntry): string | undefined {
  const title = String(titleOf(entry) || "").trim();
  return title && title.toLocaleUpperCase("zh-CN") !== "UNTITLED" ? title : undefined;
}

function compareOptionalText(left: string | undefined, right: string | undefined) {
  return left === undefined
    ? right === undefined ? 0 : 1
    : right === undefined ? -1 : compareText(left, right);
}

function compareOptionalNumber(left: number | undefined, right: number | undefined) {
  return left === undefined
    ? right === undefined ? 0 : 1
    : right === undefined ? -1 : left - right;
}

function compareTrackPosition(left: MusicTrack | undefined, right: MusicTrack | undefined) {
  const leftDisc = left && Number.isFinite(left.discNumber) ? left.discNumber : undefined;
  const rightDisc = right && Number.isFinite(right.discNumber) ? right.discNumber : undefined;
  const discOrder = compareOptionalNumber(leftDisc, rightDisc);
  if (discOrder) return discOrder;
  const leftTrack = left && Number.isFinite(left.trackNumber) ? left.trackNumber : undefined;
  const rightTrack = right && Number.isFinite(right.trackNumber) ? right.trackNumber : undefined;
  return compareOptionalNumber(leftTrack, rightTrack);
}

function compareEntryKey(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function trackTitle(track: MusicTrack) {
  const title = String(track.title || "").trim();
  if (title) return title;
  const filename = String(track.relativePath || "").split(/[\\/]/).pop() || "";
  return filename.replace(/\.[^.]+$/, "") || "UNTITLED";
}

function trackEntryKey(albumId: string, trackId: string) {
  return `track|${albumId}|${trackId}`;
}

function buildDisplayEntries(source: ArchiveRecord[]): MusicDisplayEntry[] {
  if (musicApplication.view.show === "albums") {
    return source.map((record, index) => ({
      index,
      key: record.id,
      albumId: record.id,
      recordIndex: index,
      record,
      ...(record.album ? { album: record.album } : {}),
    }));
  }

  const entries: MusicDisplayEntry[] = [];
  source.forEach((parentRecord, recordIndex) => {
    const album = parentRecord.album;
    if (!album) return;
    const orderedTracks = album.tracks
      .map((track, sourceIndex) => ({ track, sourceIndex }))
      .sort((a, b) => trackOrdinal(a.track) - trackOrdinal(b.track) || a.sourceIndex - b.sourceIndex);

    for (const { track } of orderedTracks) {
      const key = trackEntryKey(parentRecord.id, track.id);
      const artist = track.artist?.trim() || album.artist;
      const record: ArchiveRecord = {
        ...parentRecord,
        id: key,
        title: trackTitle(track),
        en: artist,
        lead: artist,
        album,
      };
      entries.push({
        index: entries.length,
        key,
        albumId: parentRecord.id,
        trackId: track.id,
        recordIndex,
        record,
        album,
        track,
      });
    }
  });
  return entries;
}

/** All album or track entries in source order, independent of filtering and sorting. */
export function getMusicDisplayEntries(): MusicDisplayEntry[] {
  if (cachedEntrySource !== records || cachedEntryShow !== musicApplication.view.show) {
    cachedDisplayEntries = buildDisplayEntries(records);
    entriesByKey = new Map(cachedDisplayEntries.map(entry => [entry.key, entry]));
    cachedEntrySource = records;
    cachedEntryShow = musicApplication.view.show;
  }
  return cachedDisplayEntries;
}

export function getMusicEntry(index: number): MusicDisplayEntry | undefined {
  return getMusicDisplayEntries()[index];
}

export function getMusicEntryByKey(key: string): MusicDisplayEntry | undefined {
  getMusicDisplayEntries();
  return entriesByKey.get(key);
}

/** Playback targets an exact visible entry, never a sibling in the same album. */
export function getVisiblePlaybackEntry(albumId: string, trackId: string): MusicDisplayEntry | undefined {
  ensureCatalog();
  const key = musicApplication.view.show === "tracks" ? trackEntryKey(albumId, trackId) : albumId;
  const entry = entriesByKey.get(key);
  return entry && visibleEntries.has(entry.index) ? entry : undefined;
}

/** Resolve the focused display item for an album, falling back to its first visible entry. */
export function getMusicFocusedEntry(recordIndex: number): MusicDisplayEntry | undefined {
  ensureCatalog();
  const focused = entriesByKey.get(musicApplication.catalogFocus?.entryKey || "");
  if (focused?.recordIndex === recordIndex && visibleEntries.has(focused.index)) return focused;
  return firstVisibleByRecord.get(recordIndex);
}

/** Store stable album/track identity without invalidating catalog or shelf caches. */
export function focusMusicEntry(key: string): MusicDisplayEntry | undefined {
  const entry = getMusicEntryByKey(key);
  if (entry) musicApplication.focusEntry({ entryKey: entry.key, albumId: entry.albumId, trackId: entry.trackId });
  return entry;
}

function yearOf(entry: MusicDisplayEntry): number | undefined {
  const albumYear = albumOf(entry)?.year;
  if (typeof albumYear === "number" && Number.isFinite(albumYear)) return albumYear;
  const match = String(entry.record.date || "").match(/(?:18|19|20|21)\d{2}/);
  return match ? Number(match[0]) : undefined;
}

function searchableText(entry: MusicDisplayEntry) {
  const record = entry.record;
  const album = albumOf(entry);
  const trackText = entry.track
    ? `${trackTitle(entry.track)} ${entry.track.artist || ""} ${entry.track.artists?.join(" ") || ""} ${entry.track.relativePath || ""}`
    : album?.tracks.map(track => `${track.title} ${track.artist} ${track.artists?.join(" ") || ""} ${track.relativePath}`).join(" ");
  return [
    record.title,
    record.en,
    record.department,
    record.category,
    record.date,
    record.lead,
    record.abstract,
    record.findings.join(" "),
    album?.title,
    album?.artist,
    album?.artists?.join(" "),
    album?.year,
    album?.genreId,
    album?.rawGenres.join(" "),
    trackText,
  ].filter(value => value !== undefined && value !== null).join(" ").toLocaleLowerCase("zh-CN");
}

function recordMatches(entry: MusicDisplayEntry, words: string[]) {
  if (!words.length) return true;
  const haystack = searchableText(entry);
  return words.every(word => haystack.includes(word));
}

function sortEntryIndexes(indices: number[], entries: MusicDisplayEntry[]) {
  const sort = musicApplication.view.sort;
  if (indices.length < 2) return indices;
  // Parse joined credits and normalize titles once per entry, not per comparison.
  return indices.map(index => {
    const entry = entries[index];
    return { index, entry, artist: leadArtistOf(entry).trim() || undefined, title: completeTitleOf(entry),
      album: albumTitleOf(entry) || undefined, genre: genreNameOf(entry) || undefined,
      year: sort === "decade" ? yearOf(entry) : undefined };
  }).sort((left, right) => {
    const primaryOrder = sort === "genre"
      ? compareOptionalText(left.genre, right.genre)
      : sort === "artist"
        ? compareOptionalText(left.artist, right.artist)
        : sort === "az"
          ? compareOptionalText(left.title, right.title)
          : compareOptionalNumber(left.year, right.year);
    return primaryOrder ||
      compareOptionalText(left.title, right.title) || compareOptionalText(left.artist, right.artist) ||
      compareOptionalText(left.album, right.album) || compareTrackPosition(left.entry.track, right.entry.track) ||
      compareEntryKey(left.entry.key, right.entry.key);
  }).map(item => item.index);
}

function azInitialOf(entry: MusicDisplayEntry): string | undefined {
  const title = completeTitleOf(entry);
  if (!title) return undefined;
  const raw = Array.from(title.normalize("NFKC").toLocaleUpperCase("zh-CN"))[0] || "";
  return /^[A-Z]$/.test(raw) ? raw : /^\d$/.test(raw) ? "0–9" : "OTHER";
}

function groupFor(entry: MusicDisplayEntry): { key: string; name: string } {
  if (musicApplication.view.group === "genre") {
    const name = genreNameOf(entry) || "UNKNOWN GENRE";
    return { key: `genre:${entry.album?.genreId || name.toLocaleLowerCase("zh-CN")}`, name };
  }
  if (musicApplication.view.group === "artist") {
    const name = leadArtistOf(entry).trim().replace(/\s+/g, " ") || "UNKNOWN ARTIST";
    return { key: `artist:${leadArtistKeyOf(entry) || "unknown artist"}`, name };
  }
  if (musicApplication.view.group === "decade") {
    const year = yearOf(entry);
    if (year === undefined) return { key: "decade:unknown", name: "YEAR UNKNOWN" };
    const decade = Math.floor(year / 10) * 10;
    return { key: `decade:${decade}`, name: `${decade}s` };
  }
  const initial = azInitialOf(entry);
  return initial ? { key: `az:${initial}`, name: initial } : { key: "az:unknown", name: "UNKNOWN TITLE" };
}

function rebuildCatalog(source: ArchiveRecord[]) {
  catalogFingerprint = undefined;
  const words = musicApplication.query.toLocaleLowerCase("zh-CN").split(/\s+/).filter(Boolean);
  const grouped = new Map<string, { key: string; name: string; entryIndexes: number[] }>();
  const entries = getMusicDisplayEntries();
  const matchesFilters = createCatalogFilterMatcher(musicApplication.catalogFilters);
  const indices = entries.flatMap((entry, index) =>
    matchesFilters(entry) && recordMatches(entry, words) ? [index] : []);

  for (const index of indices) {
    const group = groupFor(entries[index]);
    let target = grouped.get(group.key);
    if (!target) {
      target = { ...group, entryIndexes: [] };
      grouped.set(group.key, target);
    }
    target.entryIndexes.push(index);
  }

  const last = new Set(["YEAR UNKNOWN", "UNKNOWN TITLE", "UNKNOWN ARTIST", "UNKNOWN GENRE", "OTHER"]);
  cachedGroups = [...grouped.values()]
    .sort((a, b) => {
      const specialOrder = Number(last.has(a.name)) - Number(last.has(b.name));
      if (specialOrder) return specialOrder;
      if (musicApplication.view.group === "decade") {
        const decadeOf = (group: { key: string }) => group.key === "decade:unknown"
          ? undefined : Number(group.key.slice("decade:".length));
        return compareOptionalNumber(decadeOf(a), decadeOf(b)) || compareEntryKey(a.key, b.key);
      }
      return compareText(a.name, b.name) || compareEntryKey(a.key, b.key);
    })
    .map(group => ({
      key: group.key,
      name: group.name,
      entryKeys: sortEntryIndexes([...group.entryIndexes], entries).flatMap(index => entries[index] ? [entries[index].key] : []),
    }));
  cachedSource = source;
  cachedVersion = musicApplication.catalogRevision;
  if (clearedCatalogState?.source !== source || clearedCatalogState.version !== musicApplication.catalogRevision) displayVersion++;
  clearedCatalogState = undefined;
  visibleEntries = new Set(cachedGroups.flatMap(group => group.entryKeys.flatMap(key => {
    const entry = entriesByKey.get(key);
    return entry ? [entry.index] : [];
  })));
  firstVisibleByRecord = new Map();
  for (const index of visibleEntries) {
    const entry = entries[index];
    if (entry && !firstVisibleByRecord.has(entry.recordIndex)) firstVisibleByRecord.set(entry.recordIndex, entry);
  }
}

function ensureCatalog() {
  if (cachedSource !== records || cachedVersion !== musicApplication.catalogRevision) rebuildCatalog(records);
  return cachedGroups;
}

export function configureMusicCatalog(next: Partial<MusicViewSettings>, query?: string) {
  musicApplication.configureView(next, query === undefined ? undefined : String(query));
}

export function configureMusicCatalogFilters(next: unknown) {
  musicApplication.configureCatalogFilters(next);
}

export function getMusicCatalogFilters(): ReadonlyMusicCatalogFilterState {
  return musicApplication.catalogFilters;
}

/** Return facet matches without applying the separate keyword query. */
export function getMusicCatalogFilterMatches(): (entry: MusicDisplayEntry) => boolean {
  return createCatalogFilterMatcher(musicApplication.catalogFilters);
}

/** Base entries matching the current keyword query, before facet filters. */
export function getMusicCatalogFilterEntries(): MusicDisplayEntry[] {
  const words = musicApplication.query.toLocaleLowerCase("zh-CN").split(/\s+/).filter(Boolean);
  return getMusicDisplayEntries().filter(entry => recordMatches(entry, words));
}

/** Candidate counts use the current keyword query, then the active filter-order prefix. */
export function getMusicCatalogFilterChoices(dimension: CatalogFilterDimension): MusicCatalogFilterChoice[] {
  return getCatalogFilterChoices(getMusicCatalogFilterEntries(), musicApplication.catalogFilters, dimension);
}

export function getMusicCatalogOptions(): MusicViewSettings {
  return musicApplication.view;
}

export function getMusicCatalogVersion(): number {
  // Consumers cache DOM/cells by this version, including same-selection library refreshes.
  ensureCatalog();
  return displayVersion;
}

export function getMusicCatalogGroups(): MusicCatalogGroup[] {
  return ensureCatalog().map(group => ({ ...group, entryKeys: [...group.entryKeys] }));
}

export function getMusicCatalogSize() {
  ensureCatalog();
  return visibleEntries.size;
}

export function getMusicCatalogFingerprint() {
  const groups = ensureCatalog();
  const { show, group, sort } = musicApplication.view;
  return catalogFingerprint ??= JSON.stringify([show, group, sort, groups.map(g => [g.key, g.entryKeys])]);
}

/** Canonical album indexes for existing album-level flows, deduplicated in catalog order. */
export function getMusicCatalogRecords(): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const group of ensureCatalog()) {
    for (const key of group.entryKeys) {
      const recordIndex = entriesByKey.get(key)?.recordIndex;
      if (recordIndex !== undefined && !seen.has(recordIndex)) {
        seen.add(recordIndex);
        result.push(recordIndex);
      }
    }
  }
  return result;
}
