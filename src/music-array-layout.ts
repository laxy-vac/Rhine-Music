import type { ArchiveCell, ArchiveNavigation } from "./archive-loop";
import { nearestOccurrence, visibleCell, wrap } from "./archive-loop";
import { getMusicEntryByKey, getMusicFocusedEntry, type MusicDisplayEntry } from "./music-catalog";
import { getMusicEntryLocation, getMusicCatalogShelves } from "./music-catalog-shelves";
import { MUSIC_ARRAY_VIEW, MUSIC_SHELF_VIEW } from "./music-display-layout";

const ARRAY_ROW_SLOTS = MUSIC_SHELF_VIEW.slots;

function directionalOccurrence(value: number, current: number, direction: number, period: number) {
  const sign = Math.sign(direction);
  if (!sign) return nearestOccurrence(value, current, period);
  // A ruler gesture can cross several full cycles in one event. Preserve that
  // displacement only when it actually resolves to the requested entry.
  const candidate = current + direction;
  if (Number.isSafeInteger(candidate) && (candidate - value) % period === 0) return candidate;
  const cycles = (current - value) / period;
  return value + (sign > 0 ? Math.floor(cycles) + 1 : Math.ceil(cycles) - 1) * period;
}

/** Logical categories repeat through the finite visible pool without duplicating the catalog. */
export function musicArrayEntry(cell: ArchiveCell): MusicDisplayEntry | undefined {
  if (!Number.isInteger(cell.lane) || !Number.isInteger(cell.row)) return undefined;
  const shelves = getMusicCatalogShelves("array");
  const shelf = shelves[wrap(cell.lane, shelves.length)];
  if (!shelf?.entryKeys.length) return undefined;
  const key = shelf.entryKeys[wrap(cell.row - MUSIC_ARRAY_VIEW.firstRow, shelf.entryKeys.length)];
  return key === undefined ? undefined : getMusicEntryByKey(key);
}

export function musicArrayCell(cell: ArchiveCell): ArchiveCell {
  const entry = musicArrayEntry(cell);
  return { lane: cell.lane, row: cell.row,
    ...(entry ? { foobarEntryKey: entry.key, foobarTrackId: entry.trackId } : {}) };
}

/** Only for an already bound, unchanged MATRIX catalog and pool shape. The
 * physical window wraps each axis independently, even when the entry periods
 * differ by category. Visit the union in the original pool order, once. */
export function rebindMusicMatrix(cells: readonly ArchiveCell[], center: ArchiveCell, rows: number,
  bind: (index: number, cell: ArchiveCell) => void) {
  if (!cells.length || !Number.isInteger(rows) || rows <= 0 || cells.length % rows !== 0) return;
  const changed: number[] = [];
  for (let row = 0; row < rows; row++) {
    if (cells[row].row !== visibleCell(row, center, rows).row) changed.push(row);
  }
  for (let base = 0; base < cells.length; base += rows) {
    const wrapped = cells[base].lane !== visibleCell(base, center, rows).lane;
    const count = wrapped ? rows : changed.length;
    for (let i = 0; i < count; i++) {
      const index = base + (wrapped ? i : changed[i]);
      bind(index, musicArrayCell(visibleCell(index, center, rows)));
    }
  }
}

/** Keep the physical lane and nearest integer row while resolving its repeated entry. */
export function musicArraySnapCell(cell: ArchiveCell): ArchiveCell {
  const shelves = getMusicCatalogShelves("array");
  if (!Number.isInteger(cell.lane) || !Number.isFinite(cell.row) || !shelves.length)
    return { lane: cell.lane, row: cell.row };

  const shelf = shelves[wrap(cell.lane, shelves.length)];
  if (!shelf?.entryKeys.length) return { lane: cell.lane, row: cell.row };
  return musicArrayCell({ lane: cell.lane, row: Math.round(cell.row) });
}

export function musicArraySelectionCell(index: number, current: ArchiveCell, navigation?: ArchiveNavigation): ArchiveCell {
  const requested = navigation && "cell" in navigation ? navigation.cell : undefined;
  const candidate = requested?.foobarEntryKey ? getMusicEntryByKey(requested.foobarEntryKey) : getMusicFocusedEntry(index);
  const entry = candidate?.recordIndex === index ? candidate : undefined;
  const location = entry && getMusicEntryLocation(entry.key, "array");
  if (!entry || !location) return { lane: 0, row: MUSIC_ARRAY_VIEW.firstRow };
  if (requested && musicArrayEntry(requested)?.key === entry.key) return musicArrayCell(requested);
  const shelves = getMusicCatalogShelves("array");
  const period = shelves[location.shelf]?.entryKeys.length || ARRAY_ROW_SLOTS;
  const targetRow = navigation && "axis" in navigation && navigation.axis === "row"
    ? directionalOccurrence(location.slot + MUSIC_ARRAY_VIEW.firstRow, current.row, navigation.direction, period)
    : nearestOccurrence(location.slot + MUSIC_ARRAY_VIEW.firstRow, current.row, period);
  return musicArrayCell({
    lane: navigation && "axis" in navigation && navigation.axis === "lane"
      ? directionalOccurrence(location.shelf, current.lane, navigation.direction, shelves.length)
      : nearestOccurrence(location.shelf, current.lane, shelves.length),
    row: targetRow,
  });
}
