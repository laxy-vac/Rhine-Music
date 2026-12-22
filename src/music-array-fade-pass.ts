import * as THREE from "three";
import { FullScreenQuad, Pass } from "three/addons/postprocessing/Pass.js";
import { PACKED_ROW_ALPHA, type MusicArrayAppearance } from "./music-array-appearance";
import { hasKnownCoverage } from "./music-transmission-reuse";

const COMPOSITE_VERTEX_SHADER = /* glsl */ `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
uniform mat4 projectionMatrix;
uniform mat4 modelViewMatrix;
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const COMPOSITE_FRAGMENT_SHADER = /* glsl */ `
precision highp float;
uniform sampler2D tDiffuse;
uniform sampler2D tMask;
uniform vec3 pageOutputColor;
varying vec2 vUv;

void main() {
  vec4 base = texture2D(tDiffuse, vUv);
  float tint = clamp(texture2D(tMask, vUv).r, 0.0, 1.0);
  gl_FragColor = vec4(mix(base.rgb, pageOutputColor, tint), base.a);
}
`;

/** Applies the array's background fade once, after scene tone and output mapping. */
export class MusicArrayFadePass extends Pass {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly appearance: MusicArrayAppearance;
  private readonly maskTarget: THREE.WebGLRenderTarget;
  private readonly resolvedMask: THREE.WebGLRenderTarget;
  private readonly maskMaterial: THREE.MeshBasicMaterial;
  private readonly tintOverlay: THREE.MeshBasicMaterial;
  private readonly unpackMaterial: THREE.ShaderMaterial;
  private captured = false;
  private readonly compositeMaterial: THREE.RawShaderMaterial;
  private readonly quad: FullScreenQuad;
  private readonly pageOutputColor = new THREE.Color(0x000000);

  constructor(
    scene: THREE.Scene,
    camera: THREE.Camera,
    appearance: MusicArrayAppearance,
    scalarMask = false,
  ) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.appearance = appearance;
    this.needsSwap = true;
    this.enabled = false;

    this.maskTarget = new THREE.WebGLRenderTarget(1, 1, {
      // Only the row tint in red is consumed by the final composite.
      format: scalarMask ? THREE.RedFormat : THREE.RGBAFormat,
      type: THREE.UnsignedByteType,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.maskTarget.texture.name = "MusicArrayFadeMask";
    this.maskTarget.texture.colorSpace = THREE.NoColorSpace;
    this.maskTarget.texture.generateMipmaps = false;
    // The scene already resolved all four samples. Extract one R8 value, not
    // another multisampled depth/colour pair. Only the fallback needs those.
    this.resolvedMask = this.maskTarget.clone();
    this.resolvedMask.depthBuffer = false;
    this.resolvedMask.texture.name = "MusicArrayResolvedTint";

    this.maskMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      fog: false,
      toneMapped: false,
      depthTest: true,
      depthWrite: true,
    });
    const originalHook = this.maskMaterial.onBeforeCompile;
    this.maskMaterial.onBeforeCompile = (shader, renderer) => {
      originalHook.call(this.maskMaterial, shader, renderer);
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <opaque_fragment>",
          "gl_FragColor = vec4(vMusicArrayAlphaTint.y, 0.0, 0.0, 1.0);",
        )
        // Store the row amount directly, without scene fog or output mapping.
        .replace("#include <fog_fragment>", "");
    };
    this.maskMaterial.customProgramCacheKey = () => "music-array-fade-mask-v1";
    this.appearance.patchAuxiliary(this.maskMaterial);

    // Transparent decals need the entire geometry's row value, even where the
    // decal texture itself has a hole. Keep RGB and depth completely untouched.
    this.tintOverlay = new THREE.MeshBasicMaterial({
      fog: false, toneMapped: false, transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.ZeroFactor,
    });
    this.tintOverlay.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>",
        `gl_FragColor = vec4(0.0, 0.0, 0.0, ${PACKED_ROW_ALPHA});`);
    };
    this.tintOverlay.customProgramCacheKey = () => "music-array-tint-overlay-v1";
    this.appearance.patchAuxiliary(this.tintOverlay);
    this.unpackMaterial = new THREE.ShaderMaterial({
      uniforms: { source: { value: null } },
      vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: `uniform highp sampler2D source;
        void main() {
          float a = texelFetch(source, ivec2(gl_FragCoord.xy), 0).a;
          gl_FragColor = vec4((1.0 - a) * (256.0 / 255.0), 0.0, 0.0, 1.0);
        }`,
      depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
    });

    this.compositeMaterial = new THREE.RawShaderMaterial({
      name: "MusicArrayFadeComposite",
      uniforms: {
        tDiffuse: { value: null },
        tMask: { value: this.maskTarget.texture },
        pageOutputColor: { value: this.pageOutputColor },
      },
      vertexShader: COMPOSITE_VERTEX_SHADER,
      fragmentShader: COMPOSITE_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.compositeMaterial);
  }

  setBackground(color: THREE.Color): void {
    this.pageOutputColor.copy(color).convertLinearToSRGB();
  }

  setSamples(samples: number): void {
    if (this.maskTarget.samples === samples) return;
    this.resetCapture();
    this.maskTarget.dispose();
    this.maskTarget.samples = samples;
    this.maskTarget.resolveDepthBuffer = false;
  }

  get outputMaterial() { return this.compositeMaterial; }
  get samples() { return this.maskTarget.samples; }
  get frontView() { return this.maskMaterial.side === THREE.FrontSide; }
  get hasCapturedMask() { return this.captured; }
  resetCapture() { this.captured = false; }

  /** Only the nearest surface contributes row tint in the front-facing rack
   * view. Keep the two-sided pass for inspection, flight and edited poses. */
  setFrontView(front: boolean): void {
    const side = front ? THREE.FrontSide : THREE.DoubleSide;
    if (side === this.maskMaterial.side) return;
    this.resetCapture();
    this.maskMaterial.side = side;
    this.maskMaterial.needsUpdate = true;
  }

  override setSize(width: number, height: number): void {
    this.resetCapture();
    this.maskTarget.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
    this.resolvedMask.setSize(this.maskTarget.width, this.maskTarget.height);
  }

  /** Only an opaque scene may loan its alpha. A custom blended shell must
   * retain Three's transmission alpha, including in intermediate refractions. */
  private canCapture(): boolean {
    if (!this.enabled || !this.frontView || this.samples !== 4 || !(this.scene.background instanceof THREE.Color) ||
        this.scene.overrideMaterial) return false;
    let safe = true;
    this.scene.traverseVisible(object => {
      if (!safe || !(object instanceof THREE.Mesh)) return;
      if (Array.isArray(object.material)) {
        for (const m of object.material) if (!this.supportsCapture(object, m)) { safe = false; return; }
      } else safe = this.supportsCapture(object, object.material);
    });
    return safe;
  }

  private supportsCapture(object: THREE.Mesh, m: THREE.Material): boolean {
    if (!m.visible) return true;
    if (m.blending !== THREE.NormalBlending || !m.colorWrite || !m.depthTest || m.alphaHash || m.alphaToCoverage ||
        m.stencilWrite || ("wireframe" in m && m.wireframe) || m.clippingPlanes?.length || m.depthFunc !== THREE.LessEqualDepth ||
        ("displacementMap" in m && m.displacementMap)) return false;
    if (m.transparent) {
      // Normal-blended shelf decals, labels and badge planes only. The row
      // overlay intentionally ignores their maps, matching the override mask.
      return !Array.isArray(object.material) && !m.depthWrite && !(m instanceof THREE.MeshPhysicalMaterial) &&
        (m instanceof THREE.MeshBasicMaterial || m instanceof THREE.MeshStandardMaterial ||
          (m instanceof THREE.ShaderMaterial && object.userData.rhineAlbumInfo === true));
    }
    if (!m.depthWrite || (m.alphaTest && !object.userData.albumCover && !object.geometry.hasAttribute("coverTile"))) return false;
    if (m instanceof THREE.MeshPhysicalMaterial && (!hasKnownCoverage(m) || m.side === THREE.BackSide)) return false;
    return !(object instanceof THREE.InstancedMesh) || this.appearance.supportsRowTint(m);
  }

  /** Consume the resolved mask in the same synchronous geometry pass. Never
   * keep Three's private transmission texture while the composer swaps buffers. */
  capture(renderer: THREE.WebGLRenderer, draw: () => THREE.WebGLRenderTarget | undefined) {
    if (renderer.transmissionResolutionScale !== 1 || renderer.xr.enabled || !this.canCapture()) return draw();
    const direct = renderer.renderBufferDirect;
    this.appearance.setPackingRowTint(true);
    renderer.renderBufferDirect = (camera, scene, geometry, material, object, group) => {
      direct.call(renderer, camera, scene, geometry, material, object, group);
      // The selected/returning glass is not instanced. It can pick up alpha
      // from refraction, but must always keep a neutral row tint of its own.
      if ((material.transparent || (material instanceof THREE.MeshPhysicalMaterial && material.transmission > 0 &&
          !(object instanceof THREE.InstancedMesh) && material.side !== THREE.BackSide)) &&
          object instanceof THREE.Mesh && material === object.material && renderer.getRenderTarget()?.samples === 4)
        direct.call(renderer, camera, scene, geometry, this.tintOverlay, object, group);
    };
    let source: THREE.WebGLRenderTarget | undefined;
    try { source = draw(); }
    finally {
      renderer.renderBufferDirect = direct;
      this.appearance.setPackingRowTint(false);
    }
    if (!source || source.width !== this.maskTarget.width || source.height !== this.maskTarget.height) return source;
    const previous = renderer.getRenderTarget();
    try {
      this.unpackMaterial.uniforms.source.value = source.texture;
      this.quad.material = this.unpackMaterial;
      renderer.setRenderTarget(this.resolvedMask);
      this.quad.render(renderer);
      this.captured = true;
    } finally {
      this.quad.material = this.compositeMaterial;
      this.unpackMaterial.uniforms.source.value = null;
      renderer.setRenderTarget(previous);
    }
    return source;
  }

  override render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    if (!this.captured) this.drawMask(renderer);
    this.compositeMaterial.uniforms.tMask.value = this.captured ? this.resolvedMask.texture : this.maskTarget.texture;
    this.resetCapture();
    this.compositeMaterial.uniforms.tDiffuse.value = readBuffer.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    if (this.clear) renderer.clear();
    this.quad.render(renderer);
  }

  private drawMask(renderer: THREE.WebGLRenderer) {
    const oldTarget = renderer.getRenderTarget();
    const oldCubeFace = renderer.getActiveCubeFace();
    const oldMipmapLevel = renderer.getActiveMipmapLevel();
    const oldAutoClear = renderer.autoClear;
    const oldClearColor = renderer.getClearColor(new THREE.Color()).clone();
    const oldClearAlpha = renderer.getClearAlpha();
    const oldShadowAutoUpdate = renderer.shadowMap.autoUpdate;
    const oldShadowNeedsUpdate = renderer.shadowMap.needsUpdate;
    const oldOverrideMaterial = this.scene.overrideMaterial;
    const oldBackground = this.scene.background;
    const oldFog = this.scene.fog;

    try {
      this.scene.overrideMaterial = this.maskMaterial;
      this.scene.background = null;
      this.scene.fog = null;
      renderer.autoClear = false;
      renderer.shadowMap.autoUpdate = false;
      renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(this.maskTarget);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, true);
      renderer.render(this.scene, this.camera);
    } finally {
      this.scene.overrideMaterial = oldOverrideMaterial;
      this.scene.background = oldBackground;
      this.scene.fog = oldFog;
      renderer.shadowMap.autoUpdate = oldShadowAutoUpdate;
      renderer.shadowMap.needsUpdate = oldShadowNeedsUpdate;
      renderer.autoClear = oldAutoClear;
      renderer.setClearColor(oldClearColor, oldClearAlpha);
      renderer.setRenderTarget(oldTarget, oldCubeFace, oldMipmapLevel);
    }
  }

  override dispose(): void {
    this.appearance.unpatch(this.tintOverlay);
    this.tintOverlay.dispose();
    this.unpackMaterial.dispose();
    this.appearance.unpatch(this.maskMaterial);
    this.maskMaterial.dispose();
    this.maskTarget.dispose();
    this.resolvedMask.dispose();
    this.compositeMaterial.dispose();
    this.quad.dispose();
  }
}
