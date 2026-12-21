import * as THREE from "three";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { CopyShader } from "three/addons/shaders/CopyShader.js";

/** MSAA belongs on geometry, not on the composer's fullscreen ping-pong passes. */
export class MusicSceneRenderPass extends RenderPass {
  private readonly target: THREE.WebGLRenderTarget;
  private readonly copyMaterial: THREE.ShaderMaterial;
  private readonly quad: FullScreenQuad;
  private antialias = false;
  readonly supportedSamples: number;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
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
    this.supportedSamples = supported.length ? Math.min(...supported) : 0;
    this.target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      samples: this.supportedSamples,
      resolveDepthBuffer: false,
      resolveStencilBuffer: false,
    });
    this.target.texture.name = "MusicSceneMSAA";
    this.copyMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms),
      vertexShader: CopyShader.vertexShader,
      fragmentShader: CopyShader.fragmentShader,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.quad = new FullScreenQuad(this.copyMaterial);
  }

  get samples() { return this.antialias ? this.supportedSamples : 0; }

  setAntialias(enabled: boolean) {
    if (this.antialias && !enabled) this.target.dispose();
    this.antialias = enabled;
  }

  override setSize(width: number, height: number) {
    this.target.setSize(Math.max(1, Math.floor(width)), Math.max(1, Math.floor(height)));
  }

  override render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget, deltaTime = 0, maskActive = false) {
    if (!this.samples || this.renderToScreen) {
      super.render(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      return;
    }
    super.render(renderer, writeBuffer, this.target, deltaTime, maskActive);
    // Preserve linear HDR values. OutputPass still owns tone/color conversion.
    this.copyMaterial.uniforms.tDiffuse.value = this.target.texture;
    renderer.setRenderTarget(readBuffer);
    this.quad.render(renderer);
  }

  override dispose() {
    this.target.dispose();
    this.copyMaterial.dispose();
    this.quad.dispose();
  }
}
