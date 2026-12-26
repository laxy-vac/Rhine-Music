import { Box3, BufferAttribute, DoubleSide, FrontSide, Frustum, InstancedMesh, LessEqualDepth, Material, Matrix4,
  MeshPhysicalMaterial, NormalBlending, Object3D, REVISION, Scene, Vector3, WebGLCoordinateSystem,
  type BufferGeometry, type PerspectiveCamera, type WebGLRenderer } from "three";
import { FULL_ROW_ALPHA, type MusicArrayAppearance } from "./music-array-appearance.ts";
import { MUSIC_ARRAY_VIEW as layout, MUSIC_SHELF_VIEW as shelf } from "./music-display-layout.ts";
import { setAffineBounds } from "./music-affine-box.ts";
import { isPackedDraw } from "./music-instance-draw-list.ts";
import { MusicMatrixGeometry, type MatrixDetailStats } from "./music-matrix-geometry.ts";
import { isShadingOnly } from "./music-transmission-reuse.ts";

const identity = new Matrix4();
const stride = 64;
const inset = .015;
const lowerLeft = [3 - stride, 4 - stride, 2 - stride, 5 - stride, 7 - 2 * stride, 8 - 2 * stride];
const lowerRight = [1, 2, 3, 6 - stride, 5 - stride, 7 - stride];
// WebGLTextures r183 invalidates the MSAA depth attachment after resolving
// the opaque image on this platform. The back-face pass then lacks our proof.
const preservesDepth = typeof navigator === "undefined" || !/OculusBrowser/.test(navigator.userAgent);

// Only a pair of actual +Z triangles sharing the diagonal of a rectangle can
// witness occlusion. Never use the bevel, the glass or a material name as proof.
function frontPanel(p: BufferAttribute, index: BufferAttribute, z: number) {
  const face: number[] = [], rect = new Box3(), v = new Vector3();
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    if (a >= p.count || b >= p.count || c >= p.count) return;
    if (p.getZ(a) !== z || p.getZ(b) !== z || p.getZ(c) !== z) continue;
    if ((p.getX(b) - p.getX(a)) * (p.getY(c) - p.getY(a)) <=
        (p.getX(c) - p.getX(a)) * (p.getY(b) - p.getY(a))) return;
    face.push(a, b, c);
  }
  if (face.length !== 6) return;
  for (const i of face) rect.expandByPoint(v.fromBufferAttribute(p, i));
  const { min, max } = rect;
  let first = 0, second = 0;
  for (let j = 0; j < face.length; j++) {
    const x = p.getX(face[j]), y = p.getY(face[j]);
    if ((x !== min.x && x !== max.x) || (y !== min.y && y !== max.y)) return;
    const bit = 1 << (Number(x === max.x) + 2 * Number(y === max.y));
    if (j < 3) first |= bit; else second |= bit;
  }
  const diagonal = first & second;
  if (diagonal === 0b1001 || diagonal === 0b0110) return rect;
}

type Shape = {
  position: BufferAttribute; rest: BufferAttribute; index: BufferAttribute;
  positions: BufferAttribute["array"]; originals: BufferAttribute["array"]; indices: BufferAttribute["array"];
  pv: number; rv: number; iv: number; native: boolean; panel?: Box3;
  letteringBounds?: Box3;
  tail?: { start: number; bounds: Box3; neighbours: number[]; slabs?: Box3[] } | null;
};
const shapes = new WeakMap<BufferGeometry, Shape>();

function shape(g: BufferGeometry, bounds: Box3) {
  const { position, caseRestPosition: rest } = g.attributes, index = g.index;
  if (!(position instanceof BufferAttribute) || !(rest instanceof BufferAttribute) || !index ||
      "isInstancedBufferAttribute" in position || g.hasAttribute("instanceMatrix") || g.hasAttribute("instanceColor") ||
      !(position.array instanceof Float32Array) || position.itemSize !== 3 || rest.itemSize !== 3 ||
      !(index.array instanceof Uint16Array || index.array instanceof Uint32Array) ||
      position.array.length !== position.count * 3 || rest.array.length !== position.array.length || index.array.length !== index.count ||
      position.count !== rest.count || position.normalized || rest.normalized || index.normalized ||
      index.itemSize !== 1 || !index.count || index.count % 3 || g.groups.length || g.drawRange.start !== 0 ||
      (g.drawRange.count !== Infinity && g.drawRange.count !== index.count) || Math.hypot(Math.max(-bounds.min.x, bounds.max.x),
        Math.max(-bounds.min.y, bounds.max.y), Math.max(-bounds.min.z, bounds.max.z)) > 4.9) return;
  const cached = shapes.get(g);
  if (cached?.position === position && cached.rest === rest && cached.index === index &&
      cached.positions === position.array && cached.originals === rest.array && cached.indices === index.array &&
      cached.pv === position.version && cached.rv === rest.version && cached.iv === index.version) return cached;
  const result: Shape = { position, rest, index, positions: position.array, originals: rest.array, indices: index.array,
    pv: position.version, rv: rest.version, iv: index.version, native: false };
  shapes.set(g, result);
  for (let i = 0; i < position.array.length; ++i) if (position.array[i] !== rest.array[i]) return;
  result.native = true;
  if (g.userData.casePart === "back") result.panel = frontPanel(position, index, bounds.max.z);
  return result;
}

// The high-detail original batches both fasteners with the surrounding trim,
// and fine print with the optical rim. Discover a contiguous suffix, never
// assume an index offset or remove the other end of the same mesh. The spatial
// cut chooses candidates only; the proof uses *all* their indexed positions.
function detailTail(surface: string, part: Shape) {
  const { position, index } = part, bounds = new Box3(), v = new Vector3();
  const right = surface === "Optical_Edges";
  let start = index.count;
  for (let i = start - 1; i >= 0; i--) {
    v.fromBufferAttribute(position, index.getX(i));
    if (!(right ? v.x > .75 && v.y < 1 : v.x < -1.8 && v.y < .6)) break;
    bounds.expandByPoint(v);
    if (i % 3 === 0) start = i;
  }
  if (!start || start === index.count) return null;
  if (!right) return { start, bounds, neighbours: lowerLeft };

  // The broad scan may include up to two corners of the preceding, retained
  // triangle. Partition only the exact optical print suffix. Adjacent closed
  // slabs share their boundary bit-for-bit; neither outer end is rounded in.
  const middle = new Box3();
  for (let i = start; i < index.count; i++) middle.expandByPoint(v.fromBufferAttribute(position, index.getX(i)));
  const low = middle.clone(), high = middle.clone(), step = (middle.max.y - middle.min.y) / 3;
  low.max.y = middle.min.y = low.min.y + step;
  high.min.y = middle.max.y = high.max.y - step;
  return { start, bounds, neighbours: lowerRight, slabs: [low, middle, high] };
}

function supported(mesh: InstancedMesh, camera: PerspectiveCamera, rows: MusicArrayAppearance,
  mode: "matrix" | "opticalRim" | "shelf" = "matrix") {
  const { material: m, parent: scene, instanceMatrix: matrix, instanceColor: color, userData: u } = mesh;
  if (!(m instanceof MeshPhysicalMaterial) || !m.visible || m.constructor !== MeshPhysicalMaterial ||
      !m.allowOverride || !m.depthTest || m.depthFunc !== LessEqualDepth || !m.colorWrite || m.opacity !== 1 ||
      (mode === "opticalRim" ? !preservesDepth || !(m.transmission > 0 && m.transmission <= 1) : m.transmission !== 0) ||
      m.alphaMap || m.alphaTest || m.alphaHash || m.alphaToCoverage || m.displacementMap ||
      m.clippingPlanes?.length || m.stencilWrite || m.polygonOffset || m.wireframe || m.precision != null ||
      m.blending !== NormalBlending || (m.side !== DoubleSide && m.side !== FrontSide) ||
      m.defines?.STANDARD !== "" || m.defines.PHYSICAL !== "" || Object.keys(m.defines).length !== 2 ||
      m.onBeforeRender !== Material.prototype.onBeforeRender || mesh.onBeforeRender !== Object3D.prototype.onBeforeRender ||
      mesh.onAfterRender !== Object3D.prototype.onAfterRender || u.rhineAlbumInfo ||
      !(scene instanceof Scene) || !scene.visible || scene.overrideMaterial || scene.onBeforeRender !== Scene.prototype.onBeforeRender ||
      !mesh.isInstancedMesh || !mesh.visible || !mesh.layers.test(camera.layers) || mesh.frustumCulled || mesh.children.length ||
      !mesh.matrixWorld.equals(identity) ||
      mesh.getMatrixAt !== InstancedMesh.prototype.getMatrixAt || mesh.morphTexture || mesh.geometry.morphAttributes.position ||
      !Number.isInteger(mesh.count) || mesh.count <= 0 || mesh.count > matrix.count ||
      !mesh.matrix.equals(identity) || !u.musicShell || !(u.caseRhineOptics || u.caseLayeredGlass) ||
      !mesh.geometry.userData.caseOwned || mesh.geometry.userData.casePart !== u.casePart ||
      matrix.itemSize !== 16 || matrix.meshPerAttribute !== 1 || matrix.normalized || !(matrix.array instanceof Float32Array) ||
      !color || color.itemSize !== 3 || color.meshPerAttribute !== 1 || color.normalized || color.count < mesh.count) return false;
  // At MATRIX departure the flight shader can already pack tint in alpha.
  // Both the witness and the hidden row still require the neutral (2,1,1)
  // instance colour. Only ARRAY has a separate paired Bayer coverage proof.
  const wrapper = mode === "shelf" ? rows.shelfWrapper(m) : rows.matrixWrapper(m, true);
  if (!wrapper || !isShadingOnly(wrapper.originalHook)) return false;
  // Punk's clear tube may be *behind* an opaque panel; it can never be a panel.
  if (m.transparent ? !(u.casePart === "optics" && u.caseThinWallTube && !m.depthWrite &&
      m.userData.caseTransmissionMode === "thin-wall") : !m.depthWrite) return false;
  return wrapper;
}

function rigid(m: ArrayLike<number>, j: number) {
  const c = m[j+5], s = m[j+6];
  return m[j] === 1 && m[j+1] === 0 && m[j+2] === 0 && m[j+3] === 0 && m[j+4] === 0 &&
    m[j+7] === 0 && m[j+8] === 0 && m[j+11] === 0 && m[j+15] === 1 && c > .99 &&
    c === m[j+10] && s === -m[j+9] && Math.abs(c*c + s*s - 1) < 1e-5;
}

// In the blocker's local frame, intersect all eight eye-to-box rays with the
// front rectangle. X is unchanged by pitch, so each Y/Z corner covers both X
// extrema. The box must lie strictly behind the panel; its projected convex
// hull then lies inside the inset rectangle, in every pass of this camera.
function covered(m: ArrayLike<number>, i: number, j: number, eye: Vector3, box: Box3, panel: Box3, back = m) {
  const c = back[j+5], s = back[j+6], inv = 1 / (c*c + s*s);
  const ex = eye.x - back[j+12], ey = eye.y - back[j+13], ez = eye.z - back[j+14];
  const yEye = (c*ey + s*ez)*inv, distance = (c*ez - s*ey)*inv - panel.max.z;
  if (!(distance > 10)) return false;
  const x = m[i+12] - back[j+12], x0 = x + box.min.x, x1 = x + box.max.x;
  for (let k = 0; k < 4; k++) {
    const y = k & 1 ? box.max.y : box.min.y, z = k & 2 ? box.max.z : box.min.z;
    const dy = m[i+13] - back[j+13] + m[i+5]*y - m[i+6]*z;
    const dz = m[i+14] - back[j+14] + m[i+6]*y + m[i+5]*z;
    const gap = panel.max.z - (c*dz - s*dy)*inv, localY = (c*dy + s*dz)*inv;
    const t = gap / (gap + distance), hitY = localY + (yEye - localY)*t;
    if (!(gap > .12 && hitY > panel.min.y + inset && hitY < panel.max.y - inset &&
        x0 + (ex - x0)*t > panel.min.x + inset && x1 + (ex - x1)*t < panel.max.x - inset)) return false;
  }
  return true;
}

// Bayer rejects alpha <= (k + .5)/16. Keep only the middle half of each
// bin, leaving >= 1/64 on BOTH sides for independent varying interpolation.
// The two rows must also have exactly the same stored alpha and tint.
function safeShelfAlpha(stored: number, full: boolean) {
  const a = stored - 1;
  if (!(a > 0 && a <= 1)) return false;
  if (full) return a >= FULL_ROW_ALPHA;
  const scaled = 16 * a, bin = Math.round(scaled);
  return bin > 0 && Math.abs(scaled - bin) <= .25;
}

// The ARRAY detail pass revalidates the packed data, not a second set of
// guessed asset dimensions or looser versions of the material and Bayer gates.
export const shelfProof = { supported, shape, detailTail, covered, rigid, safeShelfAlpha };

/** Camera-only proofs. Neither the logical pick pool nor the separate light
 * list is modified. MATRIX consumes the submitted back list before candidates. */
export class MusicPoolOcclusion {
  private camera?: PerspectiveCamera;
  private rows?: MusicArrayAppearance;
  private back?: InstancedMesh;
  private matrix?: InstancedMesh["instanceMatrix"];
  private color?: InstancedMesh["instanceColor"];
  private panel?: Box3;
  private readonly eye = new Vector3();
  private readonly cells = new Int32Array(16 * stride);
  private readonly packedCells = new Int32Array(16 * stride);
  private originX = 0;
  private originZ = 0;
  private readonly details = new Map<InstancedMesh, BufferGeometry>();
  private readonly partial = new MusicMatrixGeometry();
  private readonly restore = new Map<BufferGeometry, number>();
  private readonly world = new Box3();
  private readonly projection = new Matrix4();
  private readonly currentProjection = new Matrix4();
  private readonly frustum = new Frustum();
  private yawSin = 0;
  private yawCos = 1;
  private readonly panels: { inverse: Matrix4; eye: Vector3 }[] = [];
  private readonly relative = new Matrix4();
  private readonly localBounds = new Box3();
  private readonly shelfSubset: number[] = [];

  private aligned(m: ArrayLike<number>, j: number) {
    if (!this.yawSin) return rigid(m, j);
    // Only the shared Y orbit followed by an ordinary X pitch. This tolerance
    // screens Float32 poses; the projection below uses the actual coefficients.
    const c = this.yawCos, s = this.yawSin, u = m[j+5], v = -m[j+9];
    return m[j+3] === 0 && m[j+7] === 0 && m[j+11] === 0 && m[j+15] === 1 && u > .99 &&
      Math.abs(u*u + v*v - 1) < 1e-5 && Math.abs(m[j]-c) + Math.abs(m[j+1]) + Math.abs(m[j+2]+s) +
      Math.abs(m[j+4]-s*v) + Math.abs(m[j+6]-c*v) + Math.abs(m[j+8]-s*u) + Math.abs(m[j+10]-c*u) < 2e-6;
  }

  private behind(m: ArrayLike<number>, i: number, j: number, box: Box3, panel: Box3, back = m) {
    if (!this.yawSin) return covered(m, i, j, this.eye, box, panel, back);
    // Bound the part in the submitted panel's local frame. At either depth
    // extreme, perspective projection onto its face is an axis-aligned scale
    // about the eye. Both rectangles must fit, so their convex hull fits too.
    const { inverse, eye } = this.panels[j / 16];
    const distance = eye.z - panel.max.z;
    if (!(distance > 10)) return false;
    const relative = this.relative.fromArray(m, i).premultiply(inverse);
    if (!setAffineBounds(this.localBounds, box, relative.elements, 0)) return false;
    const { min, max } = this.localBounds;
    if (!(panel.max.z - max.z > .12)) return false;
    for (let end = 0; end < 2; ++end) {
      const gap = panel.max.z - (end ? min.z : max.z), t = gap / (gap + distance);
      if (!(min.x + (eye.x - min.x)*t > panel.min.x + inset && max.x + (eye.x - max.x)*t < panel.max.x - inset &&
          min.y + (eye.y - min.y)*t > panel.min.y + inset && max.y + (eye.y - max.y)*t < panel.max.y - inset)) return false;
    }
    return true;
  }

  // Quantize relative to a live row: inspectionZ is exactly a half-cell.
  // Wrap seams and collisions can only miss a witness, never prove coverage.
  private cell(m: ArrayLike<number>, j: number) {
    const x = m[j+12] - this.originX, z = m[j+14] - this.originZ;
    return Math.round((this.yawCos*x - this.yawSin*z) / layout.columnSpacing) * stride +
      Math.round((this.yawSin*x + this.yawCos*z) / layout.rowSpacing);
  }

  private indexPanels(back: InstancedMesh, camera: PerspectiveCamera, slots?: number[]) {
    const m = back.instanceMatrix.array, color = back.instanceColor!, eye = this.eye;
    const cells = slots ? this.cells : this.packedCells, count = slots ? slots.length : back.count;
    if (slots) {
      const origin = slots[0] * 16;
      this.originX = m[origin+12]; this.originZ = m[origin+14];
    }
    cells.fill(-1);
    const view = camera.matrixWorldInverse.elements;
    for (let i = 0; i < count; ++i) {
      const slot = slots ? slots[i] : i, j = slot * 16;
      const depth = view[2]*(eye.x - m[j+12]) + view[6]*(eye.y - m[j+13]) + view[10]*(eye.z - m[j+14]);
      if (!(depth > camera.near + 5 && depth < camera.far - 5 && this.aligned(m, j) &&
          color.getX(slot) === 2 && color.getY(slot) === 1 && color.getZ(slot) === 1)) continue;
      if (this.yawSin) {
        // Re-index after packing: appended poses and slot order are not assumed.
        const entry = this.panels[slot] ??= { inverse: new Matrix4(), eye: new Vector3() };
        const inverse = entry.inverse.fromArray(m, j).invert();
        if (!(Math.abs(inverse.elements[15] - 1) < 1e-12)) continue;
        inverse.elements[15] = 1; // Exact affine bottom row, despite reciprocal rounding.
        entry.eye.copy(eye).applyMatrix4(inverse);
      }
      cells[this.cell(m, j) & (cells.length - 1)] = j;
    }
  }

  beginFrame(camera?: PerspectiveCamera, rows?: MusicArrayAppearance, flightHeading = 0) {
    this.back = this.matrix = this.color = this.panel = undefined;
    this.details.clear();
    this.camera = undefined;
    this.rows = rows;
    if (!(Math.abs(flightHeading) <= .06)) return;
    this.yawSin = flightHeading ? Math.sin(flightHeading) : 0;
    this.yawCos = flightHeading ? Math.cos(flightHeading) : 1;
    if (!camera || !rows || REVISION !== "183" || !camera.isPerspectiveCamera || camera.parent ||
        camera.coordinateSystem !== WebGLCoordinateSystem || !(camera.matrixWorld.determinant() > 0)) return;
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    const p = camera.projectionMatrix.elements, { near, far } = camera;
    if (near >= 1 && far <= 500 && far > near && p.every(Number.isFinite) && p[0] > 0 && p[5] > 0 && !p[1] && !p[2] && !p[3] &&
        !p[4] && !p[6] && !p[7] && p[11] === -1 && !p[12] && !p[13] && !p[15] &&
        p[10] === -(far + near) / (far - near) && p[14] === -2 * far * near / (far - near)) {
      this.camera = camera;
      this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    }
  }

  /** Ordinary ARRAY only. The common camera list is authoritative for the
   * diffuser. Override only the narrow lettering, in its original order. */
  shelfLettering(meshes: readonly InstancedMesh[], slots: readonly number[], camera: PerspectiveCamera,
    rows: MusicArrayAppearance) {
    this.beginFrame(camera, rows);
    if (!this.camera || "isArrayCamera" in camera || !camera.position.equals(this.eye) ||
        camera.scale.x !== 1 || camera.scale.y !== 1 || camera.scale.z !== 1 || slots.length < 2) return;
    let back: InstancedMesh | undefined, mesh: InstancedMesh | undefined;
    for (const m of meshes) {
      if (m.userData.surface === "Optical_Diffuser") back = m;
      if (m.userData.surface === "Moulded_Lettering") mesh = m;
    }
    if (!back || !mesh || mesh.castShadow || !mesh.userData.caseRhineOptics || !back.userData.caseRhineOptics ||
        mesh.userData.casePart !== "lettering" || back.userData.casePart !== "back" ||
        mesh.geometry.userData.surface !== mesh.userData.surface || back.geometry.userData.surface !== back.userData.surface ||
        !mesh.geometry.boundingBox || !back.geometry.boundingBox || mesh.parent !== back.parent || mesh.count !== back.count ||
        mesh.instanceMatrix !== back.instanceMatrix || mesh.instanceColor !== back.instanceColor ||
        !(mesh.instanceColor?.array instanceof Float32Array)) return;
    const wall = supported(back, camera, rows, "shelf"), text = supported(mesh, camera, rows, "shelf");
    if (!wall || !text || wall.fullCoverage !== text.fullCoverage) return;
    const panel = shape(back.geometry, back.geometry.boundingBox)?.panel;
    const part = shape(mesh.geometry, mesh.geometry.boundingBox);
    if (!panel || !part?.native) return;
    const box = part.letteringBounds ??= new Box3().setFromBufferAttribute(part.position);
    const m = mesh.instanceMatrix.array, color = mesh.instanceColor.array, eye = this.eye;
    const view = camera.matrixWorldInverse.elements, keep = this.shelfSubset;
    keep.length = 0;
    let previous = -1, valid = false;
    for (const slot of slots) {
      if (!Number.isInteger(slot) || slot <= previous || slot >= mesh.count) return;
      const i = slot * 16, c = slot * 3, j = i - 16;
      const depth = view[2]*(eye.x - m[i+12]) + view[6]*(eye.y - m[i+13]) + view[10]*(eye.z - m[i+14]);
      const current = depth > camera.near + 5 && depth < camera.far - 5 && m[i+5] === 1 && m[i+6] === 0 &&
        rigid(m, i) && color[c+2] === 1 && color[c+1] >= 1 && color[c+1] <= 2 && safeShelfAlpha(color[c], wall.fullCoverage);
      // A selected/independent return can leave a hole. Never bridge one or
      // use the last row of another rack; heights come from this frame's lift.
      if (!current || !valid || previous !== slot - 1 || slot % shelf.slots === 0 ||
          m[i+12] !== m[j+12] || Math.abs(m[j+14] - m[i+14] - shelf.rowSpacing) > 1e-4 ||
          color[c] !== color[c-3] || color[c+1] !== color[c-2] || !covered(m, i, j, eye, box, panel)) keep.push(slot);
      previous = slot;
      valid = current;
    }
    if (keep.length < slots.length) return { mesh, slots: keep };
  }

  filter(mesh: InstancedMesh, bounds: Box3, slots: number[]) {
    const { camera, rows } = this;
    if (!camera || !rows || !slots.length) return 0;
    const { casePart: part, caseRhineOptics: rhine, surface } = mesh.userData;
    const m = mesh.instanceMatrix.array;
    if (part === "back") {
      if (!supported(mesh, camera, rows)) return 0;
      const panel = shape(mesh.geometry, bounds)?.panel;
      if (!panel) return 0;
      this.panel = panel;
      this.back = mesh;
      // The packer may replace these properties on the back mesh immediately.
      this.matrix = mesh.instanceMatrix;
      this.color = mesh.instanceColor!;
      this.indexPanels(mesh, camera, slots);
      return 0;
    }
    if (!this.back?.visible || !this.back.count || !this.panel || !this.color || this.back.parent !== mesh.parent ||
        Array.isArray(this.back.material) || !this.back.material.visible || mesh.instanceMatrix !== this.matrix ||
        mesh.instanceColor !== this.color) return 0;
    if (rhine && (surface === "Case_Engraving" || surface === "Case_Engraving_Highlight" ||
        surface === "Titanium_Fasteners" || surface === "Optical_Edges")) {
      if (!mesh.castShadow && mesh.geometry.userData.surface === surface && shape(mesh.geometry, bounds)?.native)
        this.details.set(mesh, mesh.geometry);
      return 0;
    }
    if ((rhine ? surface !== "Carbon_Ink" && surface !== "Internal_Ceramic" &&
          surface !== "Moulded_Lettering" : part !== "emblem" && part !== "accent" && part !== "optics") ||
        !supported(mesh, camera, rows) || !shape(mesh.geometry, bounds)?.native) return 0;
    // The narrow left lettering projects onto the *adjacent* lane two rows
    // ahead. The other dense relief is usually behind its immediate neighbour.
    const offset = surface === "Moulded_Lettering" ? 2 - stride : 1;
    let keep = 0;
    for (const slot of slots) {
      const i = slot * 16, j = this.cells[(this.cell(m, i) + offset) & (this.cells.length - 1)];
      if (j < 0 || !this.aligned(m, i) || this.color.getX(slot) !== 2 || this.color.getY(slot) !== 1 ||
          this.color.getZ(slot) !== 1 || !this.behind(m, i, j, bounds, this.panel)) slots[keep++] = slot;
    }
    const removed = slots.length - keep;
    slots.length = keep;
    return removed;
  }

  private behindPanel(m: ArrayLike<number>, i: number, b: ArrayLike<number>, panel: Box3,
    neighbours: number[], bounds: Box3) {
    const key = this.cell(m, i);
    for (const offset of neighbours) {
      const j = this.packedCells[(key + offset) & (this.packedCells.length - 1)];
      if (j >= 0 && this.behind(m, i, j, bounds, panel, b)) return true;
    }
    return false;
  }

  private fullPrefix(mesh: InstancedMesh, tail: NonNullable<Shape["tail"]>, back: InstancedMesh, panel: Box3,
    refine: boolean, partial: boolean) {
    const m = mesh.instanceMatrix.array, color = mesh.instanceColor!, b = back.instanceMatrix.array;
    // The original whole-draw test can exit at the first near-side exception.
    // For a split, search backwards from the far end (including any returns).
    for (let n = 0; n < mesh.count; n++) {
      const slot = partial ? mesh.count - 1 - n : n;
      const i = 16 * slot;
      if (!this.aligned(m, i) || color.getX(slot) !== 2 || color.getY(slot) !== 1 || color.getZ(slot) !== 1 ||
          !setAffineBounds(this.world, tail.bounds, m, i)) return mesh.count;
      if (!this.frustum.intersectsBox(this.world.expandByScalar(.04))) continue;
      if (this.behindPanel(m, i, b, panel, tail.neighbours, tail.bounds)) continue;
      // Two settling rows can cover the print together. Require one complete
      // witness per slab, not a loose collection of hits on separate corners.
      if (!refine || !tail.slabs) return slot + 1;
      for (const slab of tail.slabs) if (!this.behindPanel(m, i, b, panel, tail.neighbours, slab)) return slot + 1;
    }
    return 0;
  }

  /** Only touch private draw-list clones. In r183 opaque depth is present
   * before BOTH optical-rim passes. Never use a transmitting part as evidence. */
  renderPacked(draw: () => void, stats: MatrixDetailStats & { segmentTriangles: number }, refine: boolean,
    renderer?: WebGLRenderer, optical = false, auxiliary = false) {
    const { camera, rows, back } = this;
    if (!camera || !rows || !back || !this.details.size || this.restore.size || this.partial.active || !back.geometry.boundingBox ||
        !supported(back, camera, rows) || camera.parent || !camera.position.equals(this.eye) ||
        !this.currentProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).equals(this.projection)) return draw();
    const panel = shape(back.geometry, back.geometry.boundingBox)?.panel;
    if (!panel) return draw();
    this.indexPanels(back, camera);
    this.frustum.setFromProjectionMatrix(this.projection);
    const split = renderer && !this.yawSin && this.partial.supported(renderer, camera, back, rows);
    try {
      for (const [mesh, source] of this.details) {
        const g = mesh.geometry, surface = mesh.userData.surface;
        if (!isPackedDraw(g, source) || !g.boundingBox || mesh.castShadow || mesh.parent !== back.parent ||
            g.userData.surface !== surface || !supported(mesh, camera, rows, surface === "Optical_Edges" ? "opticalRim" : "matrix")) continue;
        const part = shape(g, g.boundingBox);
        if (!part?.native) continue;
        if (part.tail === undefined) part.tail = detailTail(surface, part);
        if (!part.tail) continue;
        const partial = !!split && (optical || surface !== "Optical_Edges");
        const first = this.fullPrefix(mesh, part.tail, back, panel, refine, partial);
        if (first) {
          if (partial && mesh.count - first >= 24)
            this.partial.prepare(mesh, source, rows, first, part.tail.start);
          continue;
        }
        this.restore.set(g, g.drawRange.count);
        g.drawRange.count = part.tail.start;
        stats.segmentTriangles += (part.index.count - part.tail.start) / 3 * mesh.count;
      }
      if (renderer && this.partial.active) this.partial.render(renderer, camera, back, rows, auxiliary, stats, draw);
      else draw();
    } finally {
      this.partial.clear();
      for (const [geometry, count] of this.restore) geometry.drawRange.count = count;
      this.restore.clear();
    }
  }
}
