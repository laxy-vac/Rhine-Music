import { splitMusicMetadataValues } from "./music-metadata-values.mjs";
import type { MusicDisplayEntry } from "./music-catalog.ts";

export const catalogFilterDimensions = ["artists", "genres", "decades"] as const;
export type CatalogFilterDimension = typeof catalogFilterDimensions[number];

export interface MusicCatalogFilterState {
  artists: string[];
  genres: string[];
  decades: string[];
  order: CatalogFilterDimension[];
}

export interface ReadonlyMusicCatalogFilterState {
  readonly artists: readonly string[];
  readonly genres: readonly string[];
  readonly decades: readonly string[];
  readonly order: readonly CatalogFilterDimension[];
}

export interface MusicCatalogFilterChoice {
  key: string;
  label: string;
  count: number;
}

const dimensions = catalogFilterDimensions as readonly CatalogFilterDimension[];
const dimensionPrefix: Record<CatalogFilterDimension, string> = {
  artists: "artist",
  genres: "genre",
  decades: "decade",
};
const unknownKey: Record<CatalogFilterDimension, string> = {
  artists: "artist:unknown",
  genres: "genre:unknown",
  decades: "decade:unknown",
};
const unknownLabel: Record<CatalogFilterDimension, string> = {
  artists: "UNKNOWN ARTIST",
  genres: "UNKNOWN GENRE",
  decades: "YEAR UNKNOWN",
};

const objectValue = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

function normalizeLabel(value: string) {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("zh-CN");
}

function namedKey(dimension: CatalogFilterDimension, label: string) {
  const normalized = normalizeLabel(label);
  return normalized
    ? `${dimensionPrefix[dimension]}:value:${encodeURIComponent(normalized)}`
    : unknownKey[dimension];
}

function decodeLabel(value: string) {
  try { return decodeURIComponent(value); }
  catch { return value; }
}

function normalizeKey(dimension: CatalogFilterDimension, raw: string): string | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  if (text.toLocaleLowerCase("en-US") === unknownKey[dimension]) return unknownKey[dimension];

  if (dimension === "decades") {
    const prefix = `${dimensionPrefix[dimension]}:`;
    const value = text.toLocaleLowerCase("en-US").startsWith(prefix)
      ? text.slice(prefix.length)
      : text;
    const year = Number(value);
    if (!Number.isFinite(year)) return undefined;
    return `decade:${Math.floor(year / 10) * 10}`;
  }

  const valuePrefix = `${dimensionPrefix[dimension]}:value:`;
  const plainPrefix = `${dimensionPrefix[dimension]}:`;
  const label = text.toLocaleLowerCase("en-US").startsWith(valuePrefix)
    ? decodeLabel(text.slice(valuePrefix.length))
    : text.toLocaleLowerCase("en-US").startsWith(plainPrefix)
      ? text.slice(plainPrefix.length)
      : text;
  const result = namedKey(dimension, label);
  return result === unknownKey[dimension] ? undefined : result;
}

function normalizedKeys(dimension: CatalogFilterDimension, value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.flatMap(item => {
    if (typeof item !== "string") return [];
    const key = normalizeKey(dimension, item);
    return key ? [key] : [];
  }))].sort();
}

/** Sanitize saved or UI-provided filters into stable, deduplicated keys. */
export function normalizeCatalogFilters(value: unknown): MusicCatalogFilterState {
  const raw = objectValue(value);
  const artists = normalizedKeys("artists", raw.artists);
  const genres = normalizedKeys("genres", raw.genres);
  const decades = normalizedKeys("decades", raw.decades);
  const values: Record<CatalogFilterDimension, string[]> = { artists, genres, decades };
  const order: CatalogFilterDimension[] = [];
  if (Array.isArray(raw.order)) {
    for (const item of raw.order) {
      if (typeof item === "string" && dimensions.includes(item as CatalogFilterDimension) &&
        values[item as CatalogFilterDimension].length && !order.includes(item as CatalogFilterDimension))
        order.push(item as CatalogFilterDimension);
    }
  }
  for (const dimension of dimensions)
    if (values[dimension].length && !order.includes(dimension)) order.push(dimension);
  return { artists, genres, decades, order };
}

export function hasCatalogFilters(state: MusicCatalogFilterState | ReadonlyMusicCatalogFilterState): boolean {
  return dimensions.some(dimension => state[dimension].length > 0);
}

function albumOf(entry: MusicDisplayEntry) { return entry.album ?? entry.record.album; }

function artistValues(entry: MusicDisplayEntry): Array<{ key: string; label: string }> {
  const credits = entry.track
    ? [entry.track.artist, ...(entry.track.artists ?? [])]
    : [albumOf(entry)?.artist, ...(albumOf(entry)?.artists ?? [])];
  const split = splitMusicMetadataValues("ARTIST", credits.filter((value): value is string => typeof value === "string"));
  const values = split.flatMap(label => {
    const clean = label.trim();
    const key = namedKey("artists", clean);
    return clean && key !== unknownKey.artists ? [{ key, label: clean }] : [];
  });
  return values.length ? uniqueValues(values) : [{ key: unknownKey.artists, label: unknownLabel.artists }];
}

function genreValues(entry: MusicDisplayEntry): Array<{ key: string; label: string }> {
  const album = albumOf(entry);
  const genreId = String(album?.genreId ?? "").trim();
  if (!genreId) return [{ key: unknownKey.genres, label: String(entry.record.category || unknownLabel.genres).trim() }];
  return [{
    key: namedKey("genres", genreId),
    label: String(entry.record.category || genreId).trim(),
  }];
}

function yearOf(entry: MusicDisplayEntry): number | undefined {
  const year = albumOf(entry)?.year;
  if (typeof year === "number" && Number.isFinite(year)) return year;
  const match = String(entry.record.date || "").match(/(?:18|19|20|21)\d{2}/);
  return match ? Number(match[0]) : undefined;
}

function decadeValues(entry: MusicDisplayEntry): Array<{ key: string; label: string }> {
  const year = yearOf(entry);
  if (year === undefined) return [{ key: unknownKey.decades, label: unknownLabel.decades }];
  const decade = Math.floor(year / 10) * 10;
  return [{ key: `decade:${decade}`, label: `${decade}s` }];
}

function uniqueValues(values: Array<{ key: string; label: string }>) {
  const seen = new Set<string>();
  return values.filter(value => {
    if (seen.has(value.key)) return false;
    seen.add(value.key);
    return true;
  });
}

function valuesFor(entry: MusicDisplayEntry, dimension: CatalogFilterDimension) {
  if (dimension === "artists") return artistValues(entry);
  if (dimension === "genres") return genreValues(entry);
  return decadeValues(entry);
}

function matchesNormalized(entry: MusicDisplayEntry, state: MusicCatalogFilterState | ReadonlyMusicCatalogFilterState) {
  return dimensions.every(dimension => {
    const selected = state[dimension];
    return !selected.length || valuesFor(entry, dimension).some(value => selected.includes(value.key));
  });
}

/** Same-dimension values are ORed; selected dimensions are ANDed. */
export function catalogFilterMatches(
  entry: MusicDisplayEntry,
  state: MusicCatalogFilterState | ReadonlyMusicCatalogFilterState,
): boolean {
  return matchesNormalized(entry, normalizeCatalogFilters(state));
}

/** Build one matcher for a batch so entry traversal normalizes state only once. */
export function createCatalogFilterMatcher(
  state: MusicCatalogFilterState | ReadonlyMusicCatalogFilterState,
): (entry: MusicDisplayEntry) => boolean {
  const normalized = normalizeCatalogFilters(state);
  return entry => matchesNormalized(entry, normalized);
}

function restrictToDimensions(
  state: MusicCatalogFilterState,
  selectedDimensions: readonly CatalogFilterDimension[],
): MusicCatalogFilterState {
  const selected = new Set(selectedDimensions);
  return {
    artists: selected.has("artists") ? [...state.artists] : [],
    genres: selected.has("genres") ? [...state.genres] : [],
    decades: selected.has("decades") ? [...state.decades] : [],
    order: selectedDimensions.filter(dimension => selected.has(dimension) && state[dimension].length),
  };
}

const choiceCollator = new Intl.Collator("zh-CN", { sensitivity: "base", numeric: true });
function compareChoices(dimension: CatalogFilterDimension, left: MusicCatalogFilterChoice, right: MusicCatalogFilterChoice) {
  if (dimension === "decades") {
    if (left.key === unknownKey.decades) return right.key === unknownKey.decades ? 0 : 1;
    if (right.key === unknownKey.decades) return -1;
    return Number(left.key.slice("decade:".length)) - Number(right.key.slice("decade:".length));
  }
  const unknown = unknownKey[dimension];
  if (left.key === unknown) return right.key === unknown ? 0 : 1;
  if (right.key === unknown) return -1;
  return choiceCollator.compare(left.label, right.label) || left.key.localeCompare(right.key);
}

/** Count real display entries after the active dimension's preceding filters. */
export function getCatalogFilterChoices(
  entries: readonly MusicDisplayEntry[],
  state: MusicCatalogFilterState | ReadonlyMusicCatalogFilterState,
  dimension: CatalogFilterDimension,
): MusicCatalogFilterChoice[] {
  const normalized = normalizeCatalogFilters(state);
  const position = normalized.order.indexOf(dimension);
  const prefixDimensions = position >= 0 ? normalized.order.slice(0, position) : normalized.order;
  const prefix = restrictToDimensions(normalized, prefixDimensions);
  const matchesPrefix = createCatalogFilterMatcher(prefix);
  const choices = new Map<string, MusicCatalogFilterChoice>();
  for (const entry of entries) {
    if (!matchesPrefix(entry)) continue;
    for (const value of valuesFor(entry, dimension)) {
      const current = choices.get(value.key);
      if (current) current.count++;
      else choices.set(value.key, { ...value, count: 1 });
    }
  }
  return [...choices.values()].sort((left, right) => compareChoices(dimension, left, right));
}

function sameKeys(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function sameState(left: MusicCatalogFilterState, right: MusicCatalogFilterState) {
  return dimensions.every(dimension => sameKeys(left[dimension], right[dimension])) && sameKeys(left.order, right.order);
}

/** Apply one dimension and prune only downstream selections with no remaining entries. */
export function changeCatalogFilter(
  state: MusicCatalogFilterState | ReadonlyMusicCatalogFilterState,
  dimension: CatalogFilterDimension,
  keys: readonly string[],
  entries: readonly MusicDisplayEntry[],
): { filters: MusicCatalogFilterState; removed: Array<{ dimension: CatalogFilterDimension; key: string }> } {
  const previous = normalizeCatalogFilters(state);
  const next = normalizeCatalogFilters({ ...previous, [dimension]: [...keys] });
  const removed: Array<{ dimension: CatalogFilterDimension; key: string }> = [];
  if (sameState(previous, next)) return { filters: next, removed };

  const changedPosition = next.order.indexOf(dimension);
  const priorDimensionWasActive = previous.order.includes(dimension);
  const changedValues = !sameKeys(previous[dimension], next[dimension]);
  if (!changedValues || !priorDimensionWasActive || changedPosition < 0) return { filters: next, removed };

  const retainedOrder = next.order.slice(0, changedPosition + 1);
  const downstream = next.order.slice(changedPosition + 1);
  for (const downstreamDimension of downstream) {
    const prefix = restrictToDimensions(next, retainedOrder);
    const selectedKeys = next[downstreamDimension];
    const kept = selectedKeys.filter(key => {
      const candidate = normalizeCatalogFilters({
        ...prefix,
        [downstreamDimension]: [key],
        order: [...retainedOrder, downstreamDimension],
      });
      return entries.some(entry => matchesNormalized(entry, candidate));
    });
    for (const key of selectedKeys)
      if (!kept.includes(key)) removed.push({ dimension: downstreamDimension, key });
    next[downstreamDimension] = kept;
    if (kept.length) retainedOrder.push(downstreamDimension);
  }
  next.order = retainedOrder;
  return { filters: normalizeCatalogFilters(next), removed };
}
