import { BackSide, BufferAttribute, DoubleSide, DynamicDrawUsage, FrontSide, InstancedBufferAttribute, LessEqualDepth, Material,
  MeshNormalMaterial, NoBlending, NoToneMapping, VSMShadowMap, type BufferGeometry, type GeometryGroup, type InstancedMesh,
  type Object3D, type PerspectiveCamera, type WebGLRenderer, type WebGLRenderTarget } from "three";
import type { MusicArrayAppearance } from "./music-array-appearance";

export type MatrixDetailStats = { matrixDetailTriangles: number; matrixAuxiliaryTriangles: number; matrixDetailDraws: number };

const attributeName = "__musicMatrixDetailRows";
type Split = {
  geometry: BufferGeometry; material: Material; matrix: InstancedBufferAttribute; color: InstancedBufferAttribute;
  suffix: InstancedBufferAttribute; count: number; first: number; range: GeometryGroup; submitted: boolean; doubleRim: boolean;
};

// A normal-pass proxy is allowed to drop triangles. It must still use the
// original positions and an ordered subsequence of the exact index triples.
// Map the source cut to the selected cone's CURRENT range, not the whole IBO.
function proxyRange(g: BufferGeometry, split: Split) {
  const source = split.geometry, index = g.index, position = g.attributes.position;
  const { start, count } = g.drawRange;
  if (!index || !source.index || !(position instanceof BufferAttribute)) return;
  const old = source.attributes.position.array, ref = source.index.array, ids = index.array;
  if (old.length !== position.array.length) return;
  for (let i = 0; i < old.length; i++) if (old[i] !== position.array[i]) return;
  let keep = 0, j = 0;
  for (let i = start; i < start + count; i += 3) {
    while (j < ref.length && (ref[j] !== ids[i] || ref[j+1] !== ids[i+1] || ref[j+2] !== ids[i+2])) j += 3;
    if (j >= ref.length) return;
    if (j < split.range.count) keep += 3;
    j += 3;
  }
  return keep < count ? { start, count: keep } : undefined;
}

type Mapping = {
  source: BufferGeometry; start: number; count: number; cut: number; range?: GeometryGroup;
  sourceIndex: BufferAttribute; sourcePosition: BufferAttribute; sip: number; svp: number;
  position: BufferAttribute; index: BufferAttribute; pv: number; iv: number;
  vertices: BufferAttribute["array"]; indices: BufferAttribute["array"];
};

function knownNormals(m: Material, rows: MusicArrayAppearance) {
  if (!(m instanceof MeshNormalMaterial) || m.constructor !== MeshNormalMaterial || !m.visible || m.side !== FrontSide ||
      m.blending !== NoBlending || m.transparent || !m.depthWrite || !m.depthTest || m.depthFunc !== LessEqualDepth ||
      m.alphaHash || m.alphaTest || m.alphaToCoverage || m.stencilWrite || m.polygonOffset || m.clippingPlanes?.length ||
      m.wireframe || m.displacementMap || m.onBeforeRender !== Material.prototype.onBeforeRender) return false;
  const wrapper = rows.matrixWrapper(m);
  return wrapper?.originalHook === Material.prototype.onBeforeCompile &&
    wrapper.originalCacheKeyMethod === Material.prototype.customProgramCacheKey;
}

/** Preserve instance-major order: complete leading instances, then an exact
 * suffix of the same poses using the shorter index range. No readback, shader
 * change, logical-pool mutation, new geometry or per-instance draw loop. */
export class MusicMatrixGeometry {
  private readonly splits = new Map<Object3D, Split>();
  private readonly buffers = new WeakMap<BufferGeometry, InstancedBufferAttribute>();
  private readonly proxies = new WeakMap<BufferGeometry, Mapping>();

  get active() { return this.splits.size > 0; }
  clear() { this.splits.clear(); }

  supported(renderer: WebGLRenderer, camera: PerspectiveCamera, back: InstancedMesh, rows: MusicArrayAppearance) {
    return !renderer.xr.enabled && !renderer.clippingPlanes?.length && renderer.shadowMap.type !== VSMShadowMap &&
      renderer.capabilities.precision === "highp" && !renderer.capabilities.logarithmicDepthBuffer &&
      !renderer.capabilities.reversedDepthBuffer && !("isArrayCamera" in camera) && !Array.isArray(back.material) &&
      !!rows.matrixWrapper(back.material) && camera.near >= 5 && camera.far <= 300;
  }

  prepare(mesh: InstancedMesh, source: BufferGeometry, rows: MusicArrayAppearance, first: number, cut: number) {
    const { geometry, material, instanceColor: color, instanceMatrix: matrix, count } = mesh;
    if (!color || Array.isArray(material) || !rows.matrixWrapper(material) || !geometry.index ||
        !(matrix.array instanceof Float32Array) || !(color.array instanceof Float32Array) ||
        matrix.array.length !== matrix.count * 16 || color.array.length !== color.count * 3 ||
        ("previousInstanceMatrix" in mesh && mesh.previousInstanceMatrix) || source.hasAttribute(attributeName)) return;
    for (const name in source.attributes) {
      const a = source.attributes[name];
      if ("isInstancedBufferAttribute" in a || "isInterleavedBufferAttribute" in a) return;
    }
    // The proven far instances are neutral. Only reuse the near-prefix colour
    // pointer when every row that could feed the second draw is neutral too.
    for (let i = 0; i < first; i++) if (color.getX(i) !== 2 || color.getY(i) !== 1 || color.getZ(i) !== 1) return;

    let suffix = this.buffers.get(geometry);
    if (geometry.getAttribute(attributeName) !== suffix) return;
    if (!suffix) {
      // r183 WebGLObjects uploads geometry attributes before issuing draws;
      // WebGLGeometries removes their VBOs when this private clone retires.
      suffix = new InstancedBufferAttribute(new Float32Array(matrix.count * 16), 16).setUsage(DynamicDrawUsage);
      geometry.setAttribute(attributeName, suffix);
      this.buffers.set(geometry, suffix);
    }
    const size = (count-first)*16;
    suffix.array.set(matrix.array.subarray(first*16, count*16));
    let end = size;
    for (const range of suffix.updateRanges) end = Math.max(end, range.start + range.count);
    suffix.clearUpdateRanges(); suffix.addUpdateRange(0, end); suffix.needsUpdate = true;
    this.splits.set(mesh, { geometry, material, matrix, color, count, first, suffix,
      doubleRim: mesh.userData.surface === "Optical_Edges" && material.side === DoubleSide,
      range: { start: 0, count: cut }, submitted: false });
  }

  private normalRange(g: BufferGeometry, split: Split) {
    const position = g.attributes.position, index = g.index, { start, count } = g.drawRange;
    const sourceIndex = split.geometry.index, sourcePosition = split.geometry.attributes.position;
    if (!index || !sourceIndex || !(position instanceof BufferAttribute) || !(sourcePosition instanceof BufferAttribute) ||
        !(position.array instanceof Float32Array) || position.itemSize !== 3 || position.normalized ||
        "isInstancedBufferAttribute" in position || g.groups.length || g.morphAttributes.position ||
        index.itemSize !== 1 || index.normalized || g.hasAttribute("instanceMatrix") || g.hasAttribute("instanceColor") ||
        !(start >= 0 && count > 0 && start % 3 === 0 && count % 3 === 0 && start + count <= index.count)) return;
    const item = this.proxies.get(g);
    if (item?.source === split.geometry && item.cut === split.range.count && item.start === start && item.count === count &&
        item.sourceIndex === sourceIndex && item.sourcePosition === sourcePosition &&
        item.sip === sourceIndex.version && item.svp === sourcePosition.version &&
        item.position === position && item.index === index && item.pv === position.version && item.iv === index.version &&
        item.vertices === position.array && item.indices === index.array) return item.range;
    const range = proxyRange(g, split);
    this.proxies.set(g, { source: split.geometry, cut: split.range.count, start, count, range,
      sourceIndex, sourcePosition, sip: sourceIndex.version, svp: sourcePosition.version,
      position, index, pv: position.version, iv: index.version, vertices: position.array, indices: index.array });
    return range;
  }

  render(renderer: WebGLRenderer, camera: PerspectiveCamera, back: InstancedMesh, rows: MusicArrayAppearance,
    auxiliary: boolean, stats: MatrixDetailStats, draw: () => void) {
    const direct = renderer.renderBufferDirect, parent = back.parent, panel = back.geometry, wall = back.material;
    const toneMapping = renderer.toneMapping;
    const poses = back.instanceMatrix, colors = back.instanceColor, n = back.count;
    let written: WebGLRenderTarget | null = null, normal: Material | null = null;
    renderer.renderBufferDirect = (cam, scene, geometry, material, object, group) => {
      if (cam === camera && scene === parent && group === null) {
        if (object === back) {
          written = null;
          direct.call(renderer, cam, scene, geometry, material, object, group);
          const target = renderer.getRenderTarget();
          normal = scene.overrideMaterial;
          if (target?.depthBuffer && panel === geometry && poses === back.instanceMatrix && colors === back.instanceColor &&
              n === back.count && material.depthWrite && material.depthTest && material.depthFunc === LessEqualDepth &&
              (normal ? auxiliary && normal === material && knownNormals(normal, rows) : wall === material)) written = target;
          return;
        }
        const split = this.splits.get(object);
        if (split && written && scene.overrideMaterial === normal && renderer.getRenderTarget() === written &&
            (normal ? material === normal && split.submitted : material === split.material && geometry === split.geometry)) {
          const mesh = object as InstancedMesh, { matrix, color, count, first, suffix } = split;
          const range = geometry === split.geometry ? split.range : this.normalRange(geometry, split);
          if (range && geometry === mesh.geometry && matrix === mesh.instanceMatrix && color === mesh.instanceColor &&
              count === mesh.count && material.depthWrite && material.depthTest && material.depthFunc === LessEqualDepth) {
            try {
              mesh.count = first;
              direct.call(renderer, cam, scene, geometry, material, mesh, group);
              if (range.count) {
                mesh.count = count-first;
                mesh.instanceMatrix = suffix;
                direct.call(renderer, cam, scene, geometry, material, mesh, range);
                ++stats.matrixDetailDraws;
              }
              const end = Math.min(geometry.index!.count, geometry.drawRange.start + geometry.drawRange.count);
              const removed = (end-range.start-range.count)*(count-first)/3;
              if (normal) stats.matrixAuxiliaryTriangles += removed;
              else { split.submitted = true; stats.matrixDetailTriangles += removed; }
            } catch (error) {
              // r183 restores these only after a successful transmission pass.
              // Repair just the state lent to this interrupted colour draw.
              if (!normal) {
                if (split.doubleRim && material.side === BackSide) {
                  material.side = DoubleSide;
                  material.needsUpdate = true;
                }
                if (toneMapping !== NoToneMapping && renderer.toneMapping === NoToneMapping)
                  renderer.toneMapping = toneMapping;
              }
              throw error;
            } finally {
              mesh.instanceMatrix = matrix;
              mesh.count = count;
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
