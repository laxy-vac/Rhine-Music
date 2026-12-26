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
  const center = outer.getCenter(new Vector3());
  const horizontal = outer.clone(), vertical = outer.clone();
  const corners = Array.from({ length: 4 }, () => new Box3());
  for (const [key, b] of edges) {
    const a = (key - b) / p.count;
    const ax = p.getX(a), bx = p.getX(b), ay = p.getY(a), by = p.getY(b);
    if ((ax === bx && (ax === outer.min.x || ax === outer.max.x)) ||
        (ay === by && (ay === outer.min.y || ay === outer.max.y))) continue;
    const obstacle = corners[Number(ax + bx > 2 * center.x) + 2 * Number(ay + by > 2 * center.y)];
    obstacle.expandByPoint(point.set(ax, ay, z)).expandByPoint(point.set(bx, by, z));
    if (Math.max(ax, bx) < center.x) vertical.min.x = Math.max(vertical.min.x, ax, bx);
    else vertical.max.x = Math.min(vertical.max.x, ax, bx);
    if (Math.max(ay, by) < center.y) horizontal.min.y = Math.max(horizontal.min.y, ay, by);
    else horizontal.max.y = Math.min(horizontal.max.y, ay, by);
  }
  const certify = (box: Box3) => {
    box.min.x += .004; box.min.y += .004;
    box.max.x -= .004; box.max.y -= .004;
    return !box.isEmpty() && covers(box);
  };
  const bands = [horizontal, vertical].filter(certify);

  // The two broad strips miss much of the engraving around the fasteners.
  // Split around each candidate notch, but trust only rectangles that pass
  // the original complete boundary test. This runs once per pane, never per row.
  let rectangles = [outer];
  for (const hole of corners) {
    if (hole.isEmpty()) continue;
    const next: Box3[] = [];
    for (const box of rectangles) {
      if (!box.intersectsBox(hole)) { next.push(box); continue; }
      for (const axis of ["x", "y"] as const) {
        if (box.min[axis] < hole.min[axis]) {
          const lower = box.clone(); lower.max[axis] = hole.min[axis]; next.push(lower);
        }
        if (box.max[axis] > hole.max[axis]) {
          const upper = box.clone(); upper.min[axis] = hole.max[axis]; next.push(upper);
        }
      }
    }
    rectangles = next;
  }
  const shelfBands = bands.slice();
  for (const box of rectangles) if (shelfBands.length < 32 && certify(box) &&
      !shelfBands.some(b => b.containsBox(box))) shelfBands.push(box);
  return { covers, bands, shelfBands };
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
  { left: .55, right: 1.25, bottom: .7, top: 1.25 },
];
const shelfCone = 3;

function supportedView(pane: InstancedMesh, camera: PerspectiveCamera, shelf: boolean) {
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
    if (shelf) {
      const q = cones[shelfCone];
      // Retessellating a plate must not change the result of a Bayer tie.
      const alpha = pane.instanceColor ? pane.instanceColor.getX(i) - 1 : 1;
      shelf = right && localX - 5.01 > q.left * far && localX + 5.01 < q.right * near &&
        localY - 5.01 > q.bottom * far && localY + 5.01 < q.top * near &&
        Math.abs(alpha * 16 - Math.floor(alpha * 16) - .5) > .001;
    }
  }
  return shelf ? shelfCone : left ? 1 : right ? 2 : 0;
}

function detailRanges(part: Shape, glass: Shape, normal: BufferAttribute) {
  const { position: p, indices } = part;
  const front = glass.front!, z = glass.bounds!.max.z;
  if (!front.bands.length || p.count >= 65535 || indices.length !== part.index.count ||
      !(indices instanceof Uint16Array || indices instanceof Uint32Array || indices instanceof Uint8Array)) return;
  const masks = new Uint32Array(p.count), kept = new Uint16Array(indices.length * cones.length);
  const ranges: Uint32Array[] = [];
  let end = 0;
  for (const cone of cones) {
    const bands = cone === cones[shelfCone] ? front.shelfBands : front.bands;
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

// Rhine's back and frame each contain a large planar quad. For the normal
// override (not the transmitting colour draw), its centre is completely behind
// the pane. Retain the exact four outer edges and the rest of the original mesh.
function openPlate(part: Shape, glass: Shape, normal: BufferAttribute) {
  const { position: p, indices } = part;
  if (!(p.array instanceof Float32Array) || !(normal.array instanceof Float32Array) || normal.normalized ||
      p.count + 4 >= 65535 || normal.count !== p.count || indices.length !== part.index.count ||
      !(indices instanceof Uint16Array || indices instanceof Uint32Array) || indices.some(id => id >= p.count)) return;
  for (let i = 0; i + 5 < indices.length; i += 3) {
    const a = indices[i], b = indices[i+1], c = indices[i+2], d = indices[i+5];
    if (a !== indices[i+3] || c !== indices[i+4]) continue;
    const z = p.getZ(a), x0 = p.getX(c), x1 = p.getX(a), y0 = p.getY(a), y1 = p.getY(c);
    if (p.getZ(b) !== z || p.getZ(c) !== z || p.getZ(d) !== z || p.getX(b) !== x1 || p.getX(d) !== x0 ||
        p.getY(b) !== y1 || p.getY(d) !== y0 || x1 - x0 < 3 || y1 - y0 < 2) continue;
    // Require the native constant or shallow, symmetric affine normal field.
    // At this slope, renormalizing a new interpolant changes its direction
    // after interpolation by less than 1e-9 in exact arithmetic.
    const nx = normal.getX(a), ny = normal.getY(b), nz = normal.getZ(a);
    if (!(Math.abs(nx) <= .0005 && Math.abs(ny) <= .0005 && nz > .99999 &&
        normal.getX(b) === nx && normal.getX(c) === -nx && normal.getX(d) === -nx &&
        normal.getY(a) === -ny && normal.getY(c) === ny && normal.getY(d) === -ny &&
        normal.getZ(b) === nz && normal.getZ(c) === nz && normal.getZ(d) === nz)) continue;
    const gap = glass.bounds!.max.z - z, q = cones[shelfCone], pad = .025;
    if (gap <= .005) continue;
    let left = 0, right = 0, bottom = 0, top = 0, area = 0;
    // Erode a certified rectangle by the whole eye cone, not the centre ray.
    for (const band of glass.front!.bands) {
      const l = Math.max(x0, band.min.x - q.left * gap) + pad;
      const r = Math.min(x1, band.max.x - q.right * gap) - pad;
      const lo = Math.max(y0, band.min.y - q.bottom * gap) + pad;
      const hi = Math.min(y1, band.max.y - q.top * gap) - pad;
      if (r > l && hi > lo && (r - l) * (hi - lo) > area) {
        left = l; right = r; bottom = lo; top = hi; area = (r - l) * (hi - lo);
      }
    }
    if (area < .5 * (x1 - x0) * (y1 - y0)) continue;
    const vertices = new Float32Array(p.array.length + 12), normals = new Float32Array(normal.array.length + 12);
    vertices.set(p.array); normals.set(normal.array);
    const kept = new Uint16Array(indices.length + 18), outer = [a, b, c, d];
    kept.set(indices.subarray(0, i));
    for (let j = 0; j < 4; j++) {
      const x = j < 2 ? right : left, y = j === 0 || j === 3 ? bottom : top;
      vertices.set([x, y, z], (p.count + j) * 3);
      normals.set([nx * (2 * (x - x0) / (x1 - x0) - 1), ny * (2 * (y - y0) / (y1 - y0) - 1), nz], (p.count + j) * 3);
      const k = (j + 1) & 3;
      kept.set([outer[j], outer[k], p.count + k, outer[j], p.count + k, p.count + j], i + j * 6);
    }
    kept.set(indices.subarray(i + 6), i + 24);
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(vertices, 3));
    geometry.setAttribute("normal", new BufferAttribute(normals, 3));
    geometry.setIndex(new BufferAttribute(kept, 1));
    return { geometry, area };
  }
}

type CachedDetail = {
  part: Shape; glass: Shape; normal: BufferAttribute; normalVersion: number;
  normals: BufferAttribute["array"];
  detail: ReturnType<typeof detailRanges>; plate: ReturnType<typeof openPlate>; release: () => void;
};

/** Cache native rim subsets and plate cutouts. Only the AO normal override
 * sees the temporary geometry, and only for one synchronous render. */
export class AuxiliaryTriangleSets {
  private readonly entries = new Map<BufferGeometry, CachedDetail>();
  private readonly changed: { mesh: InstancedMesh; source: BufferGeometry }[] = [];
  arrayFaceClipping = false;
  arrayRimCulling = false;
  faceAreaSaved = 0;
  rimTrianglesSaved = 0;
  saved = 0;

  apply(mesh: InstancedMesh, part: Shape, glass: Shape, cone: number, panel = false) {
    const source = mesh.geometry, normal = source.attributes.normal;
    if (!(normal instanceof BufferAttribute) || normal.count !== part.position.count || normal.itemSize !== 3) return;
    let entry = this.entries.get(source);
    if (!entry || entry.part !== part || entry.glass !== glass || entry.normal !== normal ||
        entry.normalVersion !== normal.version || entry.normals !== normal.array) {
      entry?.release();
      const detail = panel ? undefined : detailRanges(part, glass, normal);
      const plate = panel ? openPlate(part, glass, normal) : undefined;
      const release = () => {
        this.entries.delete(source);
        source.removeEventListener("dispose", release);
        detail?.geometry.dispose();
        plate?.geometry.dispose();
      };
      entry = { part, glass, normal, normalVersion: normal.version, normals: normal.array, detail, plate, release };
      source.addEventListener("dispose", release);
      this.entries.set(source, entry);
    }
    if (panel) {
      if (!entry.plate) return;
      this.changed.push({ mesh, source });
      mesh.geometry = entry.plate.geometry;
      this.saved -= 6 * mesh.count; // Eight ring triangles replace two solid ones.
      this.faceAreaSaved += entry.plate.area * mesh.count;
      return;
    }
    if (!entry.detail) return;
    const { geometry, ranges } = entry.detail;
    const offsets = ranges[cone === shelfCone && !this.arrayRimCulling ? 2 : cone];
    const { start, count } = source.drawRange, end = Math.min(start + count, part.index.count);
    const first = offsets[start / 3], kept = offsets[end / 3] - first;
    if (kept === end - start) return;
    geometry.setDrawRange(first, kept);
    this.changed.push({ mesh, source });
    mesh.geometry = geometry;
    this.saved += (end - start - kept) * mesh.count / 3;
    if (cone === shelfCone) this.rimTrianglesSaved += (ranges[2][end / 3] - ranges[2][start / 3] - kept) * mesh.count / 3;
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
  if (details) details.saved = details.faceAreaSaved = details.rimTrianglesSaved = 0;
  let saved = 0;
  try {
    const pane = shells.find(mesh => mesh.userData.casePart === "cover");
    const projection = camera.projectionMatrix.elements;
    if (REVISION === "183" && pane && (camera as PerspectiveCamera).isPerspectiveCamera &&
        projection[2] === 0 && projection[6] === 0 && projection[11] === -1 &&
        nativePool(pane, scene, camera)) {
      const cone = supportedView(pane, camera as PerspectiveCamera, !!(details?.arrayFaceClipping || details?.arrayRimCulling));
      const glass = cone >= 0 && shape(pane.geometry);
      if (glass) for (const mesh of shells) {
        const rim = !!details && mesh.userData.caseRhineOptics === true &&
          (mesh.userData.casePart === "trimHighlight" || mesh.userData.casePart === "trim");
        const panel = cone === shelfCone && details?.arrayFaceClipping && mesh.userData.caseRhineOptics === true &&
          (mesh.userData.casePart === "frame" || mesh.userData.casePart === "back");
        if ((!panel && (mesh.castShadow || (!relief.has(mesh.userData.casePart) && !rim))) || !nativePool(mesh, scene, camera)) continue;
        const part = shape(mesh.geometry, rim);
        if (!part) continue;
        glass.front ??= frontCoverage(glass);
        if ((rim || panel) && details) {
          if (sameRows(mesh, pane)) details.apply(mesh, part, glass, cone, panel);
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
