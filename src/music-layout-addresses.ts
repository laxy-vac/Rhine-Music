import type { ArchiveCell } from "./archive-loop";
import { nearestOccurrence } from "./archive-loop";
import type { CanonicalSlot } from "./music-layout-transition";

type Column = { first: number; last: number; count: number };
// Scene catalogs are immutable snapshots, replaced on catalog-version changes.
const columnCache = new WeakMap<ReadonlyMap<string, CanonicalSlot>, Map<number, Column>>();

/** Match each real entry across finite ARRAY shelves and complete MATRIX categories. */
export function musicLayoutAddresses(catalog: ReadonlyMap<string, CanonicalSlot>, arraySelection: ArchiveCell,
  matrixSelection: ArchiveCell, matrixCells: readonly ArchiveCell[], matrixCatalog = catalog) {
  const laneOffset = matrixSelection.lane - arraySelection.lane;
  const selectedOffset = matrixSelection.row - arraySelection.row;
  let columns = columnCache.get(matrixCatalog);
  if (!columns) {
    columns = new Map<number, Column>();
    for (const slot of matrixCatalog.values()) {
      const column = columns.get(slot.lane) ?? { first: slot.row, last: slot.row, count: 0 };
      column.first = Math.min(column.first, slot.row); column.last = Math.max(column.last, slot.row); column.count++;
      columns.set(slot.lane, column);
    }
    columnCache.set(matrixCatalog, columns);
  }
  const windows = new Map<number, { first: number; last: number }>();
  for (const cell of matrixCells) if (cell.foobarEntryKey) {
    const window = windows.get(cell.lane) ?? { first: cell.row, last: cell.row };
    window.first = Math.min(window.first, cell.row); window.last = Math.max(window.last, cell.row); windows.set(cell.lane, window);
  }
  const categoryOffsets = new Map<number, number>();
  const categoryLanes = new Map<number, number>();
  const matrixLaneCount = Math.max(1, columns.size);
  let arrayLaneCount = 1;
  for (const slot of catalog.values()) arrayLaneCount = Math.max(arrayLaneCount, slot.lane + 1);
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
  const rowOffsets = new Map<number, number>();
  for (const [key, slot] of catalog) {
    const matrixSlot = matrixCatalog.get(key);
    if (matrixSlot) rowOffsets.set(slot.lane, categoryOffsets.get(matrixSlot.lane) ?? 0);
  }
  return {
    laneOffset, rowOffsets,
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
