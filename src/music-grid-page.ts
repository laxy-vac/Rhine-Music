import { musicApplication } from "./music-application-state";
import { getMusicCatalogShelves, getMusicLayoutSlots } from "./music-catalog-shelves";
import { musicGridPageSizes, type MusicGridPageSize } from "./music-view-settings";

function pageRange(total: number, size: number, page: number) {
  const pageSize = musicGridPageSizes.includes(size as MusicGridPageSize) ? size : 36;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const pageIndex = Math.max(0, Math.min(pageCount - 1, Number.isFinite(page) ? Math.floor(page) : 0));
  const start = pageIndex * pageSize;
  const end = Math.min(total, start + pageSize);
  return { pageIndex, pageSize, pageCount, total, start, end };
}

/** Page a caller-supplied entry sequence without changing its groups or selection. */
export function paginateMusicGridGroups<T extends { entryKeys: string[] }>(
  groups: readonly T[], size: number, page: number,
) {
  const range = pageRange(groups.reduce((count, group) => count + group.entryKeys.length, 0), size, page);
  const { start, end } = range;
  let offset = 0;
  const visibleGroups = groups.flatMap((group, index) => {
    const groupStart = offset;
    offset += group.entryKeys.length;
    const entryKeys = group.entryKeys.slice(Math.max(0, start - groupStart), Math.max(0, end - groupStart));
    return entryKeys.length ? [{ group, index, entryKeys }] : [];
  });
  return { ...range, groups: visibleGroups };
}

/** MATRIX has one lane per logical group in GRID order. Search its existing
 * addresses instead of copying every entry key each time a page is requested. */
export function getMusicGridPage(page = musicApplication.gridPage) {
  const shelves = getMusicCatalogShelves("array");
  const slots = getMusicLayoutSlots("array");
  const range = pageRange(slots.size, musicApplication.view.gridPageSize, page);
  const firstOrder = (index: number) => slots.get(shelves[index].entryKeys[0])!.order;
  let low = 0, high = shelves.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (firstOrder(middle) <= range.start) low = middle + 1;
    else high = middle;
  }
  const groups = [];
  for (let index = Math.max(0, low - 1); index < shelves.length; index++) {
    const offset = firstOrder(index);
    if (offset >= range.end) break;
    const { groupKey: key, name, entryKeys } = shelves[index];
    groups.push({ group: { key, name, entryKeys }, index,
      entryKeys: entryKeys.slice(Math.max(0, range.start - offset), range.end - offset) });
  }
  return { ...range, groups };
}

/** Keyboard or external selection reveals its page; manual paging keeps selection. */
export function revealMusicGridEntry(key: string) {
  const slot = getMusicLayoutSlots("array").get(key);
  if (slot) musicApplication.setGridPage(Math.floor(slot.order / musicApplication.view.gridPageSize));
}
