import * as THREE from "three";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { CopyShader } from "three/addons/shaders/CopyShader.js";
import { renderWithTransmissionReuse } from "./music-transmission-reuse";
import type { MusicArrayFadePass } from "./music-array-fade-pass";

/** MSAA belongs on geometry, not on the composer's fullscreen ping-pong passes. */
export class MusicSceneRenderPass extends RenderPass {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly copyMaterial: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private antialias = false;
  private readonly reuseSupported: boolean;
  private readonly defaultSamples: number;
  private reused = false;
  arrayFade?: MusicArrayFadePass;
  readonly supportedSamples: number;
  readonly scalarMask: boolean;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, musicLibrary = false) {
    super(scene, camera);
    const gl = renderer.getContext() as WebGL2RenderingContext;
    // MAX_SAMPLES alone does not guarantee support for an HDR attachment.
    const counts = (format: number): Int32Array => {
      try {
        return gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) ?? new Int32Array();
      } catch {
        return new Int32Array();
      }
    };
    const color = counts(gl.RGBA16F), depth = counts(gl.DEPTH_COMPONENT24), mask = counts(gl.RGBA8);
    const supported = Array.from(color).filter(samples => samples > 1 && samples <= 4 &&
      depth.includes(samples) && mask.includes(samples));
    this.defaultSamples = supported.length ? Math.min(...supported) : 0;
    // The optimization requires the r183 transmission handoff, separate
    // resolve textures, and preserved MSAA attachments (not invalidated).
    this.reuseSupported = musicLibrary && THREE.REVISION === "183" && supported.includes(4) &&
      !(camera as THREE.ArrayCamera).isArrayCamera && !renderer.extensions.has("WEBGL_multisampled_render_to_texture") &&
      !(typeof navigator !== "undefined" && /OculusBrowser/.test(navigator.userAgent));
    this.supportedSamples = this.reuseSupported ? 4 : this.defaultSamples;
    const red = counts(gl.R8);
    this.scalarMask = supported.every(count => red.includes(count));
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: this.supportedSamples,
      resolveDepthBuffer: false,
      resolveStencilBuffer: false,
    });
    this.target.texture.name = "MusicSceneMSAA";
    this.copyMaterial = new THREE.ShaderMaterial({
      uniforms: { ...THREE.UniformsUtils.clone(CopyShader.uniforms), restoreAlpha: { value: false } },
      vertexShader: CopyShader.vertexShader,
      fragmentShader: `uniform sampler2D tDiffuse;
        uniform bool restoreAlpha;
        varying vec2 vUv;
        void main() {
          vec4 texel = textureLod(tDiffuse, vUv, 0.0);
          gl_FragColor = restoreAlpha ? vec4(texel.rgb, 1.0) : texel;
        }`,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.copyMaterial);
  }

  get samples() { return this.antialias ? this.target.samples : 0; }
  get reusedTransmission() { return this.reused; }

  setAntialias(enabled: boolean, transmissionScale = 1) {
    this.reused = false;
    // Choose once per settings change. Keep geometry, fallback and fade mask
    // on the same sample grid even when a particular material prevents reuse.
    const samples = transmissionScale === 1 ? this.supportedSamples : this.defaultSamples;
    if (this.antialias && (!enabled || this.target.samples !== samples)) this.target.dispose();
    this.target.samples = samples;
    this.antialias = enabled;
  }

  override setSize(width: number, height: number) {
    this.target.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget, deltaTime = 0, maskActive = false) {
    this.reused = false;
    this.arrayFade?.resetCapture();
    if (!this.samples || this.renderToScreen) {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      return;
    }
    let source: THREE.WebGLRenderTarget | undefined;
    if (this.reuseSupported && this.samples === 4 && !maskActive && !this.overrideMaterial &&
        this.clear && !this.clearDepth && this.clearColor === null && this.clearAlpha === null) {
      const draw = () => renderWithTransmissionReuse(renderer, this.scene, this.camera, this.target, readBuffer);
      source = this.arrayFade?.enabled ? this.arrayFade.capture(renderer, draw) : draw();
    }
    if (!source) {
      source = this.target;
      super.render(renderer, writeBuffer, source, deltaTime, maskActive);
    }
    this.reused = source !== this.target;
    this.copyMaterial.uniforms.restoreAlpha.value = this.arrayFade?.hasCapturedMask ?? false;
    // Preserve linear HDR values. OutputPass still owns tone/color conversion.
    this.copyMaterial.uniforms.tDiffuse.value = source.texture;
    renderer.setRenderTarget(readBuffer);
    try { this.quad.render(renderer); }
    finally { this.copyMaterial.uniforms.tDiffuse.value = null; }
  }

  override dispose() {
    this.target.dispose();
    this.copyMaterial.dispose();
    this.quad.dispose();
  }
}
