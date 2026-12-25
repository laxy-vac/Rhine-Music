import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { renderDimensions, textureFiltering, transmissionScale, type RenderQuality } from "./render-quality";
import { retainGeneratedTexture } from "./render-texture-cache";

export function applyTextureQuality(
  root: THREE.Object3D,
  renderer: THREE.WebGLRenderer,
) {
  const maximum = textureFiltering(renderer.capabilities.getMaxAnisotropy());
  const textures = new Set<THREE.Texture>();
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    for (const material of Array.isArray(object.material)
      ? object.material
      : [object.material]) {
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture && !value.isRenderTargetTexture)
          textures.add(value);
      }
    }
  });
  for (const texture of textures) {
    // Three ignores AF for non-mipped atlases. Changing their sampler key
    // anyway can trigger a full texture upload during a preset switch.
    const filter = texture.minFilter;
    if ((filter === THREE.LinearMipmapLinearFilter || filter === THREE.NearestMipmapLinearFilter) &&
        texture.magFilter !== THREE.NearestFilter && texture.anisotropy !== maximum) {
      texture.anisotropy = maximum;
      texture.needsUpdate = true;
    }
    retainGeneratedTexture(renderer, texture);
  }
}

export function resizeQuality(
  renderer: THREE.WebGLRenderer,
  composer: EffectComposer,
  host: HTMLElement,
  quality: RenderQuality,
) {
  const width = Math.max(1, host.clientWidth),
    height = Math.max(1, host.clientHeight);
  const dimensions = renderDimensions(
    quality,
    width,
    height,
    host.getBoundingClientRect().width / width,
    devicePixelRatio,
    renderer.capabilities.maxTextureSize,
  );
  // The last fullscreen pass samples the internal texture into the output
  // framebuffer. CSS layout and pointer coordinates stay in stage units.
  const canvas = renderer.domElement;
  if (canvas.width !== dimensions.displayWidth || canvas.height !== dimensions.displayHeight)
    renderer.setDrawingBufferSize(dimensions.displayWidth, dimensions.displayHeight, 1);
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  // Both composers are created with renderer DPR 1. Keep every intermediate
  // target and shader uniform on the same integer grid, regardless of output.
  composer.setSize(dimensions.width, dimensions.height);
  renderer.transmissionResolutionScale = transmissionScale(quality);
  host.dataset.renderQuality = JSON.stringify({
    ...dimensions,
    antialias: quality.antialias,
    transmission: renderer.transmissionResolutionScale,
    anisotropy: textureFiltering(renderer.capabilities.getMaxAnisotropy()),
  });
  return dimensions;
}

export function createViewerPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
) {
  const composer = new EffectComposer(renderer);
  const smaa = new SMAAPass();
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(smaa);
  composer.addPass(new OutputPass());
  return { composer, smaa };
}
