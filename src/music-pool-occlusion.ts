import { Box3, BufferAttribute, DoubleSide, FrontSide, LessEqualDepth, Material, Matrix4,
  MeshPhysicalMaterial, NormalBlending, Object3D, REVISION, Scene, Vector3, WebGLCoordinateSystem,
  type BufferGeometry, type InstancedMesh, type PerspectiveCamera } from "three";
import type { MusicArrayAppearance } from "./music-array-appearance";
import { MUSIC_ARRAY_VIEW as layout } from "./music-display-layout.ts";
import { isShadingOnly } from "./music-transmission-reuse.ts";

const identity = new Matrix4();
const stride = 64;
const inset = .015;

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
};
const shapes = new WeakMap<BufferGeometry, Shape>();

function shape(g: BufferGeometry, bounds: Box3) {
  const { position, caseRestPosition: rest } = g.attributes, index = g.index;
  if (!(position instanceof BufferAttribute) || !(rest instanceof BufferAttribute) || !index ||
      !(position.array instanceof Float32Array) || position.itemSize !== 3 || rest.itemSize !== 3 ||
      !(index.array instanceof Uint16Array || index.array instanceof Uint32Array) ||
      position.array.length !== position.count * 3 || rest.array.length !== position.array.length || index.array.length !== index.count ||
      position.count !== rest.count || position.normalized || rest.normalized || index.normalized ||
      index.itemSize !== 1 || !index.count || index.count % 3 || g.groups.length || g.drawRange.start !== 0 ||
      !(g.drawRange.count >= index.count) || Math.hypot(Math.max(-bounds.min.x, bounds.max.x),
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

function supported(mesh: InstancedMesh, camera: PerspectiveCamera, rows: MusicArrayAppearance) {
  const { material: m, parent: scene, instanceMatrix: matrix, instanceColor: color, userData: u } = mesh;
  if (!(m instanceof MeshPhysicalMaterial) || !m.visible || m.constructor !== MeshPhysicalMaterial ||
      !m.allowOverride || !m.depthTest || m.depthFunc !== LessEqualDepth || !m.colorWrite || m.opacity !== 1 ||
      m.transmission !== 0 || m.alphaMap || m.alphaTest || m.alphaHash || m.alphaToCoverage || m.displacementMap ||
      m.clippingPlanes?.length || m.stencilWrite || m.polygonOffset || m.wireframe || m.precision != null ||
      m.blending !== NormalBlending || (m.side !== DoubleSide && m.side !== FrontSide) ||
      m.defines?.STANDARD !== "" || m.defines.PHYSICAL !== "" || Object.keys(m.defines).length !== 2 ||
      m.onBeforeRender !== Material.prototype.onBeforeRender || mesh.onBeforeRender !== Object3D.prototype.onBeforeRender ||
      mesh.onAfterRender !== Object3D.prototype.onAfterRender || u.rhineAlbumInfo ||
      !(scene instanceof Scene) || !scene.visible || scene.overrideMaterial || scene.onBeforeRender !== Scene.prototype.onBeforeRender ||
      !mesh.layers.test(camera.layers) || mesh.frustumCulled || mesh.children.length || !mesh.matrixWorld.equals(identity) ||
      !mesh.matrix.equals(identity) || !u.musicShell || !(u.caseRhineOptics || u.caseLayeredGlass) ||
      !mesh.geometry.userData.caseOwned || mesh.geometry.userData.casePart !== u.casePart ||
      matrix.itemSize !== 16 || matrix.meshPerAttribute !== 1 || matrix.normalized || !(matrix.array instanceof Float32Array) ||
      !color || color.itemSize !== 3 || color.meshPerAttribute !== 1 || color.normalized || color.count < mesh.count) return false;
  const wrapper = rows.matrixWrapper(m);
  if (!wrapper || !isShadingOnly(wrapper.originalHook)) return false;
  // Punk's clear tube may be *behind* an opaque panel; it can never be a panel.
  return m.transparent ? u.casePart === "optics" && u.caseThinWallTube && !m.depthWrite &&
    m.userData.caseTransmissionMode === "thin-wall" : m.depthWrite;
}

function rigid(m: ArrayLike<number>, j: number) {
  const c = m[j+5], s = m[j+6];
  return m[j] === 1 && !m[j+1] && !m[j+2] && !m[j+3] && !m[j+4] && !m[j+7] && !m[j+8] &&
    !m[j+11] && m[j+15] === 1 && c > .99 && c === m[j+10] && s === -m[j+9] && Math.abs(c*c + s*s - 1) < 1e-5;
}

// In the blocker's local frame, intersect all eight eye-to-box rays with the
// front rectangle. X is unchanged by pitch, so each Y/Z corner covers both X
// extrema. The box must lie strictly behind the panel; its projected convex
// hull then lies inside the inset rectangle, in every pass of this camera.
function covered(m: ArrayLike<number>, i: number, j: number, eye: Vector3, box: Box3, panel: Box3) {
  const c = m[j+5], s = m[j+6], inv = 1 / (c*c + s*s);
  const ex = eye.x - m[j+12], ey = eye.y - m[j+13], ez = eye.z - m[j+14];
  const yEye = (c*ey + s*ez)*inv, distance = (c*ez - s*ey)*inv - panel.max.z;
  if (!(distance > 10)) return false;
  const x = m[i+12] - m[j+12], x0 = x + box.min.x, x1 = x + box.max.x;
  for (let k = 0; k < 4; k++) {
    const y = k & 1 ? box.max.y : box.min.y, z = k & 2 ? box.max.z : box.min.z;
    const dy = m[i+13] - m[j+13] + m[i+5]*y - m[i+6]*z;
    const dz = m[i+14] - m[j+14] + m[i+6]*y + m[i+5]*z;
    const gap = panel.max.z - (c*dz - s*dy)*inv, localY = (c*dy + s*dz)*inv;
    const t = gap / (gap + distance), hitY = localY + (yEye - localY)*t;
    if (!(gap > .12 && hitY > panel.min.y + inset && hitY < panel.max.y - inset &&
        x0 + (ex - x0)*t > panel.min.x + inset && x1 + (ex - x1)*t < panel.max.x - inset)) return false;
  }
  return true;
}

/** MATRIX only. Consume the actual compact back list before any candidates.
 * Neither the logical pick pool nor the separate light list is modified. */
export class MusicPoolOcclusion {
  private camera?: PerspectiveCamera;
  private rows?: MusicArrayAppearance;
  private back?: InstancedMesh;
  private matrix?: InstancedMesh["instanceMatrix"];
  private color?: InstancedMesh["instanceColor"];
  private panel?: Box3;
  private readonly eye = new Vector3();
  private readonly cells = new Int32Array(16 * stride);
  private origin = 0;

  // Quantize relative to a live row: inspectionZ is exactly a half-cell.
  // Wrap seams and collisions can only miss a witness, never prove coverage.
  private cell(m: ArrayLike<number>, j: number) {
    return Math.round((m[j+12] - m[this.origin+12]) / layout.columnSpacing) * stride +
      Math.round((m[j+14] - m[this.origin+14]) / layout.rowSpacing);
  }

  beginFrame(camera?: PerspectiveCamera, rows?: MusicArrayAppearance) {
    this.back = this.matrix = this.color = this.panel = undefined;
    this.camera = undefined;
    this.rows = rows;
    if (!camera || !rows || REVISION !== "183" || !camera.isPerspectiveCamera || camera.parent ||
        camera.coordinateSystem !== WebGLCoordinateSystem || !(camera.matrixWorld.determinant() > 0)) return;
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    const p = camera.projectionMatrix.elements, { near, far } = camera;
    if (near >= 1 && far <= 500 && far > near && p.every(Number.isFinite) && p[0] > 0 && p[5] > 0 && !p[1] && !p[2] && !p[3] &&
        !p[4] && !p[6] && !p[7] && p[11] === -1 && !p[12] && !p[13] && !p[15] &&
        p[10] === -(far + near) / (far - near) && p[14] === -2 * far * near / (far - near)) this.camera = camera;
  }

  filter(mesh: InstancedMesh, bounds: Box3, slots: number[]) {
    const { camera, rows } = this;
    if (!camera || !rows || !slots.length) return 0;
    const { casePart: part, caseRhineOptics: rhine, surface } = mesh.userData;
    const m = mesh.instanceMatrix.array, eye = this.eye;
    if (part === "back") {
      if (!supported(mesh, camera, rows)) return 0;
      const panel = shape(mesh.geometry, bounds)?.panel;
      if (!panel) return 0;
      this.panel = panel;
      this.back = mesh;
      // The packer may replace these properties on the back mesh immediately.
      this.matrix = mesh.instanceMatrix;
      this.color = mesh.instanceColor!;
      this.cells.fill(-1);
      this.origin = slots[0] * 16;
      const view = camera.matrixWorldInverse.elements;
      for (const slot of slots) {
        const j = slot * 16;
        const depth = view[2]*(eye.x - m[j+12]) + view[6]*(eye.y - m[j+13]) + view[10]*(eye.z - m[j+14]);
        if (depth > camera.near + 5 && depth < camera.far - 5 && rigid(m, j) &&
            this.color.getX(slot) === 2 && this.color.getY(slot) === 1 && this.color.getZ(slot) === 1)
          this.cells[this.cell(m, j) & (this.cells.length - 1)] = j;
      }
      return 0;
    }
    if (!this.back?.visible || !this.back.count || !this.panel || !this.color || this.back.parent !== mesh.parent ||
        Array.isArray(this.back.material) || !this.back.material.visible || mesh.instanceMatrix !== this.matrix ||
        mesh.instanceColor !== this.color || (rhine ? surface !== "Carbon_Ink" && surface !== "Internal_Ceramic" &&
          surface !== "Moulded_Lettering" : part !== "emblem" && part !== "accent" && part !== "optics") ||
        !supported(mesh, camera, rows) || !shape(mesh.geometry, bounds)?.native) return 0;
    // The narrow left lettering projects onto the *adjacent* lane two rows
    // ahead. The other dense relief is usually behind its immediate neighbour.
    const offset = surface === "Moulded_Lettering" ? 2 - stride : 1;
    let keep = 0;
    for (const slot of slots) {
      const i = slot * 16, j = this.cells[(this.cell(m, i) + offset) & (this.cells.length - 1)];
      if (j < 0 || !rigid(m, i) || this.color.getX(slot) !== 2 || this.color.getY(slot) !== 1 ||
          this.color.getZ(slot) !== 1 || !covered(m, i, j, eye, bounds, this.panel)) slots[keep++] = slot;
    }
    const removed = slots.length - keep;
    slots.length = keep;
    return removed;
  }
}
