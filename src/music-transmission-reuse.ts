import * as THREE from "three";
import type { RenderItem } from "three";

type CompileHook = THREE.Material["onBeforeCompile"];
const coverageHooks = new WeakSet<CompileHook>([THREE.Material.prototype.onBeforeCompile]);
const shadingHooks = new WeakSet<CompileHook>([THREE.Material.prototype.onBeforeCompile]);
type DrawHook = THREE.Object3D["onBeforeRender"];
const repeatableHooks = new WeakSet<DrawHook>([THREE.Object3D.prototype.onBeforeRender]);

/** Opt in only when a hook preserves the same depth and fragment coverage
 * for BackSide and DoubleSide. Wrapping an unknown hook does not opt it in. */
export function sameBackFaceCoverage(hook: CompileHook, previous = THREE.Material.prototype.onBeforeCompile): CompileHook {
  if (coverageHooks.has(previous)) coverageHooks.add(hook);
  return hook;
}

export function hasKnownCoverage(material: THREE.Material): boolean {
  return coverageHooks.has(material.onBeforeCompile);
}

/** Stronger than back-face equivalence: only lighting/colour may change. A
 * plain material must produce the same positions, depths and covered samples. */
export function shadingOnly(hook: CompileHook, previous = THREE.Material.prototype.onBeforeCompile): CompileHook {
  if (shadingHooks.has(previous)) shadingHooks.add(hook);
  return sameBackFaceCoverage(hook, previous);
}

export function isShadingOnly(hook: CompileHook): boolean {
  return shadingHooks.has(hook);
}

/** Only opt in callbacks that need not run again for the same camera and pose. */
export function repeatableDrawHook(hook: DrawHook): DrawHook {
  repeatableHooks.add(hook);
  return hook;
}

function repeatableOpaque({ object, material }: RenderItem): boolean {
  return repeatableHooks.has(object.onBeforeRender) &&
    object.onAfterRender === THREE.Object3D.prototype.onAfterRender &&
    material.onBeforeRender === THREE.Material.prototype.onBeforeRender;
}

function replacesBackFace(item: RenderItem): boolean {
  const m = item.material as THREE.MeshPhysicalMaterial;
  // The transmission prepass can leave back faces in MSAA colour/depth.
  // Their final draw must replace them at equal depth, never blend twice.
  return m.isMeshPhysicalMaterial && !m.transparent && m.depthWrite && m.depthTest &&
    m.depthFunc === THREE.LessEqualDepth && m.colorWrite && !m.stencilWrite &&
    !m.alphaHash && !m.alphaToCoverage && !m.alphaTest && !m.polygonOffset &&
    (m.blending === THREE.NormalBlending || m.blending === THREE.NoBlending) &&
    (m.side !== THREE.DoubleSide || hasKnownCoverage(m)) && repeatableOpaque(item);
}

function isTransmissionBuffer(buffer: THREE.WebGLRenderTarget, target: THREE.WebGLRenderTarget): boolean {
  return buffer.samples === target.samples && buffer.width === target.width && buffer.height === target.height &&
    buffer.depthBuffer && !buffer.stencilBuffer && !buffer.resolveDepthBuffer && !buffer.depthTexture &&
    !buffer.scissorTest && buffer.viewport.equals(target.viewport) && buffer.texture.generateMipmaps &&
    buffer.texture.minFilter === THREE.LinearMipmapLinearFilter && buffer.texture.type === THREE.HalfFloatType &&
    buffer.texture.format === THREE.RGBAFormat && buffer.texture.colorSpace === THREE.ColorManagement.workingColorSpace;
}

/**
 * Three r183 resolves the opaque pass into a separate texture for the glass.
 * With explicit MSAA the renderbuffers still contain both colour and depth.
 * Use the composer's read buffer only to supply the viewport: the solid-colour
 * background always calls clear() before the first main draw, even with autoClear
 * off. Bind the actual destination there, so that the spare full-size MSAA
 * attachments are never allocated on the common path. Never retain Three's
 * transmission target past this synchronous pass.
 */
export function renderWithTransmissionReuse(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  target: THREE.WebGLRenderTarget,
  viewport: THREE.WebGLRenderTarget,
): THREE.WebGLRenderTarget | undefined {
  const background = scene.background;
  if (renderer.transmissionResolutionScale !== 1 || renderer.xr.enabled || target.samples !== 4 ||
      !renderer.autoClearColor || !renderer.autoClearDepth || renderer.extensions.has("WEBGL_multisampled_render_to_texture") ||
      viewport.scissorTest || !viewport.viewport.equals(target.viewport) || viewport === target ||
      scene.onBeforeRender !== THREE.Scene.prototype.onBeforeRender || scene.onAfterRender !== THREE.Scene.prototype.onAfterRender ||
      scene.overrideMaterial || !(background instanceof THREE.Color)) return;

  const list = renderer.renderLists.get(scene, 0);
  const opaque = list.opaque;
  const clear = renderer.clear, autoClear = renderer.autoClear;
  const previous = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
  let transmission: THREE.WebGLRenderTarget | undefined;
  let output: THREE.WebGLRenderTarget | undefined;
  renderer.clear = (color, depth, stencil) => {
    const current = renderer.getRenderTarget();
    if (current === viewport) {
      renderer.clear = clear;
      if (transmission && scene.background === background && color && depth && opaque.length && list.transmissive.length &&
          list.transmissive.every(replacesBackFace) && opaque.every(repeatableOpaque)) {
        // The glass and transparent lists still draw in their original order.
        list.opaque = [];
        output = transmission;
        renderer.setRenderTarget(output);
        // Both refractive passes already built their pyramids. The final
        // resolve only feeds level-zero copies; do not filter a third full
        // HDR pyramid that will be overwritten before the next glass draw.
        output.texture.generateMipmaps = false;
        return;
      }
      output = target;
      renderer.setRenderTarget(target);
    } else {
      // The last offscreen clear before the background belongs to transmission,
      // not the shadow map. An unknown target invalidates the candidate.
      transmission = current && isTransmissionBuffer(current, target) ? current : undefined;
    }
    clear.call(renderer, color, depth, stencil);
  };
  try {
    renderer.autoClear = false;
    renderer.setRenderTarget(viewport);
    renderer.render(scene, camera);
    return output;
  } catch (error) {
    renderer.setRenderTarget(previous, face, mip);
    throw error;
  } finally {
    if (output && output === transmission) output.texture.generateMipmaps = true;
    renderer.clear = clear;
    renderer.autoClear = autoClear;
    list.opaque = opaque;
  }
}
