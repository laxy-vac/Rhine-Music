import { Box3, EqualDepth, LessEqualDepth, Material, Matrix4, MeshBasicMaterial, NoBlending, Vector3, Vector4, VSMShadowMap,
  type BufferGeometry, type GeometryGroup, type InstancedMesh, type PerspectiveCamera,
  type WebGLRenderer, type WebGLRenderTarget } from "three";
import type { MusicArrayAppearance } from "./music-array-appearance";
import { MUSIC_SHELF_VIEW } from "./music-display-layout.ts";
import { isPackedDraw } from "./music-instance-draw-list.ts";
import { shelfProof as proof } from "./music-pool-occlusion.ts";

type Stats = { shelfDetailTriangles: number; shelfDetailDraws: number };
type Frame = {
  back: InstancedMesh; text: InstancedMesh; slots: readonly number[]; keep: readonly number[];
  camera: PerspectiveCamera; rows: MusicArrayAppearance;
};
type Piece = {
  mesh: InstancedMesh; source: BufferGeometry; material: Material; prefix: GeometryGroup; suffix: GeometryGroup;
};

// The remaining lettering is an already uploaded, ordered sub-list. It can
// also carry the bottom-left screw and its engraved rings, but *only* if the
// actual omitted rows pass an independent, larger coverage proof below.
export class MusicShelfGeometry {
  private frame?: Frame;
  private readonly pieces: Piece[] = [];
  private readonly full = new Box3();
  private readonly tail = new Box3();
  private readonly eye = new Vector3();
  private readonly view = new Matrix4();
  private readonly projection = new Matrix4();
  private readonly viewport = new Vector4();
  private readonly rays = new Float64Array(4 * 9 * MUSIC_SHELF_VIEW.slots);

  reset(stats: Stats) {
    this.frame = undefined;
    this.pieces.length = 0;
    stats.shelfDetailTriangles = stats.shelfDetailDraws = 0;
  }

  prepare(meshes: readonly InstancedMesh[], slots: readonly number[], subset: { mesh: InstancedMesh; slots: readonly number[] },
    camera: PerspectiveCamera, rows: MusicArrayAppearance) {
    if (!subset.slots.length || slots.length - subset.slots.length < 20 || slots.length * 4 > this.rays.length) return;
    let back: InstancedMesh | undefined;
    for (const mesh of meshes) {
      const { surface, casePart } = mesh.userData;
      if (surface === "Optical_Diffuser") back = mesh;
      if (Array.isArray(mesh.material)) continue;
      if ((surface === "Case_Engraving" && casePart === "trim") ||
          (surface === "Case_Engraving_Highlight" && casePart === "trimHighlight") ||
          (surface === "Titanium_Fasteners" && casePart === "fasteners"))
        this.pieces.push({ mesh, source: mesh.geometry, material: mesh.material,
          prefix: { start: 0, count: 0 }, suffix: { start: 0, count: 0 } });
    }
    if (!back || this.pieces.length !== 3) return;
    this.view.copy(camera.matrixWorldInverse);
    this.projection.copy(camera.projectionMatrix);
    this.eye.copy(camera.position);
    this.frame = { back, text: subset.mesh, slots, keep: subset.slots, camera, rows };
  }

  private eligible({ back, text, camera, rows, slots, keep }: Frame) {
    const wall = proof.supported(back, camera, rows, "shelf");
    const donor = proof.supported(text, camera, rows, "shelf");
    if (!wall || !donor || wall.fullCoverage !== donor.fullCoverage || back.count !== slots.length || text.count !== keep.length ||
        !keep.length || !text.geometry.boundingBox || !proof.shape(text.geometry, text.geometry.boundingBox)?.native ||
        back.parent !== text.parent || !back.geometry.boundingBox || !this.eye.equals(camera.position) ||
        !this.projection.equals(camera.projectionMatrix) || !this.view.equals(camera.matrixWorldInverse)) return false;
    const panel = proof.shape(back.geometry, back.geometry.boundingBox)?.panel;
    if (!panel) return false;
    this.full.makeEmpty(); this.tail.makeEmpty();
    for (const piece of this.pieces) {
      const { mesh, source, prefix, suffix } = piece, g = mesh.geometry;
      const row = proof.supported(mesh, camera, rows, "shelf");
      if (!row || wall.fullCoverage !== row.fullCoverage || mesh.material !== piece.material ||
          !mesh.userData.caseRhineOptics || mesh.castShadow ||
          mesh.parent !== back.parent || mesh.count !== back.count || mesh.instanceMatrix !== back.instanceMatrix ||
          mesh.instanceColor !== back.instanceColor || !g.boundingBox || g.userData.surface !== mesh.userData.surface ||
          (g !== source && !isPackedDraw(g, source)) || source.drawRange.start !== 0 ||
          !(source.drawRange.count >= (source.index?.count ?? Infinity)) || source.groups.length) return false;
      // The borrowed row must describe every instance input. In particular,
      // never borrow a logical Hi-Res rail, atlas, morph or custom attribute.
      for (const name in source.attributes) {
        const a = source.attributes[name];
        if ("isInstancedBufferAttribute" in a || "isInterleavedBufferAttribute" in a) return false;
      }
      const part = proof.shape(g, g.boundingBox);
      if (!part?.native) return false;
      if (part.tail === undefined) part.tail = proof.detailTail(mesh.userData.surface, part);
      if (!part.tail) return false;
      prefix.count = suffix.start = part.tail.start;
      suffix.count = part.index.count - suffix.start;
      this.tail.union(part.tail.bounds);
      this.full.union(part.letteringBounds ??= new Box3().setFromBufferAttribute(part.position));
    }
    const { min, max } = this.full;
    return Math.hypot(Math.max(-min.x, max.x), Math.max(-min.y, max.y), Math.max(-min.z, max.z)) < 5 &&
      this.verifyRows(back, text, slots, keep, panel, wall.fullCoverage, camera);
  }

  private verifyRows(back: InstancedMesh, text: InstancedMesh, slots: readonly number[], keep: readonly number[],
    panel: Box3, fullCoverage: boolean, camera: PerspectiveCamera) {
    const m = back.instanceMatrix.array, color = back.instanceColor!.array;
    const t = text.instanceMatrix.array, tint = text.instanceColor!.array;
    const eye = this.eye, v = this.view.elements, { min, max } = this.full, tail = this.tail, rays = this.rays;
    let next = keep.length - 1;
    for (let row = slots.length - 1; row >= 0; --row) {
      const i = row * 16, c = row * 3, x = eye.x - m[i+12], y = eye.y - m[i+13], z = eye.z - m[i+14];
      const depth = v[2]*x + v[6]*y + v[10]*z;
      // All denominators in the slope test below exceed 1/3 of the ray
      // length, even at the farthest corner of a radius-five shell.
      const limit = 3 * (Math.min(y, z) - 5) - 5;
      if (!(depth > camera.near + 5 && depth < camera.far - 5 && x > 10 && limit > 0 && x*x + y*y + z*z < limit*limit &&
          m[i+5] === 1 && m[i+6] === 0 && proof.rigid(m, i) && color[c+2] === 1)) return false;
      if (next >= 0 && slots[row] === keep[next]) {
        for (let n = 0; n < 16; n++) if (m[i+n] !== t[16*next+n]) return false;
        if (color[c] !== tint[3*next] || color[c+1] !== tint[3*next+1] || tint[3*next+2] !== 1) return false;
        --next;
        // Drawing the tails last only swaps this tail with later prefixes.
        // Require disjoint projections, *not* merely unequal object depths.
        // In this octant the extrema of each ray slope are at box corners.
        // Separation in X/Z, Y/Z or X/Y excludes a common perspective ray.
        const left = (x-tail.max.x)/(z-tail.min.z) - .0005, right = (x-tail.min.x)/(z-tail.max.z) + .0005;
        const bottom = (y-tail.max.y)/(z-tail.min.z) - .0005, diagonal = (x-tail.min.x)/(y-tail.max.y) + .0005;
        for (let j = (row+1)*4; j < slots.length*4; j += 4)
          if (!(rays[j] > right || rays[j+1] < left || rays[j+2] < bottom || rays[j+3] > diagonal)) return false;
      } else {
        if (!row || slots[row] !== slots[row-1]+1 || slots[row] % MUSIC_SHELF_VIEW.slots === 0 ||
            m[i+12] !== m[i-4] || Math.abs(m[i-2] - m[i+14] - MUSIC_SHELF_VIEW.rowSpacing) > 1e-4 ||
            !proof.safeShelfAlpha(color[c], fullCoverage) || color[c] !== color[c-3] || color[c+1] !== color[c-2] ||
            !proof.covered(m, i, i-16, eye, tail, panel)) return false;
      }
      rays[4*row] = (x-max.x)/(z-min.z); rays[4*row+1] = (x-min.x)/(z-max.z);
      rays[4*row+2] = (y-min.y)/(z-max.z); rays[4*row+3] = (x-max.x)/(y-min.y);
    }
    return next === -1;
  }

  render(renderer: WebGLRenderer, draw: () => void, stats: Stats) {
    const frame = this.frame;
    this.frame = undefined;
    if (!frame || renderer.xr.enabled || renderer.clippingPlanes?.length || renderer.shadowMap.type === VSMShadowMap ||
        renderer.capabilities.precision !== "highp" || renderer.capabilities.logarithmicDepthBuffer ||
        renderer.capabilities.reversedDepthBuffer || !this.eligible(frame)) return draw();
    const { back, text, camera, rows } = frame, parent = back.parent, direct = renderer.renderBufferDirect;
    const matrix = back.instanceMatrix, color = back.instanceColor, count = back.count, wall = back.material;
    const shortMatrix = text.instanceMatrix, shortColor = text.instanceColor, shortCount = text.count;
    let primed: WebGLRenderTarget | null = null, written: WebGLRenderTarget | null = null;
    renderer.renderBufferDirect = (cam, scene, geometry, material, object, group) => {
      if (cam === camera && scene === parent && !scene.overrideMaterial && group === null) {
        if (object === back && geometry === back.geometry && back.instanceMatrix === matrix && back.instanceColor === color && back.count === count) {
          const target = renderer.getRenderTarget();
          direct.call(renderer, cam, scene, geometry, material, object, group);
          // Mixed rows may first draw a colourless panel, then shade at Equal.
          // Only the real depth writer on the SAME target can back a suffix.
          written = null;
          if (material === wall) {
            const depth = material.depthWrite && material.depthFunc === LessEqualDepth;
            const equal = !material.depthWrite && material.depthFunc === EqualDepth && primed === target;
            primed = null;
            if (target?.depthBuffer && target.samples === 4 && (depth || equal)) {
              // Slope separation .0005 implies sin(angle) > .0005/9. Require
              // > .3 physical pixels of clearance before moving any triangles.
              const vp = renderer.getCurrentViewport(this.viewport), p = this.projection.elements;
              if (vp.z * p[0] >= 12000 && vp.w * p[5] >= 12000) written = target;
            }
          } else primed = isPanelPrime(material, back, rows) ? target : null;
          return;
        }
        if (written && (object === this.pieces[0].mesh || object === this.pieces[1].mesh || object === this.pieces[2].mesh)) {
          for (const { mesh, prefix, suffix, material: original } of this.pieces) {
            if (object !== mesh || original !== material || mesh.material !== original || !material.depthWrite ||
                mesh.geometry !== geometry || mesh.instanceMatrix !== matrix || mesh.instanceColor !== color ||
                mesh.count !== count || renderer.getRenderTarget() !== written) continue;
            // r183 intersects this per-call group with drawRange. The same
            // geometry, VAO, shader and triangle order are retained. Three has
            // already uploaded both pools when it built the camera render list.
            direct.call(renderer, cam, scene, geometry, material, mesh, prefix);
            try {
              mesh.instanceMatrix = shortMatrix; mesh.instanceColor = shortColor; mesh.count = shortCount;
              direct.call(renderer, cam, scene, geometry, material, mesh, suffix);
              stats.shelfDetailTriangles += (count - shortCount) * suffix.count / 3;
              ++stats.shelfDetailDraws;
            } finally {
              mesh.instanceMatrix = matrix; mesh.instanceColor = color; mesh.count = count;
            }
            return;
          }
        }
      }
      direct.call(renderer, cam, scene, geometry, material, object, group);
    };
    try { draw(); }
    finally { renderer.renderBufferDirect = direct; }
  }
}

function isPanelPrime(m: Material, back: InstancedMesh, rows: MusicArrayAppearance) {
  if (!(m instanceof MeshBasicMaterial) || Array.isArray(back.material) || m.side !== back.material.side ||
      m.colorWrite || !m.depthTest || !m.depthWrite || m.depthFunc !== LessEqualDepth || m.blending !== NoBlending ||
      m.alphaHash || m.alphaTest || m.alphaToCoverage || m.polygonOffset || m.wireframe || m.stencilWrite ||
      m.clippingPlanes?.length || m.transparent) return false;
  const wrapper = rows.shelfWrapper(m);
  return !!wrapper && !wrapper.fullCoverage && wrapper.originalHook === Material.prototype.onBeforeCompile &&
    wrapper.originalCacheKeyMethod === Material.prototype.customProgramCacheKey;
}
