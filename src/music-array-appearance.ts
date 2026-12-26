import * as THREE from "three";
import { isShadingOnly, sameBackFaceCoverage } from "./music-transmission-reuse.ts";
import { MusicShelfBatches } from "./music-shelf-batches.ts";

type AppearanceShader = Parameters<THREE.Material["onBeforeCompile"]>[0];

type MaterialWrapper = {
  fullCoverage: boolean;
  tint: boolean;
  hook: THREE.Material["onBeforeCompile"];
  cacheKey: THREE.Material["customProgramCacheKey"];
  originalHook: THREE.Material["onBeforeCompile"];
  originalCacheKeyMethod: THREE.Material["customProgramCacheKey"];
};

const VERSION = "music-array-appearance-v8";
const VERTEX_DECLARATION_MARKER = "MUSIC_ARRAY_APPEARANCE_VERTEX_DECLARATION_V4";
const VERTEX_VALUE_MARKER = "MUSIC_ARRAY_APPEARANCE_VERTEX_VALUE_V4";
const VERTEX_COLOR_MARKER = "MUSIC_ARRAY_APPEARANCE_VERTEX_COLOR_V4";
const VERTEX_WORLD_MARKER = "MUSIC_ARRAY_APPEARANCE_VERTEX_WORLD_V4";
const FRAGMENT_MARKER = "MUSIC_ARRAY_APPEARANCE_FRAGMENT_V4";

// The highest 4x4 Bayer threshold is 15.5 / 16. Leave half a step for
// attribute rounding and interpolation: a settling spring need not reach 1.
export const FULL_ROW_ALPHA = 63 / 64;
// Even the lowest threshold (0.5 / 16) rejects these rows. Leave room for
// Float32 packing, interpolation and devices using reduced varying precision.
export const EMPTY_ROW_ALPHA = 1 / 32 - 1 / 1024;

// The R8 mask is quantized before MSAA resolve. Multiples of 1/256, and the
// averages of four of them, are exact in the scene's half-float alpha channel.
export const PACKED_ROW_ALPHA = "1.0 - roundEven(vMusicArrayAlphaTint.y * 255.0) / 256.0";

/** Prime glass and broad opaque panels, not dense lettering or small fittings.
 * The area/triangle heuristic affects cost only, never visibility or detail. */
function benefitsFromDepth(mesh: THREE.InstancedMesh, material: THREE.MeshPhysicalMaterial): boolean {
  if (material.transmission > 0) return true;
  const geometry = mesh.geometry, box = geometry.boundingBox;
  if (!box) return false;
  const x = box.max.x - box.min.x, y = box.max.y - box.min.y, z = box.max.z - box.min.z;
  const area = Math.max(x * y, x * z, y * z);
  const triangles = (geometry.index?.count ?? geometry.getAttribute("position")?.count ?? Infinity) / 3;
  return area > 0 && triangles <= 96 * area;
}

/**
 * Carries per-instance row styling and shares ordered alpha discard with depth
 * passes. MusicArrayFadePass applies colour once after glass and output compose.
 */
export class MusicArrayAppearance {
  private readonly pageColor = new THREE.Color();
  private readonly submersionEnabledUniform = { value: 0 };
  private readonly submersionGroundYUniform = { value: 0 };
  private readonly packRowTint = { value: false };
  private readonly coverageMaterials = new Map<THREE.Side, THREE.MeshBasicMaterial>();
  private readonly shelfBatches = new MusicShelfBatches();
  splitCoverage = true;
  solidDraws = 0;
  private readonly wrappers = new WeakMap<THREE.Material, MaterialWrapper>();
  private readonly instanceAttributes = new WeakMap<THREE.InstancedMesh, THREE.InstancedBufferAttribute>();
  private readonly dirtyInstanceAttributes = new WeakSet<THREE.InstancedMesh>();
  private readonly assignedDepthMeshes = new Set<THREE.InstancedMesh>();
  private depthMaterial?: THREE.MeshDepthMaterial;

  constructor(background: THREE.Color) {
    this.setBackground(background);
  }

  setBackground(color: THREE.Color): void {
    this.pageColor.copy(color);
  }

  setSubmersion(enabled: boolean, groundY: number): void {
    this.submersionEnabledUniform.value = enabled ? 1 : 0;
    this.submersionGroundYUniform.value = Number.isFinite(groundY) ? groundY : 0;
  }

  /** Shared by the album casters and the rack. Never specialize it per mesh. */
  setShadowCoverage(fullCoverage: boolean): void {
    if (this.depthMaterial) this.patchAuxiliary(this.depthMaterial, fullCoverage);
  }

  get backgroundColor() { return this.pageColor; }

  setPackingRowTint(enabled: boolean) { this.packRowTint.value = enabled; }

  matrixWrapper(material: THREE.Material, allowPackedTint = false): Readonly<MaterialWrapper> | undefined {
    const row = this.wrappers.get(material);
    return row?.fullCoverage && (!row.tint || allowPackedTint) && row.hook === material.onBeforeCompile &&
      row.cacheKey === material.customProgramCacheKey ? row : undefined;
  }

  /** A shelf may have fractional coverage. Its caller must prove that the
   * occluder covers the same samples, not just the same screen rectangle. */
  shelfWrapper(material: THREE.Material): Readonly<MaterialWrapper> | undefined {
    const row = this.wrappers.get(material);
    return row?.tint && row.hook === material.onBeforeCompile && row.cacheKey === material.customProgramCacheKey
      ? row : undefined;
  }

  supportsRowTint(material: THREE.Material): boolean {
    return !!this.shelfWrapper(material) &&
      (material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial ||
        material instanceof THREE.MeshLambertMaterial);
  }

  /** The case, insert, label and badge share each logical slot's alpha, tint
   * and emergence flag. UVs, lettering and format attributes remain separate. */
  bindShellRows(meshes: readonly THREE.InstancedMesh[]) {
    const first = meshes[0];
    if (!first) return;
    const shared = this.ensureInstanceAttribute(first);
    for (let i = 1; i < meshes.length; i++) {
      const mesh = meshes[i];
      if (mesh.instanceMatrix.count !== shared.count || mesh.instanceColor === shared) continue;
      mesh.instanceColor = shared;
      this.instanceAttributes.set(mesh, shared);
    }
    return shared;
  }

  prepare(mesh: THREE.InstancedMesh, fullCoverage = false, tint = !fullCoverage): void {
    this.ensureInstanceAttribute(mesh);

    if (mesh.castShadow && !mesh.customDepthMaterial) {
      const depthMaterial = this.getDepthMaterial();
      mesh.customDepthMaterial = depthMaterial;
      this.assignedDepthMeshes.add(mesh);
    }

    if (Array.isArray(mesh.material)) {
      for (const material of mesh.material) this.patchAuxiliary(material, fullCoverage, tint);
    } else {
      this.patchAuxiliary(mesh.material, fullCoverage, tint);
    }
  }

  write(mesh: THREE.InstancedMesh, index: number, alpha: number, tint: number, extra = false): void {
    const capacity = mesh.instanceMatrix.count;
    if (!Number.isInteger(index) || index < 0 || index >= capacity) return;

    let instanceColor = this.instanceAttributes.get(mesh);
    if (!instanceColor || mesh.instanceColor !== instanceColor || instanceColor.count !== capacity) {
      this.prepare(mesh);
      instanceColor = this.instanceAttributes.get(mesh);
    }
    if (!instanceColor) return;

    const offset = index * 3;
    const values = instanceColor.array;
    let changed = false;
    const alphaValue = Math.fround(1 + THREE.MathUtils.clamp(alpha, 0, 1));
    if (!Object.is(values[offset], alphaValue)) { values[offset] = alphaValue; changed = true; }
    const tintValue = Math.fround(1 + THREE.MathUtils.clamp(tint, 0, 1));
    if (!Object.is(values[offset + 1], tintValue)) { values[offset + 1] = tintValue; changed = true; }
    const extraValue = 1 + Number(extra);
    if (!Object.is(values[offset + 2], extraValue)) { values[offset + 2] = extraValue; changed = true; }
    if (changed) this.dirtyInstanceAttributes.add(mesh);
  }

  finish(mesh: THREE.InstancedMesh, fullCoverage = false, tint = !fullCoverage): void {
    this.prepare(mesh, fullCoverage, tint);
    if (!this.dirtyInstanceAttributes.delete(mesh)) return;
    const instanceColor = this.instanceAttributes.get(mesh);
    if (instanceColor && mesh.instanceColor === instanceColor) {
      instanceColor.needsUpdate = true;
    }
  }

  /** A lane pool reserves enough room for the largest layout, but only its
   * active prefix is rewritten. A hidden draw can leave an older range pending. */
  finishRack(mesh: THREE.InstancedMesh): void {
    const changed = this.dirtyInstanceAttributes.has(mesh);
    this.finish(mesh);
    if (!mesh.count) return;
    const mark = (attribute: THREE.InstancedBufferAttribute) => {
      let end = mesh.count * attribute.itemSize;
      for (const range of attribute.updateRanges) end = Math.max(end, range.start + range.count);
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, end);
    };
    mark(mesh.instanceMatrix);
    mesh.instanceMatrix.needsUpdate = true;
    if (changed && mesh.instanceColor) mark(mesh.instanceColor);
  }

  private coverageMaterial(side: THREE.Side): THREE.MeshBasicMaterial {
    let material = this.coverageMaterials.get(side);
    if (!material) {
      material = new THREE.MeshBasicMaterial({ side, colorWrite: false, blending: THREE.NoBlending });
      this.patchAuxiliary(material);
      this.coverageMaterials.set(side, material);
    }
    return material;
  }

  /** Prime depth per draw, not for the whole scene: Three needs the actual
   * intermediate colours for refraction. Repeating the same row test in the
   * colour draw also preserves holes where another surface ties at this depth. */
  renderMixedRows(renderer: THREE.WebGLRenderer, meshes: readonly THREE.InstancedMesh[], render: () => void,
    shelfCamera?: THREE.Camera): void {
    this.solidDraws = 0;
    if (renderer.capabilities.logarithmicDepthBuffer || renderer.capabilities.reversedDepthBuffer) return render();
    const primed = new Map<THREE.Object3D, THREE.MeshPhysicalMaterial>();
    for (const mesh of meshes) {
      const material = mesh.material, color = mesh.instanceColor;
      if (!mesh.visible || !mesh.count || !color || color.meshPerAttribute !== 1 || mesh.count > color.count ||
          !(material instanceof THREE.MeshPhysicalMaterial) || !material.visible || material.transparent ||
          !material.depthWrite || !material.depthTest || material.depthFunc !== THREE.LessEqualDepth ||
          !material.colorWrite || material.alphaTest || material.alphaHash || material.alphaToCoverage ||
          material.stencilWrite || material.polygonOffset || material.displacementMap || material.wireframe ||
          material.clippingPlanes?.length || mesh.morphTexture || material.precision != null ||
          (material.blending !== THREE.NormalBlending && material.blending !== THREE.NoBlending) ||
          mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender ||
          material.onBeforeRender !== THREE.Material.prototype.onBeforeRender) continue;
      const wrapper = this.wrappers.get(material);
      if (!wrapper || wrapper.fullCoverage || wrapper.hook !== material.onBeforeCompile ||
          wrapper.cacheKey !== material.customProgramCacheKey || !isShadingOnly(wrapper.originalHook) ||
          !benefitsFromDepth(mesh, material)) continue;
      primed.set(mesh, material);
    }
    if (!primed.size) return render();

    const owner = meshes[0];
    const split = this.splitCoverage && shelfCamera && owner && primed.has(owner) && owner.layers.test(shelfCamera.layers) &&
      owner.parent?.visible && owner.userData.caseRhineOptics && !renderer.xr.enabled && !renderer.clippingPlanes?.length &&
      renderer.capabilities.precision === "highp" && this.shelfBatches.prepare(owner, 1 + FULL_ROW_ALPHA);
    const direct = renderer.renderBufferDirect;
    renderer.renderBufferDirect = (camera, scene, geometry, material, object, group) => {
      // Never prime shadow copies, override passes or a non-MSAA destination.
      const target = renderer.getRenderTarget();
      if (primed.get(object) !== material || !target?.depthBuffer || target.samples !== 4)
        return direct.call(renderer, camera, scene, geometry, material, object, group);
      const shade = (solid: boolean) => {
        if (solid) {
          // The solid variant still packs row tint. Only the redundant Bayer
          // test and its depth prime disappear. Reuse the warmed program.
          this.patchAuxiliary(material, true, true);
          try {
            direct.call(renderer, camera, scene, geometry, material, object, group);
            this.solidDraws++;
          } finally { this.patchAuxiliary(material, false, true); }
          return;
        }
        // Double-sided glass is first drawn back-only. Match the actual side.
        direct.call(renderer, camera, scene, geometry, this.coverageMaterial(material.side), object, group);
        const write = material.depthWrite, func = material.depthFunc;
        try {
          material.depthWrite = false;
          material.depthFunc = THREE.EqualDepth;
          direct.call(renderer, camera, scene, geometry, material, object, group);
        } finally {
          material.depthWrite = write;
          material.depthFunc = func;
        }
      };
      if (split && camera === shelfCamera && !scene.overrideMaterial && object instanceof THREE.InstancedMesh &&
          object.geometry === geometry && object.material === material && object.userData.caseRhineOptics &&
          this.shelfWrapper(material) && this.shelfBatches.render(object, shade)) return;
      shade(false);
    };
    try { render(); }
    finally {
      renderer.renderBufferDirect = direct;
      if (split) this.shelfBatches.clear();
    }
  }

  release(mesh: THREE.InstancedMesh): void {
    this.assignedDepthMeshes.delete(mesh);
    this.dirtyInstanceAttributes.delete(mesh);
    if (this.depthMaterial && mesh.customDepthMaterial === this.depthMaterial) {
      mesh.customDepthMaterial = undefined;
    }
    this.instanceAttributes.delete(mesh);
  }

  patchAuxiliary(material: THREE.Material, fullCoverage = false, tint = !fullCoverage): void {
    const previous = this.wrappers.get(material);
    if (
      previous &&
      material.onBeforeCompile === previous.hook &&
      material.customProgramCacheKey === previous.cacheKey
    ) {
      if (previous.fullCoverage !== fullCoverage || previous.tint !== tint) {
        previous.fullCoverage = fullCoverage;
        previous.tint = tint;
        material.needsUpdate = true;
      }
      return;
    }

    const originalHook = material.onBeforeCompile;
    const originalCacheKeyMethod = material.customProgramCacheKey;
    const originalCacheKey = originalCacheKeyMethod.bind(material);
    const hook: THREE.Material["onBeforeCompile"] = (shader, renderer) => {
      originalHook.call(material, shader, renderer);
      this.patchShader(shader, wrapper.fullCoverage, wrapper.tint);
      // Three shares the last uniform table among a material's cached variants.
      // Keep the binding even in MATRIX, but compile out its tint varying/math.
      shader.uniforms.musicPackRowTint = this.packRowTint;
      if (material.colorWrite && !material.transparent && this.supportsRowTint(material) &&
          shader.vertexShader.includes(VERTEX_VALUE_MARKER) && shader.fragmentShader.includes("#include <opaque_fragment>") &&
          (wrapper.fullCoverage || shader.fragmentShader.includes(FRAGMENT_MARKER))) {
        shader.fragmentShader = "uniform bool musicPackRowTint;\n" +
          (wrapper.fullCoverage ? "varying vec2 vMusicArrayAlphaTint;\n" : "") +
          shader.fragmentShader.replace("#include <opaque_fragment>", `#include <opaque_fragment>
            #ifdef OPAQUE
              if (musicPackRowTint) gl_FragColor.a = ${PACKED_ROW_ALPHA};
            #endif`);
      }
    };
    const cacheKey: THREE.Material["customProgramCacheKey"] = () =>
      `${originalCacheKey()}-${VERSION}${wrapper.fullCoverage ? "-full" : ""}${wrapper.tint ? "-tint" : ""}`;
    const wrapper: MaterialWrapper = { fullCoverage, tint, hook, cacheKey, originalHook, originalCacheKeyMethod };

    material.onBeforeCompile = sameBackFaceCoverage(hook, originalHook);
    material.customProgramCacheKey = cacheKey;
    material.needsUpdate = true;
    this.wrappers.set(material, wrapper);
  }

  unpatch(material: THREE.Material): void {
    const wrapper = this.wrappers.get(material);
    if (!wrapper) return;

    this.wrappers.delete(material);
    if (
      material.onBeforeCompile !== wrapper.hook ||
      material.customProgramCacheKey !== wrapper.cacheKey
    ) {
      return;
    }

    material.onBeforeCompile = wrapper.originalHook;
    material.customProgramCacheKey = wrapper.originalCacheKeyMethod;
    material.needsUpdate = true;
  }

  dispose(): void {
    for (const material of this.coverageMaterials.values()) material.dispose();
    this.coverageMaterials.clear();
    if (this.depthMaterial) {
      for (const mesh of this.assignedDepthMeshes) {
        if (mesh.customDepthMaterial === this.depthMaterial) {
          mesh.customDepthMaterial = undefined;
        }
      }
      this.assignedDepthMeshes.clear();
      this.depthMaterial.dispose();
      this.depthMaterial = undefined;
    }
  }

  private ensureInstanceAttribute(mesh: THREE.InstancedMesh): THREE.InstancedBufferAttribute {
    const capacity = mesh.instanceMatrix.count;
    let attribute = this.instanceAttributes.get(mesh);
    if (!attribute || mesh.instanceColor !== attribute || attribute.count !== capacity) {
      const values = new Float32Array(capacity * 3);
      for (let i = 0; i < capacity; i += 1) {
        values[i * 3] = 2;
        values[i * 3 + 1] = 1;
        values[i * 3 + 2] = 1;
      }
      attribute = new THREE.InstancedBufferAttribute(values, 3);
      attribute.setUsage(THREE.DynamicDrawUsage);
      mesh.instanceColor = attribute;
      this.instanceAttributes.set(mesh, attribute);
    }
    return attribute;
  }

  private getDepthMaterial(): THREE.MeshDepthMaterial {
    if (!this.depthMaterial) {
      this.depthMaterial = new THREE.MeshDepthMaterial({
        depthPacking: THREE.RGBADepthPacking,
      });
      this.patchAuxiliary(this.depthMaterial);
    }
    return this.depthMaterial;
  }

  private patchShader(shader: AppearanceShader, fullCoverage: boolean, tint: boolean): void {
    shader.uniforms.uMusicArraySubmersionEnabled = this.submersionEnabledUniform;
    shader.uniforms.uMusicArrayGroundY = this.submersionGroundYUniform;

    if (!shader.vertexShader.includes(`#include <common>`) ||
      !shader.vertexShader.includes(`#include <begin_vertex>`) ||
      !shader.vertexShader.includes(`#include <project_vertex>`)) {
      return;
    }

    if (!shader.vertexShader.includes(VERTEX_DECLARATION_MARKER)) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <common>",
        `#include <common>\n// ${VERTEX_DECLARATION_MARKER}\nvarying vec2 vMusicArrayAlphaTint;\nvarying float vMusicArrayExtra;\nvarying float vMusicArrayWorldY;`,
      );
    }
    if (!shader.vertexShader.includes(VERTEX_VALUE_MARKER)) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>\n// ${VERTEX_VALUE_MARKER}\nvMusicArrayAlphaTint = vec2(1.0, 0.0);\nvMusicArrayExtra = 0.0;\n#ifdef USE_INSTANCING_COLOR\nvMusicArrayAlphaTint = instanceColor.rg - vec2(1.0);\nvMusicArrayExtra = max(instanceColor.b - 1.0, 0.0);\n#endif`,
      );
    }
    if (!shader.vertexShader.includes(VERTEX_WORLD_MARKER)) {
      shader.vertexShader = shader.vertexShader.replace(
        `#include <project_vertex>`,
        `#include <project_vertex>\n// ${VERTEX_WORLD_MARKER}\nvec4 musicArrayWorldPosition = vec4(transformed, 1.0);\n#ifdef USE_BATCHING\nmusicArrayWorldPosition = batchingMatrix * musicArrayWorldPosition;\n#endif\n#ifdef USE_INSTANCING\nmusicArrayWorldPosition = instanceMatrix * musicArrayWorldPosition;\n#endif\nmusicArrayWorldPosition = modelMatrix * musicArrayWorldPosition;\nvMusicArrayWorldY = musicArrayWorldPosition.y;`,
      );
    }
    if (
      shader.vertexShader.includes(`#include <color_vertex>`) &&
      !shader.vertexShader.includes(VERTEX_COLOR_MARKER)
    ) {
      shader.vertexShader = shader.vertexShader.replace(
        "#include <color_vertex>",
        `#include <color_vertex>\n// ${VERTEX_COLOR_MARKER}\n#ifdef USE_INSTANCING_COLOR\nvColor.rgb /= instanceColor.rgb;\n#endif`,
      );
    }

    // The compact draw list excludes empty rows. If an unsupported attribute
    // requires the logical pool instead, its empty instances must stay clipped.
    if (fullCoverage) {
      if (!tint) return;
      shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
        #ifdef USE_INSTANCING_COLOR
          if (instanceColor.r <= ${1 + EMPTY_ROW_ALPHA}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        #endif`);
      return;
    }
    const fragmentShader = shader.fragmentShader;
    if (
      fragmentShader.includes(FRAGMENT_MARKER) ||
      !fragmentShader.includes(`#include <clipping_planes_fragment>`)
    ) {
      return;
    }

    const fragmentDeclarations = "uniform float uMusicArraySubmersionEnabled;\nuniform float uMusicArrayGroundY;\nvarying vec2 vMusicArrayAlphaTint;\nvarying float vMusicArrayExtra;\nvarying float vMusicArrayWorldY;";
    if (fragmentShader.includes(`#include <common>`)) {
      shader.fragmentShader = fragmentShader.replace("#include <common>", `#include <common>\n${fragmentDeclarations}`);
    } else {
      shader.fragmentShader = fragmentShader.replace(/\bvoid main\s*\(\s*\)\s*\{/, `${fragmentDeclarations}\nvoid main() {`);
      if (shader.fragmentShader === fragmentShader) return;
    }
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <clipping_planes_fragment>",
      `#include <clipping_planes_fragment>\n// ${FRAGMENT_MARKER}\nif (uMusicArraySubmersionEnabled > 0.5 && vMusicArrayExtra > 0.5 && vMusicArrayWorldY < uMusicArrayGroundY) discard;\nfloat musicArrayAlpha = clamp(vMusicArrayAlphaTint.x, 0.0, 1.0);\nvec2 musicArrayPixel = mod(floor(gl_FragCoord.xy), 4.0);\nvec2 musicArrayHalfPixel = floor(musicArrayPixel * 0.5);\nfloat musicArrayLowX = mod(musicArrayPixel.x, 2.0);\nfloat musicArrayLowY = mod(musicArrayPixel.y, 2.0);\nfloat musicArrayHighX = mod(musicArrayHalfPixel.x, 2.0);\nfloat musicArrayHighY = mod(musicArrayHalfPixel.y, 2.0);\nfloat musicArrayLowBayer = mod(2.0 * musicArrayLowX + 3.0 * musicArrayLowY - 4.0 * musicArrayLowX * musicArrayLowY, 4.0);\nfloat musicArrayHighBayer = mod(2.0 * musicArrayHighX + 3.0 * musicArrayHighY - 4.0 * musicArrayHighX * musicArrayHighY, 4.0);\nfloat musicArrayBayer = 4.0 * musicArrayLowBayer + musicArrayHighBayer;\nif (musicArrayAlpha <= (musicArrayBayer + 0.5) / 16.0) discard;`,
    );
  }
}
