import * as THREE from "three";
import type { ArchiveCell } from "./archive-loop";
import { MUSIC_ARRAY_VIEW as MATRIX, MUSIC_SHELF_VIEW as ARRAY } from "./music-display-layout.ts";
import { deploymentStep as ease } from "./music-shelf-deployment.ts";
import type { GeometryPose } from "./music-layout-transition.ts";

// Positions below are in the common yaw frame relative to the selected case.
// Release the tall rail before either rack or record can move sideways. The
// rack is beyond the frontmost MATRIX record before any feet come back down.
export const RELEASED = .135, CLEAR = .835;
export const PARKED_HEIGHT = MATRIX.floorY + .27;
const TURN_IN = .355, TURN_OUT = .67;
const pitch = MATRIX.rowSpacing;
const lerp = THREE.MathUtils.lerp;

type Rail = {
  x: number; lane: number; phase: number;
  merge: boolean; weave: boolean;
};
// The planner assigns an actual shared rail in its first two passes. Avoid a
// disposable rail allocation for every row of every repeated column.
const pendingRail: Rail = Object.freeze({ x: 0, lane: 0, phase: 0, merge: false, weave: false });

export type FlightTrack = {
  array?: GeometryPose; matrix?: GeometryPose;
  arrayCell: ArchiveCell; matrixCell: ArchiveCell;
  ax: number; az: number; mx: number; mz: number; transfer: number;
  // Extra occurrences start outside the camera slab, not under the floor.
  wing: number; extension: number; tail: number;
  extensionOrigin: number; tailOrigin: number; alignmentZ: number;
  rail: Rail; row: number;
};

export function flightTrack(arrayCell: ArchiveCell, matrixCell: ArchiveCell, array?: GeometryPose, matrix?: GeometryPose, alignmentZ = 0): FlightTrack {
  return { arrayCell, matrixCell, array, matrix, ax: 0, az: 0, mx: 0, mz: 0, transfer: 0,
    wing: 0, extension: 0, tail: 0, extensionOrigin: 0, tailOrigin: 0, alignmentZ,
    rail: pendingRail, row: 0 };
}

/** The empty rack must leave the whole ground footprint at the MATRIX end. */
function groundFront(camera: THREE.PerspectiveCamera, box: THREE.Box3) {
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const edge = new THREE.Box3(), ray = new THREE.Vector3();
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const level of [MATRIX.floorY + box.min.y - ARRAY.floorDrop, 0]) {
    ray.set(x * tan * camera.aspect, y * tan, -1).applyQuaternion(camera.quaternion);
    const distance = ray.y < -1e-8 ? (level - camera.position.y) / ray.y : camera.far;
    edge.expandByPoint(ray.multiplyScalar(distance).add(camera.position));
  }
  return edge.max.z;
}

/** Shift the complete model, not just its center, beyond a *single* frustum
 * plane. At an oblique corner, separate X and Z extrema of a projected slab
 * need not clear either plane. Include the captured pan during alignment. */
function runOut(planes: THREE.Plane[], box: THREE.Box3, x: number, z: number, dx: number, dz: number,
  sign: number, axis: 'x' | 'z', covered = 0) {
  let travel = Infinity;
  for (let i = 0; i < planes.length; i++) {
    const plane = planes[i];
    const n = plane.normal, speed = -sign * n[axis];
    if (speed <= 1e-7) continue;
    const support = n.x * (x + (n.x > 0 ? box.max.x : box.min.x)) + n.y * (PARKED_HEIGHT + (n.y > 0 ? box.max.y : box.min.y))
      + n.z * (z + (n.z > 0 ? box.max.z : box.min.z)) + plane.constant + Math.max(0, n.x * dx + n.z * dz);
    travel = Math.min(travel, (support + .35) / speed);
    // All cases in a wing share its furthest required displacement. A single
    // separating plane proves that the current maximum already covers this row.
    if (travel <= covered) return sign * covered;
  }
  return sign * Math.max(0, travel);
}

/** A railway switch, not a many-body simulation. Each occupied ARRAY shelf
 * keeps its row order. Several shelves can join a single MATRIX column; give
 * them distinct depths *before* merging X. A category wrapping across another
 * column gets a separate tooth of the same depth comb during the crossing.
 * All other columns keep moving continuously, including the two outer wings. */
export class MusicLayoutPath {
  private readonly tracks: FlightTrack[];
  private readonly wingEdges: FlightTrack[] = [];
  private readonly anchorA: THREE.Vector3;
  private readonly anchorM: THREE.Vector3;
  private readonly box: THREE.Box3;
  front = 0;
  private turn = 0;
  private gather = 0;
  private spread = 0;
  private glide = 0;
  private approach = 0;

  constructor(tracks: FlightTrack[], anchorA: THREE.Vector3, anchorM: THREE.Vector3,
    selected: ArchiveCell, box: THREE.Box3) {
    this.tracks = tracks; this.anchorA = anchorA; this.anchorM = anchorM; this.box = box;
    const columns = new Map<number, { rows: FlightTrack[]; resident: boolean }>();
    const rails = new Map<number, Rail>();
    const column = Math.max(ARRAY.columnSpacing, box.max.x - box.min.x + .5);
    let left = 0, right = 0;
    for (const t of tracks) {
      const { lane, row } = t.matrixCell;
      let group = columns.get(lane);
      if (!group) columns.set(lane, group = { rows: [], resident: false });
      group.rows.push(t);
      t.mx = t.matrix ? t.matrix.position.x - anchorM.x : (selected.lane - lane) * MATRIX.columnSpacing;
      t.row = row - selected.row;
      t.mz = t.matrix ? t.matrix.position.z - anchorM.z : -pitch * t.row;
      if (!t.array) continue;
      group.resident = true;
      t.ax = t.array.position.x - anchorA.x; t.az = t.array.position.z - anchorA.z;
      left = Math.min(left, t.ax); right = Math.max(right, t.ax);
      let rail = rails.get(t.arrayCell.lane);
      if (!rail) {
        rail = { x: t.ax, lane, phase: 0, merge: false, weave: false };
        rails.set(t.arrayCell.lane, rail);
      }
      t.rail = rail;
    }

    const channels = [...rails.values()];
    const eastRows = new Set<number>(), westRows = new Set<number>();
    // Extend only the first and last actual rails. Do not stretch a path by
    // the (possibly enormous) number of hidden rows in a logical category.
    for (const [lane, { rows: group, resident }] of [...columns].sort(([a], [b]) => Math.abs(a - selected.lane) - Math.abs(b - selected.lane))) {
      // Only columns with an ARRAY endpoint need an ordered merge. An entire
      // repeated MATRIX column travels together and has no depth joins.
      let first = -1, last = -1, firstM = -1, lastM = -1;
      if (resident) {
        group.sort((a, b) => a.row - b.row);
        first = group.findIndex(t => !!t.array); firstM = group.findIndex(t => !!t.matrix);
        last = lastM = group.length - 1;
        while (last >= 0 && !group[last].array) last--;
        while (lastM >= 0 && !group[lastM].matrix) lastM--;
      }
      let wing: Rail | undefined;
      for (let i = 0; i < group.length; i++) {
        const t = group[i];
        if (!t.matrix && (i < firstM || i > lastM)) {
          const before = i < firstM, end = before ? firstM : lastM;
          t.row = (group[end]?.row ?? 0) + i - end;
          t.mz = -pitch * t.row;
          t.tail = before ? 1 : -1;
          t.tailOrigin = anchorM.z + (group[end]?.mz ?? 0) + t.tail * pitch;
        }
        if (t.array) continue;
        if (first >= 0 && (i < first || i > last)) {
          const end = i < first ? first : last, host = group[end];
          t.rail = host.rail; t.ax = host.ax; t.az = host.az + (end - i) * pitch; t.alignmentZ = host.alignmentZ;
          t.extension = i < first ? 1 : -1;
          t.extensionOrigin = anchorA.z + host.az + t.extension * pitch;
        } else {
          // Entirely new columns (or a gap left by a returning occurrence)
          // enter on their own rail, with no passage through an occupied row.
          t.wing = lane < selected.lane ? 1 : -1;
          if (!wing) {
            const x = t.wing > 0 ? (right += column) : (left -= column);
            wing = { x, lane, phase: 0, merge: false, weave: false };
            channels.push(wing);
          }
          t.rail = wing; t.ax = wing.x; t.az = t.mz;
          // Rails are assigned inside-out on each side. At a given depth,
          // moving farther along that side can only reduce a separating
          // plane's support in runOut(). Keep the nearest row per depth;
          // ragged columns and displaced rows contribute their own samples.
          const rows = t.wing < 0 ? westRows : eastRows;
          if (!rows.has(t.az)) { rows.add(t.az); this.wingEdges.push(t); }
        }
      }
    }

    // A monotone run of rails has a separating X axis at both ends, hence
    // throughout a shared interpolation. Color only strict order inversions.
    channels.sort((a, b) => b.x - a.x);
    const weave = new Set<number>();
    let phases = 1;
    for (let i = 0; i < channels.length; i++) for (let j = 0; j < i; j++) {
      const a = channels[j], b = channels[i];
      if (a.lane === b.lane) a.merge = b.merge = true;
      if (a.lane <= b.lane) continue;
      weave.add(a.lane); weave.add(b.lane);
      b.phase = Math.max(b.phase, a.phase + 1);
      phases = Math.max(phases, b.phase + 1);
    }
    if (!weave.size) return;
    const step = box.max.z - box.min.z + .075; // includes pitch and face print
    const stride = Math.max(pitch, phases * step);
    const focusPhase = tracks.find(t => t.matrixCell.lane === selected.lane && t.row === 0)?.rail.phase ?? 0;
    for (const rail of channels) rail.weave = weave.has(rail.lane);
    for (const t of tracks) if (t.rail.weave) t.transfer = -t.row * stride + (focusPhase - t.rail.phase) * step;
  }

  /** The source camera is available on bind; the other is captured once, on
   * the warm frame. Moving a complete run by a common offset preserves gaps. */
  setCamera(array: boolean, camera: THREE.PerspectiveCamera, dx = 0, dz = 0, projected = false) {
    if (!projected) { camera.updateProjectionMatrix(); camera.updateMatrixWorld(); }
    const { planes } = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4()
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    if (!array) {
      this.front = groundFront(camera, this.box);
      for (const t of this.tracks) {
        if (t.tail) t.tail = runOut(planes, this.box, this.anchorM.x + t.mx, t.tailOrigin, dx, dz, t.tail, 'z');
        this.front = Math.max(this.front, this.anchorM.z + t.mz + t.tail + this.box.max.z + Math.max(0, dz));
      }
      return;
    }
    let west = 0, east = 0;
    for (const t of this.wingEdges) {
      const travel = runOut(planes, this.box, this.anchorA.x + t.ax, this.anchorA.z + t.az, dx, 0, t.wing, 'x', t.wing < 0 ? -west : east);
      if (t.wing < 0) west = travel; else east = travel;
    }
    for (const t of this.tracks) {
      if (t.wing) t.wing = t.wing < 0 ? west : east;
      if (t.extension) t.extension = runOut(planes, this.box, this.anchorA.x + t.ax, t.extensionOrigin, dx, t.alignmentZ, t.extension, 'z');
    }
  }

  sample(q: number) {
    this.turn = ease(q, TURN_IN, TURN_OUT);
    this.gather = ease(q, .015, TURN_IN);
    this.spread = ease(q, TURN_OUT, CLEAR);
    this.glide = ease(q, .035, CLEAR);
    this.approach = ease(q, RELEASED, CLEAR);
  }

  place(t: FlightTrack, position: THREE.Vector3, pivot: THREE.Vector3) {
    const { weave, merge } = t.rail;
    const advance = weave ? this.gather : this.glide;
    position.x = pivot.x + lerp(t.ax, t.mx, this.turn) + t.wing * (1 - (weave ? this.gather : this.approach));
    const depth = weave ? lerp(lerp(t.az, t.transfer, this.gather), t.mz, this.spread)
      : lerp(t.az, t.mz, merge ? this.gather : this.glide);
    position.z = pivot.z + depth + t.extension * (1 - advance) + t.tail * (weave ? this.spread : this.glide);
  }
}
