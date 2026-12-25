import * as THREE from "three";
import type { ArchiveCell } from "./archive-loop";
import { MUSIC_ARRAY_VIEW } from "./music-display-layout.ts";
import { deploymentStep as ease, shelfAssemblySlot, type ShelfSlotFrame } from "./music-shelf-deployment.ts";

export type GeometryPose = { position: THREE.Vector3; rotation: THREE.Quaternion; scale: THREE.Vector3 };
export type CanonicalSlot = { lane: number; row: number; order: number };
export type LayoutSample = { cell: ArchiveCell; matrix: THREE.Matrix4; restMatrix?: THREE.Matrix4; alpha: number; tint: number };
export const musicGeometryPose = (matrix: THREE.Matrix4): GeometryPose => {
  const value = { position: new THREE.Vector3(), rotation: new THREE.Quaternion(), scale: new THREE.Vector3() };
  const e = matrix.elements;
  // Each diagonal entry bounds its column length below. Ordinary records can
  // go straight to Three's exact decomposition, without computing scales twice.
  // Keep the original guard for collapsed slots, near-right angles and custom
  // or non-finite matrices; Three otherwise returns unit scale on zero det.
  if (!(Math.abs(e[0] * e[5] * e[10]) > 1e-9 && Number.isFinite(e[1] + e[2] + e[4] + e[6] + e[8] + e[9]))) {
    value.scale.set(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]));
    if (!(value.scale.x * value.scale.y * value.scale.z > 1e-12)) {
      value.position.setFromMatrixPosition(matrix);
      return value;
    }
  }
  matrix.decompose(value.position, value.rotation, value.scale);
  return value;
};

export { MusicLayoutTransition } from "./music-layout-flight.ts";

export const MUSIC_MATRIX_GROUND = -4.63;

/** Keep the signed wave, including its trough, but ease into the physical floor.
 * Allow for the ripple pitch (0.024 × the half-row height difference) at the
 * deepest corner of this model. The flat and unmodified parts meet at C1. */
export function musicMatrixHeight(height: number, bounds: { min: readonly number[]; max: readonly number[] }) {
  const y = bounds.min[1], z = Math.max(Math.abs(bounds.min[2]), Math.abs(bounds.max[2]));
  const limit = MUSIC_MATRIX_GROUND - MUSIC_ARRAY_VIEW.floorY - y + .02 + .05 * z + .00125 * Math.abs(y);
  const knee = .08;
  if (height >= limit + knee) return height;
  const d = Math.max(0, height - limit + knee);
  return limit + d * d / (4 * knee);
}

export function shelfEntryFrame(time: number) {
  // Each component already has its own eased travel. A second eased clock
  // would leave most of the opening empty, then rush the assembly midpoint.
  return { deployment: THREE.MathUtils.clamp((time - 22) / 3, 0, 1), phase: time < 25 ? "assemble" : "ready" };
}
export function shelfEntryPose(matrix: THREE.Matrix4, time: number, slot: ShelfSlotFrame, caseTop = 3.525) {
  const structure = shelfAssemblySlot(shelfEntryFrame(time).deployment, slot);
  const rise = structure.slotProgress, p = musicGeometryPose(matrix);
  p.position.x = slot.laneX + (p.position.x - slot.laneX) * structure.width;
  p.position.z = slot.frontZ + (p.position.z - slot.frontZ) * structure.length;
  const stowedY = structure.deckY - .12 - caseTop * p.scale.y;
  p.position.y = THREE.MathUtils.lerp(stowedY, structure.deckY + p.position.y - slot.floorY, rise);
  // Retain rigid vertical geometry and UVs. The opaque deck/floor reveals the
  // case from below, without flattening its glass, cover and trim together.
  p.scale.multiply(new THREE.Vector3(structure.width, structure.width > 0 && structure.length > 0 ? 1 : 0, structure.length));
  matrix.compose(p.position, p.rotation, p.scale);
}
export function shelfEntryCamera(camera: THREE.PerspectiveCamera, aim: THREE.Vector3, time: number,
  focus?: { point: THREE.Vector3; restingPoint: THREE.Vector3 }) {
  camera.lookAt(aim); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  const restingFocus = focus?.restingPoint.clone().project(camera);
  const t = ease(time, 22, 25.45), offset = camera.position.clone().sub(aim), distance = offset.length();
  const yaw = Math.atan2(offset.x, offset.z) + THREE.MathUtils.degToRad(13) * (1 - t);
  const elevation = Math.asin(offset.y / distance) - THREE.MathUtils.degToRad(5) * (1 - t);
  camera.position.copy(aim).add(new THREE.Vector3(Math.sin(yaw) * Math.cos(elevation), Math.sin(elevation),
    Math.cos(yaw) * Math.cos(elevation)).multiplyScalar(distance)); camera.lookAt(aim);
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * (1 + .08 * (1 - t))));
  if (focus && restingFocus) {
    const desired = new THREE.Vector2(-.14, 0).lerp(new THREE.Vector2(restingFocus.x, restingFocus.y), t);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    const outward = camera.position.clone().sub(aim).normalize(), relative = focus.point.clone().sub(camera.position);
    const depth = -relative.dot(outward), halfHeight = depth * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const correction = right.multiplyScalar(relative.dot(right) - desired.x * halfHeight * camera.aspect)
      .add(up.multiplyScalar(relative.dot(up) - desired.y * halfHeight));
    camera.position.add(correction); aim.add(correction); camera.lookAt(aim);
  }
}
