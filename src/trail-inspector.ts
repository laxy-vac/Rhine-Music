import * as THREE from "three";
import { createAlbumInsert } from "./album-insert";
import { createCaseIllumination } from "./case-illumination";
import { getCaseLayout } from "./case-layout";
import { setCaseAlbumOcclusion } from "./case-materials";
import { applyCaseAppearance, createCaseModel, disposeCaseModel } from "./case-model";
import { activeCaseAppearance, type CaseSettings } from "./case-settings";
import { createCaseStudioLighting } from "./case-studio-lighting";
import { isHiResAlbum } from "./hi-res";
import { prepareHiResGold } from "./hi-res-gold";
import { getMusicEntryByKey, type MusicDisplayEntry } from "./music-catalog";
import { createAlbumPrintMaterial, MUSIC_MODEL } from "./music-model";
import { textureFiltering, transmissionScale, type RenderQuality } from "./render-quality";
import { CaseAlbumInfo } from "./rhine-album-info";
import type { TrailInstrument } from "./trail-instrument";

type Specimen = {
  key: string;
  model: THREE.Group;
  appearance?: string;
  entry?: MusicDisplayEntry;
  insert?: ReturnType<typeof createAlbumInsert>;
  info?: CaseAlbumInfo;
};

const centre = new THREE.Vector3().copy(MUSIC_MODEL.center);
const home = { yaw: -0.155, pitch: 0.078 };

/** The same physical case as the editor, but with the desk's canvas, cover
 * lease, input and render cadence. No second WebGL context or observers. */
export function createTrailInspector(options: {
  settings: () => CaseSettings;
  quality: () => RenderQuality;
  invalidate: () => void;
  error: (error: unknown) => void;
}): TrailInstrument & { rotate(dx: number, dy: number): void; reset(): void } {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(25, 1, 0.1, 100);
  const pivot = new THREE.Group(), mount = new THREE.Group();
  pivot.position.copy(centre);
  pivot.add(mount);
  scene.add(pivot);
  const lighting = createCaseIllumination(scene);
  let studio: ReturnType<typeof createCaseStudioLighting> | undefined;
  const plane = new THREE.PlaneGeometry();
  const paper = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  paper.needsUpdate = true;
  const print = new THREE.Mesh(plane, createAlbumPrintMaterial(paper));
  print.name = "Mounted album print";
  print.receiveShadow = true;
  mount.add(print);
  const proof = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: paper, toneMapped: false }));
  proof.name = "Unframed album proof";
  proof.position.copy(centre);
  scene.add(proof);
  let specimen: Specimen | undefined;
  let pending: { key: string } | undefined;
  let failed = "", entryKey = "";
  let disposed = false, pickable = false;
  let { yaw, pitch } = home;
  const extent = new THREE.Vector3(), corner = new THREE.Vector3();
  const ray = new THREE.Raycaster(), pointer = new THREE.Vector2();

  function clearSpecimen() {
    if (!specimen) return;
    const { model, insert, info } = specimen;
    mount.remove(model);
    disposeCaseModel(model);
    if (insert) { mount.remove(insert); insert.geometry.dispose(); insert.material.dispose(); }
    if (info) { mount.remove(info.selectedLabel, info.selectedBadge); info.dispose(); }
    specimen = undefined;
  }

  function request(settings: CaseSettings, quality: RenderQuality) {
    const structure = settings.structure;
    const detail = structure === "minimal" ? "low" : quality.modelDetail;
    const key = `${structure}:${detail}`;
    if (specimen?.key === key) {
      pending = undefined; // A → B → A before the replacement finished.
      failed = "";
      return specimen;
    }
    if (pending?.key === key || failed === key) return;
    const token = pending = { key };
    failed = "";
    // Do not close over the frame (in particular, its borrowed texture).
    // The next actual draw mounts the most recent appearance and album.
    void createCaseModel(structure, detail).then(model => {
      if (disposed || pending !== token) { disposeCaseModel(model); return; }
      pending = undefined;
      clearSpecimen();
      specimen = { key, model };
      mount.add(model);
      options.invalidate();
    }, error => {
      if (disposed || pending !== token) return;
      pending = undefined;
      failed = key;
      options.error(error);
    });
  }

  function present(item: Specimen, renderer: THREE.WebGLRenderer, settings: CaseSettings, quality: RenderQuality) {
    const { model } = item;
    const layout = getCaseLayout(model);
    const { cover, insertThickness } = layout;
    const appearance = activeCaseAppearance(settings);
    const signature = JSON.stringify([appearance, quality.lighting]);
    const entry = getMusicEntryByKey(entryKey);
    if (!item.appearance) {
      print.position.set(cover.x, cover.y, cover.z);
      print.scale.set(cover.width, cover.height, 1);
      if (insertThickness) {
        item.insert = createAlbumInsert(cover, insertThickness);
        mount.add(item.insert);
      }
      if (settings.structure !== "minimal") {
        const caps = renderer.capabilities;
        const info = item.info = new CaseAlbumInfo(0, layout, caps.maxTextureSize,
          textureFiltering(caps.getMaxAnisotropy()), settings.structure);
        mount.add(info.selectedLabel, info.selectedBadge);
        info.setVisibility(true);
        void info.ready.then(() => {
          if (!disposed && specimen === item) options.invalidate();
        }, error => { if (!disposed && specimen === item) options.error(error); });
      }
    }
    if (!item.appearance || entry !== item.entry) {
      if (settings.structure === "minimal") prepareHiResGold(model, isHiResAlbum(entry?.album));
      item.info?.select(entry?.record, entry?.recordIndex);
      item.entry = entry;
    }
    if (item.appearance !== signature) {
      applyCaseAppearance(model, appearance, quality);
      setCaseAlbumOcclusion(model, !!item.insert);
      item.info?.applyAppearance(appearance, model);
      lighting.apply(appearance, quality);
      // Measure in the unrotated mount's frame. Custom transforms change the
      // bounds, not the positions of the source window and physical insert.
      pivot.remove(mount);
      mount.position.set(0, 0, 0);
      const bounds = new THREE.Box3().setFromObject(mount);
      bounds.getCenter(mount.position).negate();
      bounds.getSize(extent).multiplyScalar(0.5);
      pivot.add(mount);
      item.appearance = signature;
    }
    return cover;
  }

  function fitCamera(aspect: number, ready: boolean) {
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    // A fixed front-view distance prevents zooming in on a thin edge. Only
    // retreat when a tilted corner approaches the margin of the viewport.
    let distance = 1.5 / (0.73 * tan * Math.min(aspect, 1));
    if (ready) {
      distance = extent.z + Math.max(extent.x / aspect, extent.y) / (0.835 * tan);
      for (let i = 0; i < 8; i++) {
        corner.set(i & 1 ? extent.x : -extent.x, i & 2 ? extent.y : -extent.y,
          i & 4 ? extent.z : -extent.z).applyQuaternion(pivot.quaternion);
        distance = Math.max(distance, corner.z + Math.max(Math.abs(corner.x) / aspect, Math.abs(corner.y)) / (0.923 * tan));
      }
    }
    camera.aspect = aspect;
    camera.position.copy(centre);
    camera.position.z += distance;
    const reach = ready ? extent.length() + 0.25 : 2.5;
    camera.near = Math.max(0.05, distance - reach);
    camera.far = distance + reach;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  function drawCase(renderer: THREE.WebGLRenderer, quality: RenderQuality, night: boolean) {
    // Studio lighting is also used by an independent preview, where these
    // switches normally belong to that context. Here they are borrowed.
    const { shadowMap, toneMappingExposure, transmissionResolutionScale, toneMapping, autoClear } = renderer;
    const { type, enabled, needsUpdate } = shadowMap;
    const target = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
    const xr = renderer.xr.enabled;
    try {
      studio ??= createCaseStudioLighting(renderer, scene);
      studio.setTheme(night ? "night" : "day");
      studio.setQuality(quality);
      renderer.transmissionResolutionScale = transmissionScale(quality);
      renderer.render(scene, camera);
    } finally {
      Object.assign(shadowMap, { type, enabled, needsUpdate });
      renderer.toneMappingExposure = toneMappingExposure;
      renderer.transmissionResolutionScale = transmissionResolutionScale;
      renderer.toneMapping = toneMapping;
      renderer.autoClear = autoClear;
      renderer.xr.enabled = xr;
      if (renderer.getRenderTarget() !== target || renderer.getActiveCubeFace() !== face || renderer.getActiveMipmapLevel() !== mip)
        renderer.setRenderTarget(target, face, mip);
    }
  }

  return {
    render(renderer, frame) {
      pickable = false;
      const slot = frame.slots[0];
      if (disposed || !slot || frame.width <= 0 || frame.height <= 0) return false;
      scene.background = frame.plate ?? null;
      if (entryKey !== slot.key) {
        if (entryKey) ({ yaw, pitch } = home);
        entryKey = slot.key;
        failed = "";
      }
      const settings = options.settings(), quality = options.quality();
      const item = request(settings, quality);
      proof.visible = !item;
      pivot.visible = !!item;
      const rect = item ? present(item, renderer, settings, quality) : { width: 3, height: 3 };
      const image = slot.texture?.image as { width: number; height: number } | undefined;
      const ratio = image?.width && image.height ? image.width / image.height : 1;
      const sheet = item ? print : proof;
      sheet.scale.set(Math.min(rect.width, rect.height * ratio), Math.min(rect.height, rect.width / ratio), 1);
      print.material.map = proof.material.map = slot.texture ?? paper;
      sheet.material.color.setHex(slot.texture ? 0xffffff : frame.night ? 0x383536 : 0xe6e2cc);
      pivot.rotation.set(pitch, yaw, 0);
      fitCamera(frame.width / frame.height, !!item);
      if (item) {
        lighting.update(item.model);
        item.info?.setMotion(frame.time, frame.reduced);
        drawCase(renderer, quality, frame.night);
      } else renderer.render(scene, camera);
      pickable = true;
      return !!item?.info?.selectedBadge.visible && !frame.reduced;
    },
    pick(x, y) {
      if (!pickable || !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
      ray.setFromCamera(pointer.set(x * 2 - 1, 1 - y * 2), camera);
      const hits = ray.intersectObject(proof.visible ? proof : pivot, true);
      return hits.some(({ object }) => object.visible && object instanceof THREE.Mesh && object.material.visible !== false) ? 0 : null;
    },
    rotate(dx, dy) {
      if (disposed || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
      yaw = (yaw + dx * Math.PI * 1.8) % (Math.PI * 2);
      pitch = THREE.MathUtils.clamp(pitch + dy * Math.PI, -Math.PI / 2, Math.PI / 2);
      options.invalidate();
    },
    reset() {
      if (disposed) return;
      yaw = pitch = 0;
      options.invalidate();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      pickable = false;
      pending = undefined;
      clearSpecimen();
      lighting.dispose();
      studio?.dispose();
      print.material.map = proof.material.map = null;
      print.material.dispose(); proof.material.dispose();
      plane.dispose(); paper.dispose();
      scene.background = null;
      scene.clear();
    },
  };
}
