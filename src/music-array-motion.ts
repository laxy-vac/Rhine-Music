import { damp, type Spring } from "./motion.ts";
import type { ArchiveCell } from "./archive-loop";
import type { WaveQuality } from "./quality-motion";
import { MUSIC_SHELF_VIEW } from "./music-display-layout.ts";

/** Columns ahead of the active shelf fade away; later shelves recede into the page. */
export function arrayLaneAppearance(lane: number, focus: number) {
  const pos = lane - focus;
  const clamp = (value: number, max = 1) => Math.max(0, Math.min(max, value));
  return {
    alpha: clamp(1 + pos) * clamp((4 - pos) / .8),
    tint: Math.round(clamp(.38 * clamp(pos) + .14 * Math.max(0, pos), .8) * 10) / 10,
  };
}

export const ARRAY_SELECTED_EXTRA_LIFT = 1.35;
// Keep the original caseTargets centre lift while varying the sampled footprint.
export const ARRAY_SELECTED_BELL_LIFT = .748;
export const ARRAY_HOVER_LIFT = .5;
const NEIGHBOR_RADII: Record<WaveQuality, number> = { off: 0, basic: 1, reduced: 2, full: 4 };

/** ARRAY samples one compact rise; the level changes its width, not its peak. */
export function arrayNeighborLift(distance: number, level: WaveQuality = "full") {
  if (!Number.isFinite(distance)) return 0;
  const radius = NEIGHBOR_RADII[level], offset = Math.abs(distance);
  if (offset > radius) return 0;
  return ARRAY_SELECTED_BELL_LIFT * (1 + Math.cos(Math.PI * offset / (radius + 1))) / 2;
}

/** The reference hover is a separate, softer Gaussian over nearby shelf slots. */
export function arrayHoverLift(distance: number) {
  return Number.isFinite(distance) ? ARRAY_HOVER_LIFT * Math.exp(-distance * distance / 2.2) : 0;
}

export type ArrayMotionCell = { key: string; lane: number; row: number };
type CaseSpring = Spring & ArrayMotionCell & { frame: number };
type ReturningCases = readonly { cell: ArchiveCell }[];

/** Independent selection and hover rises, followed by per-case damped springs. */
export class MusicArrayCaseMotion {
  private readonly heights = new Map<string, CaseSpring>();
  private readonly cells = new Map<number, Map<number, CaseSpring>>();
  private frame = 0;

  /** Read the already resolved display pool, followed by the selected and
   * returning cases. No projection of every live cell into a new object. */
  stepScene(cells: readonly ArchiveCell[], selected: ArchiveCell, returning: ReturningCases,
    level: WaveQuality, hoveredKey: string | undefined, dt: number, reduced: boolean) {
    this.step(cells, selected.foobarEntryKey ?? "", selected.lane, selected.row, level, hoveredKey, dt, reduced, selected, returning);
  }

  private unbind(state: CaseSpring) {
    const rows = this.cells.get(state.lane);
    if (rows?.get(state.row) !== state) return; // another key already owns this address
    rows.delete(state.row);
    if (!rows.size) this.cells.delete(state.lane);
  }

  step(cells: readonly (ArrayMotionCell | ArchiveCell)[], selectedKey: string, selectedLane: number, selectedRow: number,
    level: WaveQuality, hoveredKey: string | undefined, dt: number, reduced: boolean,
    selected?: ArchiveCell, returning?: ReturningCases) {
    if (!Number.isFinite(dt) || dt < 0) return;
    const n = cells.length, count = n + (selected ? 1 + (returning?.length ?? 0) : 0);
    let hovered: ArchiveCell | undefined;
    if (hoveredKey) for (let i = 0; i < count; i++) {
      const cell = i < n ? cells[i] : i === n ? selected! : returning![i - n - 1].cell;
      if (cell.lane === selectedLane && ("key" in cell ? cell.key : cell.foobarEntryKey) === hoveredKey) {
        hovered = cell; break;
      }
    }
    const frame = ++this.frame;
    // The same physical rows usually survive many frames. Rebind only when
    // the key or address changes; a returning duplicate still steps just once.
    let present = 0;
    for (let i = 0; i < count; i++) {
      const cell = i < n ? cells[i] : i === n ? selected! : returning![i - n - 1].cell;
      const key = "key" in cell ? cell.key : cell.foobarEntryKey || undefined;
      if (key === undefined) continue;
      const { lane, row } = cell, bound = this.cells.get(lane)?.get(row);
      let state = bound?.key === key ? bound : this.heights.get(key);
      if (state?.frame === frame) continue;
      present++;
      const active = lane === selectedLane;
      const target = active ? (key === selectedKey ? ARRAY_SELECTED_BELL_LIFT : arrayNeighborLift(row - selectedRow, level)) +
        (hovered ? arrayHoverLift(row - hovered.row) : 0) : 0;
      if (!state) {
        state = { key, lane, row, value: target, velocity: 0, frame };
        this.heights.set(key, state);
      } else if (state !== bound) this.unbind(state);
      if (state !== bound) {
        let rows = this.cells.get(lane);
        if (!rows) this.cells.set(lane, rows = new Map());
        rows.set(row, state); state.lane = lane; state.row = row;
      }
      state.frame = frame;
      if (reduced) { state.value = target; state.velocity = 0; }
      else if (state.value !== target || state.velocity !== 0) damp(state, target, active ? 13 : 7, dt);
    }
    if (present < this.heights.size) for (const state of this.heights.values()) if (state.frame !== frame) {
      this.unbind(state);
      this.heights.delete(state.key);
    }
  }

  sample(lane: number, row: number) {
    const slots = this.cells.get(lane);
    if (!slots) return 0;
    const first = Math.floor(row), last = Math.ceil(row);
    const start = Math.max(0, slots.get(first)?.value ?? 0);
    return first === last ? start : start * (last - row) + Math.max(0, slots.get(last)?.value ?? 0) * (row - first);
  }

  clear() {
    this.heights.clear(); this.cells.clear();
  }
}

/** Each physical rack owns its slot position; only the active rack advances. */
export class MusicArrayMotion {
  private readonly firstRow: number;
  private keys: readonly string[] = [];
  private rows = new Map<string, Spring>();
  private activeKey: string | undefined;

  constructor(firstRow: number) {
    this.firstRow = Number.isFinite(firstRow) ? firstRow : 12;
  }

  bind(keys: readonly string[], lane: number, row: number, snap = false, visibleSlots = 6) {
    this.keys = [...keys];
    const present = new Set(keys);
    for (const key of this.rows.keys()) if (!present.has(key)) this.rows.delete(key);
    const state = this.activate(lane);
    if (state && snap && Number.isFinite(row)) {
      state.value = this.targetRow(row, visibleSlots);
      state.velocity = 0;
    }
  }

  private activate(lane: number) {
    const key = this.keys[lane];
    if (this.activeKey !== key) {
      const previous = this.activeKey === undefined ? undefined : this.rows.get(this.activeKey);
      if (previous) previous.velocity = 0;
      this.activeKey = key;
    }
    if (key === undefined) return undefined;
    let state = this.rows.get(key);
    if (!state) {
      state = { value: this.firstRow, velocity: 0 };
      this.rows.set(key, state);
    }
    return state;
  }

  targetRow(row: number, visibleSlots = 6) {
    const visible = Number.isFinite(visibleSlots) ? Math.max(6, Math.min(MUSIC_SHELF_VIEW.slots, visibleSlots)) : 6;
    return this.firstRow + Math.max(0, Math.min(MUSIC_SHELF_VIEW.slots - visible,
      row - this.firstRow - MUSIC_SHELF_VIEW.previewSlot));
  }

  step(lane: number, row: number, rate: number, dt: number, reduced: boolean, visibleSlots = 6) {
    if (![row, rate, dt].every(Number.isFinite) || rate <= 0 || dt < 0) return;
    const state = this.activate(lane);
    if (!state) return;
    const target = this.targetRow(row, visibleSlots);
    if (reduced) { state.value = target; state.velocity = 0; }
    else damp(state, target, rate, dt);
  }

  row(lane: number) { return this.rows.get(this.keys[lane])?.value ?? this.firstRow; }
  velocity(lane: number) { return this.rows.get(this.keys[lane])?.velocity ?? 0; }

  rail(lane: number, spacing: number, centerRow: number, inspectionZ: number) {
    return inspectionZ - (this.row(lane) - centerRow) * spacing;
  }
}
