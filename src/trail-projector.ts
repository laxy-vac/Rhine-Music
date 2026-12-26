import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import type { TrailFrame, TrailInstrument } from "./trail-instrument";
import { shadowEffects, type RenderQuality } from "./render-quality";

/** Normalized to the complete canvas. Y here is measured from the bottom. */
export type Aperture = { x: number; y: number; w: number; h: number };

/** The existing back buffer intentionally has no depth. Keep a depth/MSAA
 * target only for the live aperture, and resolve it through the shared canvas.
 * Do not tone map printed album art a second time. */
export class TrailProjector {
  private target?: THREE.WebGLRenderTarget;
  private readonly print = new THREE.MeshBasicMaterial({
    toneMapped: false, blending: THREE.NoBlending, depthTest: false, depthWrite: false,
  });
  private readonly output = new FullScreenQuad(this.print);
  private readonly viewport = new THREE.Vector4();
  private readonly clear = new THREE.Color();
  private readonly supportedSamples: number;

  constructor(supportedSamples: number) { this.supportedSamples = supportedSamples; }

  render(renderer: THREE.WebGLRenderer, instrument: TrailInstrument, frame: TrailFrame,
    aperture: Aperture, resolution: { width: number; height: number }, quality: RenderQuality, studio: boolean) {
    const { x, y, w, h } = aperture;
    const width = Math.max(1, Math.round(w * resolution.width));
    const height = Math.max(1, Math.round(h * resolution.height));
    const samples = quality.antialias === "off" ? 0 : this.supportedSamples;
    if (!this.target || this.target.samples !== samples) {
      this.target?.dispose();
      this.target = new THREE.WebGLRenderTarget(width, height, {
        samples, depthBuffer: true, stencilBuffer: false, resolveDepthBuffer: false,
        type: renderer.extensions.has("EXT_color_buffer_float") ? THREE.HalfFloatType : THREE.UnsignedByteType,
      });
      this.print.map = this.target.texture;
    } else this.target.setSize(width, height);

    const destination = renderer.getRenderTarget();
    const { autoClear, shadowMap, domElement, toneMappingExposure } = renderer;
    const { enabled, autoUpdate, needsUpdate } = shadowMap;
    const alpha = renderer.getClearAlpha();
    renderer.getViewport(this.viewport);
    renderer.getClearColor(this.clear);
    const scissored = renderer.getScissorTest();
    try {
      renderer.autoClear = true;
      renderer.setScissorTest(false);
      shadowMap.enabled = shadowEffects(quality.shadowStyle).cast;
      shadowMap.autoUpdate = true;
      renderer.setClearColor(frame.night ? 0x151313 : 0xe6e2cc, 1);
      renderer.setRenderTarget(this.target);
      const animated = instrument.render(renderer, frame);
      renderer.setRenderTarget(null);
      // The inspector shares the STYLE studio's HDR lights. In Three, a
      // linear offscreen pass defers its filmic conversion to the output pass.
      if (this.print.toneMapped !== studio) {
        this.print.toneMapped = studio;
        this.print.needsUpdate = true;
      }
      if (studio) renderer.toneMappingExposure = 1;
      renderer.setClearColor(frame.night ? 0x0a0906 : 0xf4eedb, 1);
      const dw = domElement.width, dh = domElement.height;
      renderer.setViewport(Math.round(x * dw), Math.round(y * dh), Math.ceil(w * dw), Math.ceil(h * dh));
      this.output.render(renderer);
      return animated;
    } finally {
      renderer.toneMappingExposure = toneMappingExposure;
      renderer.autoClear = autoClear;
      shadowMap.enabled = enabled;
      shadowMap.autoUpdate = autoUpdate;
      shadowMap.needsUpdate = needsUpdate;
      renderer.setRenderTarget(null);
      renderer.setViewport(this.viewport);
      renderer.setScissorTest(scissored);
      renderer.setClearColor(this.clear, alpha);
      if (destination) renderer.setRenderTarget(destination);
    }
  }

  dispose() {
    this.target?.dispose();
    this.target = undefined;
    this.print.dispose();
    this.output.dispose();
  }
}
