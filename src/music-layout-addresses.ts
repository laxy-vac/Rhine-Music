import type { ArchiveCell } from "./archive-loop";
import { nearestOccurrence } from "./archive-loop";
import type { CanonicalSlot } from "./music-layout-transition";

type Column = { first: number; last: number; count: number; key: string };
type Catalog = ReadonlyMap<string, CanonicalSlot>;
// A finite continuation shelf never spans categories. Index it by a single
// representative key so the flight only needs the lanes, not all tracks.
const columnCache = new WeakMap<Catalog, Map<number, Column>>();
export function rememberLayoutColumns(catalog: Catalog, shelves: readonly { entryKeys: readonly string[] }[], first: number) {
  const columns = new Map<number, Column>();
  shelves.forEach(({entryKeys}, lane) => {
    if (entryKeys.length) columns.set(lane, { first, last: first + entryKeys.length - 1, count: entryKeys.length, key: entryKeys[0] });
  });
  columnCache.set(catalog, columns);
}

function columnsOf(catalog: Catalog) {
  let columns = columnCache.get(catalog);
  if (!columns) {
    // Adapters may also supply a plain immutable address map.
    columns = new Map<number, Column>();
    for (const [key, slot] of catalog) {
      const column = columns.get(slot.lane) ?? { first: slot.row, last: slot.row, count: 0, key };
      column.first = Math.min(column.first, slot.row); column.last = Math.max(column.last, slot.row); column.count++;
      columns.set(slot.lane, column);
    }
    columnCache.set(catalog, columns);
  }
  return columns;
}

/** Match each real entry across finite ARRAY shelves and complete MATRIX categories. */
export function musicLayoutAddresses(catalog: ReadonlyMap<string, CanonicalSlot>, arraySelection: ArchiveCell,
  matrixSelection: ArchiveCell, matrixCells: readonly ArchiveCell[], matrixCatalog = catalog) {
  const laneOffset = matrixSelection.lane - arraySelection.lane;
  const selectedOffset = matrixSelection.row - arraySelection.row;
  const columns = columnsOf(matrixCatalog);
  const windows = new Map<number, { first: number; last: number }>();
  for (const cell of matrixCells) if (cell.foobarEntryKey) {
    const window = windows.get(cell.lane) ?? { first: cell.row, last: cell.row };
    window.first = Math.min(window.first, cell.row); window.last = Math.max(window.last, cell.row); windows.set(cell.lane, window);
  }
  const categoryOffsets = new Map<number, number>();
  const categoryLanes = new Map<number, number>();
  const matrixLaneCount = Math.max(1, columns.size);
  let arrayLaneCount = 1;
  for (const lane of columnsOf(catalog).keys()) arrayLaneCount = Math.max(arrayLaneCount, lane + 1);
  const selectedSlot = matrixCatalog.get(matrixSelection.foobarEntryKey ?? "");
  for (const [lane, column] of columns) {
    const occurrence = lane === selectedSlot?.lane ? matrixSelection.lane
      : nearestOccurrence(lane, matrixSelection.lane, matrixLaneCount);
    categoryLanes.set(lane, occurrence);
    const period = column.count, window = windows.get(occurrence);
    let cycle = Math.round((matrixSelection.row - (column.first + column.last) / 2) / period);
    if (lane === selectedSlot?.lane) {
      categoryOffsets.set(lane, matrixSelection.row - selectedSlot.row); continue;
    }
    if (window) {
      // Small categories repeat only inside the existing visible instance pool.
      const low = Math.ceil((window.first + 1 - column.first) / period);
      const high = Math.floor((window.last - 1 - column.last) / period);
      if (low <= high) cycle = Math.max(low, Math.min(high, cycle));
    }
    categoryOffsets.set(lane, cycle * period);
  }
  // Only the diagnostics snapshot enumerates offsets for *every* continuation
  // shelf. Actual occurrences below use their category's offset directly.
  let rowOffsets: Map<number, number> | undefined;
  return {
    laneOffset,
    get rowOffsets() {
      if (!rowOffsets) {
        rowOffsets = new Map<number, number>();
        for (const [lane, { key }] of columnsOf(catalog)) {
          const matrixSlot = matrixCatalog.get(key);
          if (matrixSlot) rowOffsets.set(lane, categoryOffsets.get(matrixSlot.lane) ?? 0);
        }
      }
      return rowOffsets;
    },
    toArray: (cell: ArchiveCell): ArchiveCell => {
      const key = cell.foobarEntryKey ?? "", arraySlot = catalog.get(key), matrixSlot = matrixCatalog.get(key);
      if (!arraySlot || !matrixSlot) return { ...cell, lane: cell.lane - laneOffset, row: cell.row - selectedOffset };
      const occurrence = categoryLanes.get(matrixSlot.lane) ?? matrixSlot.lane;
      return { ...cell, lane: arraySlot.lane + (cell.lane - occurrence) / matrixLaneCount * arrayLaneCount,
        row: arraySlot.row + cell.row - matrixSlot.row - (categoryOffsets.get(matrixSlot.lane) ?? 0) };
    },
    toMatrix: (cell: ArchiveCell): ArchiveCell => {
      const key = cell.foobarEntryKey ?? "", arraySlot = catalog.get(key), matrixSlot = matrixCatalog.get(key);
      if (!arraySlot || !matrixSlot) return { ...cell, lane: cell.lane + laneOffset, row: cell.row + selectedOffset };
      const occurrence = categoryLanes.get(matrixSlot.lane) ?? matrixSlot.lane;
      return { ...cell, lane: occurrence + (cell.lane - arraySlot.lane) / arrayLaneCount * matrixLaneCount,
        row: matrixSlot.row + cell.row - arraySlot.row + (categoryOffsets.get(matrixSlot.lane) ?? 0) };
    },
  };
}
