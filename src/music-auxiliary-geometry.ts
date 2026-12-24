import { Box3, BufferAttribute, Matrix4, MeshPhysicalMaterial, Object3D, REVISION } from "three";
import type { BufferGeometry, Camera, InstancedMesh, PerspectiveCamera, Scene } from "three";

const identity = new Matrix4();
const relief = new Set(["ink", "lettering", "accent", "optics", "emblem", "ruler", "vents", "trim"]);
const maxSlope = 2.5;
// At most .103 view units along a ray: < .13 px of CoC at 3840 and the
// inspection aperture (.0008). The visible, full-colour print is never replaced.
const maxLift = .038;
export const auxiliaryDepthGap = maxLift * Math.hypot(1, maxSlope) + .0005;

type Shape = {
  position: BufferAttribute; rest: BufferAttribute; index: BufferAttribute;
  positionVersion: number; restVersion: number; indexVersion: number;
  bounds?: Box3;
  front?: (box: Box3) => boolean;
  backing?: Shape;
  covered?: boolean;
};
const shapes = new WeakMap<BufferGeometry, Shape>();

// Editable parts bake their transforms into position and bump its version.
// Compact draws may clone the geometry; never key a proof by a surface name.
function shape(geometry: BufferGeometry): Shape | undefined {
  const { position, caseRestPosition: rest } = geometry.attributes;
  const index = geometry.index;
  if (!(position instanceof BufferAttribute) || !(rest instanceof BufferAttribute) || !index ||
      position.itemSize !== 3 || rest.itemSize !== 3 || position.count !== rest.count ||
      position.normalized || rest.normalized || index.itemSize !== 1 || geometry.groups.length ||
      geometry.drawRange.start !== 0 || geometry.drawRange.count < index.count || geometry.morphAttributes.position) return;
  const cached = shapes.get(geometry);
  if (cached && cached.position === position && cached.rest === rest && cached.index === index &&
      cached.positionVersion === position.version && cached.restVersion === rest.version &&
      cached.indexVersion === index.version) return cached.bounds ? cached : undefined;
  const result: Shape = { position, rest, index, positionVersion: position.version,
    restVersion: rest.version, indexVersion: index.version };
  shapes.set(geometry, result);
  for (let i = 0; i < position.array.length; i++) if (position.array[i] !== rest.array[i]) return;
  const bounds = new Box3().setFromBufferAttribute(position);
  // Leave non-native sizes and anything extending beyond the pose guard alone.
  const { min, max } = bounds;
  if (bounds.isEmpty() || !(Math.hypot(Math.max(-min.x, max.x), Math.max(-min.y, max.y),
      Math.max(-min.z, max.z)) < 4.9) || min.z < -.5 || max.z > .5) return;
  result.bounds = bounds;
  return result;
}

// Build the boundary of the actual coplanar front faces, including holes and
// the recesses around fasteners. A centre inside a face + a swept rectangle
// disjoint from every boundary edge proves coverage of the entire rectangle.
function frontCoverage(pane: Shape) {
  const p = pane.position, ids = pane.index.array, z = pane.bounds!.max.z;
  const faces: number[] = [], edges = new Map<number, number>();
  const cross = (a: number, b: number, x: number, y: number) =>
    (p.getX(b) - p.getX(a)) * (y - p.getY(a)) - (p.getY(b) - p.getY(a)) * (x - p.getX(a));
  function edge(a: number, b: number) {
    if (!edges.delete(b * p.count + a)) edges.set(a * p.count + b, b);
  }
  for (let i = 0; i < ids.length; i += 3) {
    const a = ids[i], b = ids[i + 1], c = ids[i + 2];
    if (p.getZ(a) !== z || p.getZ(b) !== z || p.getZ(c) !== z || cross(a, b, p.getX(c), p.getY(c)) <= 0) continue;
    faces.push(i);
    edge(a, b); edge(b, c); edge(c, a);
  }
  return (box: Box3) => {
    const { min, max } = box;
    if (max.z - z > maxLift || !faces.length) return false;
    const pad = Math.max(z - min.z, max.z - z) * maxSlope + .003;
    for (const [key, b] of edges) {
      const a = (key - b) / p.count;
      if (Math.max(p.getX(a), p.getX(b)) >= min.x - pad && Math.min(p.getX(a), p.getX(b)) <= max.x + pad &&
          Math.max(p.getY(a), p.getY(b)) >= min.y - pad && Math.min(p.getY(a), p.getY(b)) <= max.y + pad) return false;
    }
    const x = .5 * (min.x + max.x), y = .5 * (min.y + max.y);
    return faces.some(i => cross(ids[i], ids[i+1], x, y) >= 0 && cross(ids[i+1], ids[i+2], x, y) >= 0 &&
      cross(ids[i+2], ids[i], x, y) >= 0);
  };
}

function nativePool(mesh: InstancedMesh, scene: Scene, camera: Camera) {
  const { geometry, material, instanceColor: color, instanceMatrix: matrix, count } = mesh;
  return mesh.isInstancedMesh && mesh.visible && mesh.parent === scene && !mesh.children.length && !mesh.frustumCulled &&
    mesh.layers.test(camera.layers) && mesh.matrixWorld.equals(identity) && mesh.matrix.equals(identity) &&
    mesh.userData.musicShell && (mesh.userData.caseRhineOptics || mesh.userData.caseLayeredGlass) &&
    geometry.userData.caseOwned && geometry.userData.casePart === mesh.userData.casePart &&
    mesh.onBeforeRender === Object3D.prototype.onBeforeRender && mesh.onAfterRender === Object3D.prototype.onAfterRender &&
    material instanceof MeshPhysicalMaterial && material.visible && material.allowOverride && !mesh.morphTexture &&
    count > 0 && matrix.count >= count && matrix.itemSize === 16 && !matrix.normalized && matrix.meshPerAttribute === 1 &&
    (!color || (color.count >= count && color.itemSize === 3 && !color.normalized && color.meshPerAttribute === 1));
}

// The normal-pass pane must actually be drawn at each corresponding pose. A
// conservative merge walk also accepts ordered subsets from part-level culling.
function sameRows(mesh: InstancedMesh, pane: InstancedMesh) {
  if (mesh.count > pane.count || !!mesh.instanceColor !== !!pane.instanceColor) return false;
  if (mesh.instanceMatrix === pane.instanceMatrix && mesh.instanceColor === pane.instanceColor) return true;
  const a = mesh.instanceMatrix.array, b = pane.instanceMatrix.array;
  let matched = 0;
  next: for (let j = 0; j < pane.count; j++) {
    for (let k = 15; k >= 0; k--) if (a[16 * matched + k] !== b[16 * j + k]) continue next;
    if (mesh.instanceColor && pane.instanceColor && (mesh.instanceColor.getX(matched) !== pane.instanceColor.getX(j) ||
        mesh.instanceColor.getZ(matched) !== pane.instanceColor.getZ(j))) continue;
    if (++matched === mesh.count) return true;
  }
  return false;
}

function supportedView(pane: InstancedMesh, camera: PerspectiveCamera) {
  const m = pane.instanceMatrix.array, eye = camera.matrixWorld.elements, view = camera.matrixWorldInverse.elements;
  for (let i = 0; i < pane.count; i++) {
    const j = 16 * i;
    // Flight adds a yaw to each case's local pitch. Prove a right-handed
    // orthonormal frame before using its transpose to transform the eye.
    const a = m[j], b = m[j+1], c = m[j+2], d = m[j+4], e = m[j+5], f = m[j+6];
    const g = m[j+8], h = m[j+9], k = m[j+10];
    if (m[j+3] !== 0 || m[j+7] !== 0 || m[j+11] !== 0 || m[j+15] !== 1 ||
        (pane.instanceColor && pane.instanceColor.getZ(i) > 1.5) ||
        !(Math.abs(a*a + b*b + c*c - 1) < 1e-6 && Math.abs(d*d + e*e + f*f - 1) < 1e-6 &&
          Math.abs(a*d + b*e + c*f) < 1e-6 && Math.abs(b*f - c*e - g) < 1e-6 &&
          Math.abs(c*d - a*f - h) < 1e-6 && Math.abs(a*e - b*d - k) < 1e-6)) return false;
    const x = eye[12] - m[j+12], y = eye[13] - m[j+13], z = eye[14] - m[j+14];
    const depth = view[2]*x + view[6]*y + view[10]*z;
    const localX = a*x + b*y + c*z, localY = d*x + e*y + f*z, localZ = g*x + h*y + k*z;
    // Bound all perspective rays to the shell, not just the centre ray.
    if (!(depth > camera.near + 5 && depth < camera.far - 5 &&
          Math.hypot(localX, localY) + 5.01 < (localZ - .51) * maxSlope)) return false;
  }
  return true;
}

/** Substitute the existing pane only for fully backed native relief in SSAO.
 * No new draw or GPU ownership: shared depth and main colour stay full size. */
export function renderAuxiliaryGeometry(scene: Scene, camera: Camera, shells: readonly InstancedMesh[], draw: () => void) {
  const hidden: InstancedMesh[] = [];
  let saved = 0;
  try {
    const pane = shells.find(mesh => mesh.userData.casePart === "cover");
    const projection = camera.projectionMatrix.elements;
    if (REVISION === "183" && pane && (camera as PerspectiveCamera).isPerspectiveCamera &&
        projection[2] === 0 && projection[6] === 0 && projection[11] === -1 &&
        nativePool(pane, scene, camera) && supportedView(pane, camera as PerspectiveCamera)) {
      const glass = shape(pane.geometry);
      if (glass) for (const mesh of shells) {
        if (mesh.castShadow || !relief.has(mesh.userData.casePart) || !nativePool(mesh, scene, camera)) continue;
        const part = shape(mesh.geometry);
        if (!part) continue;
        if (part.backing !== glass) {
          glass.front ??= frontCoverage(glass);
          part.covered = glass.front(part.bounds!);
          part.backing = glass;
        }
        if (!part.covered || !sameRows(mesh, pane)) continue;
        hidden.push(mesh);
        mesh.visible = false;
        saved += mesh.count * part.index.count / 3;
      }
    }
    draw();
    return saved;
  } finally {
    for (const mesh of hidden) mesh.visible = true;
  }
}
