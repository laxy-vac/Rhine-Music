import type { ArchiveCell } from "./archive-loop";
import { nearestOccurrence } from "./archive-loop";
import type { CanonicalSlot } from "./music-layout-transition";

type Column = { first: number; last: number; count: number; key: string };
type Catalog = ReadonlyMap<string, CanonicalSlot>;
// A finite continuation shelf never spans categories. Index it by a single
// representative key so the flight only needs the lanes, not all tracks.
const columnCache = new WeakMap<Catalog, { columns: Map<number, Column>; span: number }>();
export function rememberLayoutColumns(catalog: Catalog, shelves: readonly { entryKeys: readonly string[] }[], first: number) {
  const columns = new Map<number, Column>();
  let span = 1;
  shelves.forEach(({entryKeys}, lane) => {
    if (!entryKeys.length) return;
    columns.set(lane, { first, last: first + entryKeys.length - 1, count: entryKeys.length, key: entryKeys[0] });
    span = lane + 1;
  });
  columnCache.set(catalog, { columns, span });
}

function columnsOf(catalog: Catalog) {
  const cached = columnCache.get(catalog);
  if (cached) return cached;
  // Adapters may also supply a plain immutable address map.
  const columns = new Map<number, Column>();
  let span = 1;
  for (const [key, slot] of catalog) {
    const column = columns.get(slot.lane) ?? { first: slot.row, last: slot.row, count: 0, key };
    column.first = Math.min(column.first, slot.row); column.last = Math.max(column.last, slot.row); column.count++;
    columns.set(slot.lane, column);
    span = Math.max(span, slot.lane + 1);
  }
  const index = { columns, span };
  columnCache.set(catalog, index);
  return index;
}

/** Match each real entry across finite ARRAY shelves and complete MATRIX categories. */
export function musicLayoutAddresses(catalog: ReadonlyMap<string, CanonicalSlot>, arraySelection: ArchiveCell,
  matrixSelection: ArchiveCell, matrixCells: readonly ArchiveCell[], matrixCatalog = catalog) {
  const { lane: originLane, row: originRow } = matrixSelection;
  const laneOffset = originLane - arraySelection.lane;
  const selectedOffset = originRow - arraySelection.row;
  const { columns } = columnsOf(matrixCatalog);
  const { columns: shelves, span: arrayLaneCount } = columnsOf(catalog);
  const windows = new Map<number, { first: number; last: number }>();
  for (const cell of matrixCells) if (cell.foobarEntryKey) {
    const window = windows.get(cell.lane);
    if (window) { window.first = Math.min(window.first, cell.row); window.last = Math.max(window.last, cell.row); }
    else windows.set(cell.lane, { first: cell.row, last: cell.row });
  }
  const categories = new Map<number, { lane: number; offset: number }>();
  const matrixLaneCount = Math.max(1, columns.size);
  const selectedSlot = matrixCatalog.get(matrixSelection.foobarEntryKey ?? "");
  // A window contains only a few categories, even when the library has many
  // thousands of artist lanes. Project a category on its first actual use.
  const category = (lane: number) => {
    const cached = categories.get(lane);
    if (cached) return cached;
    const column = columns.get(lane);
    if (!column) return { lane, offset: 0 };
    const occurrence = lane === selectedSlot?.lane ? originLane : nearestOccurrence(lane, originLane, matrixLaneCount);
    const period = column.count, window = windows.get(occurrence);
    let cycle = Math.round((originRow - (column.first + column.last) / 2) / period);
    if (window && lane !== selectedSlot?.lane) {
      // Small categories repeat only inside the existing visible instance pool.
      const low = Math.ceil((window.first + 1 - column.first) / period);
      const high = Math.floor((window.last - 1 - column.last) / period);
      if (low <= high) cycle = Math.max(low, Math.min(high, cycle));
    }
    const result = { lane: occurrence, offset: lane === selectedSlot?.lane ? originRow - selectedSlot.row : cycle * period };
    categories.set(lane, result);
    return result;
  };
  // Only the diagnostics snapshot enumerates offsets for *every* continuation
  // shelf. Actual occurrences below use their category's offset directly.
  let rowOffsets: Map<number, number> | undefined;
  return {
    laneOffset,
    get rowOffsets() {
      if (!rowOffsets) {
        rowOffsets = new Map<number, number>();
        for (const [lane, { key }] of shelves) {
          const matrixSlot = matrixCatalog.get(key);
          if (matrixSlot) rowOffsets.set(lane, category(matrixSlot.lane).offset);
        }
      }
      return rowOffsets;
    },
    toArray: (cell: ArchiveCell): ArchiveCell => {
      const key = cell.foobarEntryKey ?? "", arraySlot = catalog.get(key), matrixSlot = matrixCatalog.get(key);
      if (!arraySlot || !matrixSlot) return { ...cell, lane: cell.lane - laneOffset, row: cell.row - selectedOffset };
      const { lane: occurrence, offset } = category(matrixSlot.lane);
      return { ...cell, lane: arraySlot.lane + (cell.lane - occurrence) / matrixLaneCount * arrayLaneCount,
        row: arraySlot.row + cell.row - matrixSlot.row - offset };
    },
    toMatrix: (cell: ArchiveCell): ArchiveCell => {
      const key = cell.foobarEntryKey ?? "", arraySlot = catalog.get(key), matrixSlot = matrixCatalog.get(key);
      if (!arraySlot || !matrixSlot) return { ...cell, lane: cell.lane + laneOffset, row: cell.row + selectedOffset };
      const { lane: occurrence, offset } = category(matrixSlot.lane);
      return { ...cell, lane: occurrence + (cell.lane - arraySlot.lane) / arrayLaneCount * matrixLaneCount,
        row: matrixSlot.row + cell.row - arraySlot.row + offset };
    },
  };
}
