import * as THREE from "three";
import { hasKnownCoverage, sameBackFaceCoverage } from "./music-transmission-reuse";

type AppearanceShader = Parameters<THREE.Material["onBeforeCompile"]>[0];

type MaterialWrapper = {
  fullCoverage: boolean;
  hook: THREE.Material["onBeforeCompile"];
  cacheKey: THREE.Material["customProgramCacheKey"];
  originalHook: THREE.Material["onBeforeCompile"];
  originalCacheKeyMethod: THREE.Material["customProgramCacheKey"];
};

const VERSION = "music-array-appearance-v6";
const VERTEX_DECLARATION_MARKER = "MUSIC_ARRAY_APPEARANCE_VERTEX_DECLARATION_V4";
const VERTEX_VALUE_MARKER = "MUSIC_ARRAY_APPEARANCE_VERTEX_VALUE_V4";
const VERTEX_COLOR_MARKER = "MUSIC_ARRAY_APPEARANCE_VERTEX_COLOR_V4";
const VERTEX_WORLD_MARKER = "MUSIC_ARRAY_APPEARANCE_VERTEX_WORLD_V4";
const FRAGMENT_MARKER = "MUSIC_ARRAY_APPEARANCE_FRAGMENT_V4";

// The highest 4x4 Bayer threshold is 15.5 / 16. Leave half a step for
// attribute rounding and interpolation: a settling spring need not reach 1.
export const FULL_ROW_ALPHA = 63 / 64;

/**
 * Carries per-instance row styling and shares ordered alpha discard with depth
 * passes. MusicArrayFadePass applies colour once after glass and output compose.
 */
export class MusicArrayAppearance {
  private readonly pageColor = new THREE.Color();
  private readonly submersionEnabledUniform = { value: 0 };
  private readonly submersionGroundYUniform = { value: 0 };
  private readonly firstInstance = { value: 0 };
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

  /** Parts in one shell pool are created and retired together. Their logical
   * slot alpha, tint and emergence flag are identical, unlike the shelf feet. */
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

  prepare(mesh: THREE.InstancedMesh, fullCoverage = false): void {
    this.ensureInstanceAttribute(mesh);

    if (mesh.castShadow && !mesh.customDepthMaterial) {
      const depthMaterial = this.getDepthMaterial();
      mesh.customDepthMaterial = depthMaterial;
      this.assignedDepthMeshes.add(mesh);
    }

    if (Array.isArray(mesh.material)) {
      for (const material of mesh.material) this.patchAuxiliary(material, fullCoverage);
    } else {
      this.patchAuxiliary(mesh.material, fullCoverage);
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

  finish(mesh: THREE.InstancedMesh, fullCoverage = false): void {
    this.prepare(mesh, fullCoverage);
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

  /** A full shelf can fade at both edges. Keep original instance order and
   * reuse the packed attributes: fade prefix, solid run, optional fade tail.
   * Only the solid run omits discard, allowing early rejection of hidden glass. */
  renderMixedRows(renderer: THREE.WebGLRenderer, meshes: readonly THREE.InstancedMesh[], render: () => void): void {
    const splits = new Map<THREE.Object3D, { mesh: THREE.InstancedMesh; wrapper: MaterialWrapper; prefix: number; end: number }>();
    for (const mesh of meshes) {
      const material = mesh.material, color = mesh.instanceColor;
      if (!mesh.visible || !color || color.meshPerAttribute !== 1 || mesh.count > color.count ||
          !(material instanceof THREE.MeshPhysicalMaterial) || !material.visible || material.transparent ||
          !material.depthWrite || !material.depthTest || material.alphaTest || material.alphaHash ||
          mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender ||
          material.onBeforeRender !== THREE.Material.prototype.onBeforeRender || !hasKnownCoverage(material)) continue;
      const wrapper = this.wrappers.get(material);
      if (!wrapper || wrapper.fullCoverage || wrapper.hook !== material.onBeforeCompile ||
          wrapper.cacheKey !== material.customProgramCacheKey) continue;
      let prefix = 0;
      while (prefix < mesh.count && color.getX(prefix) < 1 + FULL_ROW_ALPHA) prefix++;
      if (prefix === mesh.count) continue;
      let end = prefix;
      while (end < mesh.count && color.getX(end) >= 1 + FULL_ROW_ALPHA) end++;
      if (end === prefix || end - prefix === mesh.count) continue;
      // Keep irregular coverage patterns on the unsplit path.
      let tail = end;
      while (tail < mesh.count && color.getX(tail) < 1 + FULL_ROW_ALPHA) tail++;
      if (tail === mesh.count) splits.set(mesh, { mesh, wrapper, prefix, end });
    }
    if (!splits.size) return render();

    // Only split the original colour draw, never an override or shadow copy.
    const direct = renderer.renderBufferDirect;
    renderer.renderBufferDirect = (camera, scene, geometry, material, object, group) => {
      const split = splits.get(object);
      if (!split || material !== split.mesh.material)
        return direct.call(renderer, camera, scene, geometry, material, object, group);
      const { mesh, prefix, end, wrapper } = split, count = mesh.count;
      try {
        if (prefix) {
          mesh.count = prefix;
          direct.call(renderer, camera, scene, geometry, material, object, group);
        }
        mesh.count = end;
        wrapper.fullCoverage = true;
        material.needsUpdate = true;
        direct.call(renderer, camera, scene, geometry, material, object, group);
        if (end < count) {
          mesh.count = count;
          wrapper.fullCoverage = false;
          this.firstInstance.value = end;
          material.needsUpdate = true;
          direct.call(renderer, camera, scene, geometry, material, object, group);
        }
      } finally {
        this.firstInstance.value = 0;
        mesh.count = count;
        wrapper.fullCoverage = false;
        material.needsUpdate = true;
      }
    };
    try { render(); }
    finally { renderer.renderBufferDirect = direct; }
  }

  release(mesh: THREE.InstancedMesh): void {
    this.assignedDepthMeshes.delete(mesh);
    this.dirtyInstanceAttributes.delete(mesh);
    if (this.depthMaterial && mesh.customDepthMaterial === this.depthMaterial) {
      mesh.customDepthMaterial = undefined;
    }
    this.instanceAttributes.delete(mesh);
  }

  patchAuxiliary(material: THREE.Material, fullCoverage = false): void {
    const previous = this.wrappers.get(material);
    if (
      previous &&
      material.onBeforeCompile === previous.hook &&
      material.customProgramCacheKey === previous.cacheKey
    ) {
      if (previous.fullCoverage !== fullCoverage) {
        previous.fullCoverage = fullCoverage;
        material.needsUpdate = true;
      }
      return;
    }

    const originalHook = material.onBeforeCompile;
    const originalCacheKeyMethod = material.customProgramCacheKey;
    const originalCacheKey = originalCacheKeyMethod.bind(material);
    const hook: THREE.Material["onBeforeCompile"] = (shader, renderer) => {
      originalHook.call(material, shader, renderer);
      this.patchShader(shader, wrapper.fullCoverage);
      // Three keeps a single uniform table per material, even when switching
      // between already compiled programs. Both variants must publish the offset.
      if (material instanceof THREE.MeshPhysicalMaterial) shader.uniforms.musicFirstInstance = this.firstInstance;
      if (wrapper.fullCoverage && material instanceof THREE.MeshPhysicalMaterial) {
        shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
          #ifdef USE_INSTANCING_COLOR
            if (instanceColor.r < ${1 + FULL_ROW_ALPHA}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          #endif`);
      } else if (material instanceof THREE.MeshPhysicalMaterial) {
        // WebGL2 has no base-instance parameter. Clip the already drawn prefix
        // before rasterization instead of repacking or renumbering the slots.
        shader.vertexShader = "uniform int musicFirstInstance;\n" + shader.vertexShader.replace(
          "#include <project_vertex>", `#include <project_vertex>
          #ifdef USE_INSTANCING_COLOR
            if (gl_InstanceID < musicFirstInstance) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          #endif`);
      }
    };
    const cacheKey: THREE.Material["customProgramCacheKey"] = () =>
      `${originalCacheKey()}-${VERSION}${wrapper.fullCoverage ? "-full" : ""}`;
    const wrapper: MaterialWrapper = { fullCoverage, hook, cacheKey, originalHook, originalCacheKeyMethod };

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

  private patchShader(shader: AppearanceShader, fullCoverage: boolean): void {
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

    // Omit discard at compile time only on fully covered passes. A shared
    // normal or depth pass needs the same guarantee across all its batches.
    // The fade mask always keeps the original tests and tint varyings.
    // Keep the vertex colour correction and the material's own clipping intact.
    if (fullCoverage) return;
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
