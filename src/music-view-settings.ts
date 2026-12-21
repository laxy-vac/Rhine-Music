export type MusicLayout = "shelf" | "array" | "grid";
export type MusicGrouping = "genre" | "artist" | "az" | "decade";
export type MusicSorting = MusicGrouping;
export type MusicGridPageSize = 10 | 36 | 50 | 75 | 100 | 200;

export const musicGridPageSizes = [10, 36, 50, 75, 100, 200] as const;

export type MusicViewSettings = {
  layout: MusicLayout;
  show: "albums" | "tracks";
  group: MusicGrouping;
  sort: MusicSorting;
  gridPageSize: MusicGridPageSize;
};

export type LegacyMusicGrouping = MusicGrouping | "none";
export type LegacyMusicSorting = MusicSorting | "title" | "year" | "added";

export type LegacyCatalogOptions = {
  layout: "array" | "grid" | "future";
  show: MusicViewSettings["show"];
  group: LegacyMusicGrouping;
  sort: LegacyMusicSorting;
};

export const defaultMusicViewSettings: MusicViewSettings = {
  layout: "array",
  show: "albums",
  group: "genre",
  sort: "artist",
  gridPageSize: 36,
};

const layouts = ["shelf", "array", "grid"] as const;
const shows = ["albums", "tracks"] as const;
const groups = ["genre", "artist", "az", "decade"] as const satisfies readonly MusicGrouping[];
const sorts = ["genre", "artist", "az", "decade"] as const satisfies readonly MusicSorting[];
const legacyLayouts = ["array", "grid", "future"] as const;

const objectValue = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};

const isOneOf = <T extends string>(value: unknown, values: readonly T[]): value is T =>
  typeof value === "string" && (values as readonly string[]).includes(value);

const isMusicGridPageSize = (value: unknown): value is MusicGridPageSize =>
  typeof value === "number" && (musicGridPageSizes as readonly number[]).includes(value);

const groupingFromStored = (value: unknown): MusicGrouping | undefined => {
  if (value === "none") return "genre";
  return isOneOf(value, groups) ? value : undefined;
};

const sortingFromStored = (value: unknown): MusicSorting | undefined => {
  if (value === "title" || value === "added") return "az";
  if (value === "year") return "decade";
  return isOneOf(value, sorts) ? value : undefined;
};

/** Available sort controls for a grouping; AZ remains available as the fallback. */
export function availableMusicSorts(group: MusicGrouping): readonly MusicViewSettings["sort"][] {
  return sorts.filter(sort => sort === "az" || sort !== group);
}

const layoutFromLegacy = (value: unknown): MusicLayout | undefined => {
  if (!isOneOf(value, legacyLayouts)) return undefined;
  if (value === "array") return "shelf";
  if (value === "future") return "array";
  return "grid";
};

const layoutToLegacy = (value: MusicLayout): LegacyCatalogOptions["layout"] => {
  if (value === "shelf") return "array";
  if (value === "array") return "future";
  return "grid";
};

export function normalizeMusicViewSettings(value: unknown): MusicViewSettings {
  return migrateMusicViewSettings(value, undefined);
}

export function migrateMusicViewSettings(
  value: unknown,
  legacy: unknown,
  defaultLayout: MusicLayout = "array",
): MusicViewSettings {
  const current = objectValue(value);
  const previous = objectValue(legacy);
  const previousLayout = layoutFromLegacy(previous.layout);
  const group = groupingFromStored(current.group) ?? groupingFromStored(previous.group) ?? defaultMusicViewSettings.group;
  const requestedSort = sortingFromStored(current.sort) ?? sortingFromStored(previous.sort) ?? defaultMusicViewSettings.sort;

  return {
    layout: isOneOf(current.layout, layouts)
      ? current.layout
      : previousLayout ?? defaultLayout,
    show: isOneOf(current.show, shows)
      ? current.show
      : isOneOf(previous.show, shows)
        ? previous.show
        : defaultMusicViewSettings.show,
    group,
    sort: availableMusicSorts(group).includes(requestedSort) ? requestedSort : "az",
    gridPageSize: isMusicGridPageSize(current.gridPageSize)
      ? current.gridPageSize
      : defaultMusicViewSettings.gridPageSize,
  };
}

export function legacyCatalogOptions(view: MusicViewSettings): LegacyCatalogOptions {
  const normalized = normalizeMusicViewSettings(view);
  return {
    layout: layoutToLegacy(normalized.layout),
    show: normalized.show,
    group: normalized.group,
    sort: normalized.sort,
  };
}

export function musicViewFromLegacy(value: LegacyCatalogOptions): MusicViewSettings {
  return migrateMusicViewSettings(undefined, value);
}
