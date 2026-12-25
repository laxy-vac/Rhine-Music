import { Box3, BufferAttribute, BufferGeometry, Matrix4, MeshPhysicalMaterial, Object3D, REVISION, Vector3 } from "three";
import type { Camera, InstancedMesh, PerspectiveCamera, Scene } from "three";

const identity = new Matrix4();
const relief = new Set(["ink", "lettering", "accent", "optics", "emblem", "ruler", "vents", "trim"]);
const maxSlope = 2.5;
// At most .103 view units along a ray: < .13 px of CoC at 3840 and the
// inspection aperture (.0008). The visible, full-colour print is never replaced.
const maxLift = .038;
export const auxiliaryDepthGap = maxLift * Math.hypot(1, maxSlope) + .0005;

type Shape = {
  position: BufferAttribute; rest: BufferAttribute; index: BufferAttribute;
  positions: BufferAttribute["array"]; originals: BufferAttribute["array"]; indices: BufferAttribute["array"];
  positionVersion: number; restVersion: number; indexVersion: number;
  bounds?: Box3;
  front?: ReturnType<typeof frontCoverage>;
  backing?: Shape;
  covered?: boolean;
};
const shapes = new WeakMap<BufferGeometry, Shape>();

// Editable parts bake their transforms into position and bump its version.
// Compact draws may clone the geometry; never key a proof by a surface name.
function shape(geometry: BufferGeometry, allowDrawRange = false): Shape | undefined {
  const { position, caseRestPosition: rest } = geometry.attributes;
  const { index, drawRange: { start, count } } = geometry;
  if (!(position instanceof BufferAttribute) || !(rest instanceof BufferAttribute) || !index ||
      position.itemSize !== 3 || rest.itemSize !== 3 || position.count !== rest.count ||
      position.normalized || rest.normalized || index.itemSize !== 1 || geometry.groups.length ||
      index.count % 3 || geometry.morphAttributes.position) return;
  if (allowDrawRange) {
    if (!(start >= 0 && start < index.count && start % 3 === 0 && count > 0 && (count === Infinity || count % 3 === 0))) return;
  } else if (start !== 0 || !(count >= index.count)) return;
  const cached = shapes.get(geometry);
  if (cached && cached.position === position && cached.rest === rest && cached.index === index &&
      cached.positions === position.array && cached.originals === rest.array && cached.indices === index.array &&
      cached.positionVersion === position.version && cached.restVersion === rest.version &&
      cached.indexVersion === index.version) return cached.bounds ? cached : undefined;
  const result: Shape = { position, rest, index, positionVersion: position.version,
    positions: position.array, originals: rest.array, indices: index.array,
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
  const covers = (box: Box3) => {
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

  // Two inscribed bands admit a constant-time proof for individual triangles.
  // Trim each band at every non-perimeter edge, then certify it with the same
  // full topology check as whole pieces. A hole across the middle rejects it.
  const outer = new Box3(), point = new Vector3();
  for (const b of edges.values()) outer.expandByPoint(point.fromBufferAttribute(p, b));
  const center = outer.getCenter(point);
  const horizontal = outer.clone(), vertical = outer.clone();
  for (const [key, b] of edges) {
    const a = (key - b) / p.count;
    const ax = p.getX(a), bx = p.getX(b), ay = p.getY(a), by = p.getY(b);
    if ((ax === bx && (ax === outer.min.x || ax === outer.max.x)) ||
        (ay === by && (ay === outer.min.y || ay === outer.max.y))) continue;
    if (Math.max(ax, bx) < center.x) vertical.min.x = Math.max(vertical.min.x, ax, bx);
    else vertical.max.x = Math.min(vertical.max.x, ax, bx);
    if (Math.max(ay, by) < center.y) horizontal.min.y = Math.max(horizontal.min.y, ay, by);
    else horizontal.max.y = Math.min(horizontal.max.y, ay, by);
  }
  const bands = [horizontal, vertical].filter(box => {
    box.min.x += .004; box.min.y += .004;
    box.max.x -= .004; box.max.y -= .004;
    return !box.isEmpty() && covers(box);
  });
  return { covers, bands };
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

// Slopes of rays towards the local eye per unit of local Z. All ranges are
// precomputed; a layout change selects a range, never rebuilds the index.
const cones = [
  { left: -maxSlope, right: maxSlope, bottom: -maxSlope, top: maxSlope },
  { left: -maxSlope, right: -1, bottom: .15, top: 1.65 },
  { left: .2, right: 1.5, bottom: .15, top: 1.65 },
];

function supportedView(pane: InstancedMesh, camera: PerspectiveCamera) {
  const m = pane.instanceMatrix.array, eye = camera.matrixWorld.elements, view = camera.matrixWorldInverse.elements;
  let left = true, right = true;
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
          Math.abs(c*d - a*f - h) < 1e-6 && Math.abs(a*e - b*d - k) < 1e-6)) return -1;
    const x = eye[12] - m[j+12], y = eye[13] - m[j+13], z = eye[14] - m[j+14];
    const depth = view[2]*x + view[6]*y + view[10]*z;
    const localX = a*x + b*y + c*z, localY = d*x + e*y + f*z, localZ = g*x + h*y + k*z;
    // Bound all perspective rays to the shell, not just the centre ray.
    if (!(depth > camera.near + 5 && depth < camera.far - 5 &&
          Math.hypot(localX, localY) + 5.01 < (localZ - .51) * maxSlope)) return -1;
    const near = localZ - .51, far = localZ + .51;
    const raised = localY - 5.01 > cones[1].bottom * far && localY + 5.01 < cones[1].top * near;
    left &&= raised && localX + 5.01 < cones[1].right * far;
    right &&= raised && localX - 5.01 > cones[2].left * far && localX + 5.01 < cones[2].right * near;
  }
  return left ? 1 : right ? 2 : 0;
}

function detailRanges(part: Shape, glass: Shape, normal: BufferAttribute) {
  const { position: p, indices } = part;
  const bands = glass.front!.bands, z = glass.bounds!.max.z;
  if (!bands.length || p.count >= 65535 || indices.length !== part.index.count ||
      !(indices instanceof Uint16Array || indices instanceof Uint32Array || indices instanceof Uint8Array)) return;
  const masks = new Uint8Array(p.count), kept = new Uint16Array(indices.length * cones.length);
  const ranges: Uint32Array[] = [];
  let end = 0;
  for (const cone of cones) {
    // For a triangle, the extrema of x + slope * (paneZ - z) occur at a
    // vertex and a slope endpoint. All three vertices must share one band.
    for (let id = 0; id < p.count; id++) {
      const x = p.getX(id), y = p.getY(id), d = z - p.getZ(id);
      let mask = 0;
      if (d > .005) for (let j = 0; j < bands.length; j++) {
        const band = bands[j];
        if (x + d * cone.left > band.min.x && x + d * cone.right < band.max.x &&
            y + d * cone.bottom > band.min.y && y + d * cone.top < band.max.y) mask |= 1 << j;
      }
      masks[id] = mask;
    }
    // Map original *triangle boundaries* to retained index offsets. A camera
    // culler may already have shortened or shifted this frame's packed draw.
    const offsets = new Uint32Array(indices.length / 3 + 1);
    for (let i = 0; i < indices.length; i += 3) {
      offsets[i / 3] = end;
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      if (a >= p.count || b >= p.count || c >= p.count) return;
      if (masks[a] & masks[b] & masks[c]) continue;
      kept[end++] = a; kept[end++] = b; kept[end++] = c;
    }
    offsets[indices.length / 3] = end;
    ranges.push(offsets);
  }
  if (end === kept.length) return;
  const geometry = new BufferGeometry();
  // Independently owned attributes: disposing this VAO cannot evict the main
  // geometry's GPU buffers. Three reads instanceMatrix / instanceColor on the mesh.
  geometry.setAttribute("position", p.clone());
  geometry.setAttribute("normal", normal.clone());
  geometry.setIndex(new BufferAttribute(kept.subarray(0, end), 1));
  return { geometry, ranges };
}

type CachedDetail = {
  part: Shape; glass: Shape; normal: BufferAttribute; normalVersion: number;
  normals: BufferAttribute["array"];
  detail: ReturnType<typeof detailRanges>; release: () => void;
};

/** Additional occlusion subset for native rim pieces that span both sides of
 * the glass boundary. Only the AO normal override sees the temporary geometry. */
export class AuxiliaryTriangleSets {
  private readonly entries = new Map<BufferGeometry, CachedDetail>();
  private readonly changed: { mesh: InstancedMesh; source: BufferGeometry }[] = [];
  saved = 0;

  apply(mesh: InstancedMesh, part: Shape, glass: Shape, cone: number) {
    const source = mesh.geometry, normal = source.attributes.normal;
    if (!(normal instanceof BufferAttribute) || normal.count !== part.position.count || normal.itemSize !== 3) return;
    let entry = this.entries.get(source);
    if (!entry || entry.part !== part || entry.glass !== glass || entry.normal !== normal ||
        entry.normalVersion !== normal.version || entry.normals !== normal.array) {
      entry?.release();
      const detail = detailRanges(part, glass, normal);
      const release = () => {
        this.entries.delete(source);
        source.removeEventListener("dispose", release);
        detail?.geometry.dispose();
      };
      entry = { part, glass, normal, normalVersion: normal.version, normals: normal.array, detail, release };
      source.addEventListener("dispose", release);
      this.entries.set(source, entry);
    }
    if (!entry.detail) return;
    const { geometry, ranges } = entry.detail, offsets = ranges[cone];
    const { start, count } = source.drawRange, end = Math.min(start + count, part.index.count);
    const first = offsets[start / 3], kept = offsets[end / 3] - first;
    if (kept === end - start) return;
    geometry.setDrawRange(first, kept);
    this.changed.push({ mesh, source });
    mesh.geometry = geometry;
    this.saved += (end - start - kept) * mesh.count / 3;
  }

  restore() {
    for (const { mesh, source } of this.changed) mesh.geometry = source;
    this.changed.length = 0;
  }

  dispose() {
    for (const entry of this.entries.values()) entry.release();
  }
}

/** Reuse the existing pane for fully backed native relief in SSAO. Strip only
 * strictly hidden triangles on the remaining rim; never add a draw. */
export function renderAuxiliaryGeometry(scene: Scene, camera: Camera, shells: readonly InstancedMesh[], draw: () => void,
  details?: AuxiliaryTriangleSets) {
  const hidden: InstancedMesh[] = [];
  if (details) details.saved = 0;
  let saved = 0;
  try {
    const pane = shells.find(mesh => mesh.userData.casePart === "cover");
    const projection = camera.projectionMatrix.elements;
    if (REVISION === "183" && pane && (camera as PerspectiveCamera).isPerspectiveCamera &&
        projection[2] === 0 && projection[6] === 0 && projection[11] === -1 &&
        nativePool(pane, scene, camera)) {
      const cone = supportedView(pane, camera as PerspectiveCamera);
      const glass = cone >= 0 && shape(pane.geometry);
      if (glass) for (const mesh of shells) {
        const rim = !!details && mesh.userData.caseRhineOptics === true &&
          (mesh.userData.casePart === "trimHighlight" || mesh.userData.casePart === "trim");
        if (mesh.castShadow || (!relief.has(mesh.userData.casePart) && !rim) || !nativePool(mesh, scene, camera)) continue;
        const part = shape(mesh.geometry, rim);
        if (!part) continue;
        glass.front ??= frontCoverage(glass);
        if (rim && details) {
          if (sameRows(mesh, pane)) details.apply(mesh, part, glass, cone);
          continue;
        }
        if (part.backing !== glass) {
          part.covered = glass.front.covers(part.bounds!);
          part.backing = glass;
        }
        if (!part.covered || !sameRows(mesh, pane)) continue;
        hidden.push(mesh);
        mesh.visible = false;
        saved += mesh.count * part.index.count / 3;
      }
    }
    draw();
    return saved + (details?.saved ?? 0);
  } finally {
    details?.restore();
    for (const mesh of hidden) mesh.visible = true;
  }
}
