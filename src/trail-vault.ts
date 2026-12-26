import * as THREE from "three";
import type { TrailFrame, TrailInstrument, TrailSlot } from "./trail-instrument";
import { createVaultModel, feed, gate, type Span } from "./trail-vault-model.ts";

type Vault = ReturnType<typeof createVaultModel>;

// Registration is relative to the *new* slot addresses. Adding the signed
// catalogue shift first keeps each retained positive at its last world X,
// including when a second command reverses a partially completed feed.
class Indexer {
  travel = 0;
  release = 0;
  target = 0;
  private key?: string;
  private from = 0;
  private open = 0;
  private age = 0;
  private duration = 0;

  advance(frame: TrailFrame, current: TrailSlot | undefined) {
    const { shift, dt, reduced } = frame;
    const pending = this.travel + shift;
    const reset = !current || this.key === undefined || (!shift && current.key !== this.key);
    this.key = current?.key;
    // Outside the supplied five-slot buffer there is no old contact sheet
    // to animate. Re-index directly, never retain a previous texture lease.
    if (reset || reduced || frame.total < 2 || Math.abs(pending) > 5) {
      this.age = this.duration = this.travel = this.release = 0;
      this.target = current?.ordinal ?? 0;
      return false;
    }
    if (shift) {
      this.target += shift;
      this.from = pending;
      this.open = this.release;
      this.age = 0;
      this.duration = 0.12 + 0.025 * Math.max(0, Math.abs(pending) - 1);
    } else {
      this.age += Math.max(0, dt);
    }
    if (this.age >= this.duration) {
      this.travel = this.release = 0;
      return false;
    }
    const t = this.age / this.duration;
    const smooth = THREE.MathUtils.smoothstep;
    this.travel = this.from * (1 - smooth(t, 0.052, 0.93));
    this.release = t < 0.28
      ? this.open + (1 - this.open) * smooth(t, 0, 0.28)
      : 1 - smooth(t, 0.53, 1);
    return true;
  }
}

/** Measure the actual silhouette once per casting. An axis-aligned box would
 * include two large empty triangles above the diagonally suspended bridge. */
function sight(camera: THREE.PerspectiveCamera, vault: Vault) {
  const { span, floor } = vault;
  camera.position.set(span === 3 ? 6.6 : span === 2 ? 5.65 : 3.5, 4.28, 22);
  camera.lookAt(0, 0, 0);
  camera.rotateZ(span === 1 ? -0.106 : -0.19);
  camera.updateMatrixWorld();
  // The contact matte is on the poster plane behind all three flanges.
  const rear = -2.19, ratio = (camera.position.z - rear) / (camera.position.z - feed.z);
  floor.scale.setScalar(ratio);
  floor.position.set(camera.position.x * (1 - ratio) + 0.169, camera.position.y * (1 - ratio) - 0.245, rear);
  const box = new THREE.Box2();
  const p = new THREE.Vector3(), xy = new THREE.Vector2();
  const points = vault.casting.geometry.attributes.position;
  for (let i = 0; i < points.count; i++) {
    p.fromBufferAttribute(points, i).applyMatrix4(camera.matrixWorldInverse);
    box.expandByPoint(xy.set(-p.x / p.z, -p.y / p.z));
  }
  return box;
}

function frameCamera(camera: THREE.PerspectiveCamera, box: THREE.Box2, width: number, height: number) {
  const size = box.getSize(new THREE.Vector2()), centre = box.getCenter(new THREE.Vector2());
  const compact = width < 480 || height < 350 || width < height * 1.12;
  const scale = Math.min(width * (compact ? 0.946 : 0.876) / size.x, height * (compact ? 0.908 : 0.8) / size.y);
  const right = compact ? 0 : Math.min(width * 0.04, height * 0.09);
  const down = compact ? 0 : height * 0.028;
  camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(height / (2 * scale)));
  camera.setViewOffset(width, height, centre.x * scale - right, -centre.y * scale - down, width, height);
}

function indexPlate(label: NonNullable<Vault["label"]>) {
  const canvas = document.createElement("canvas");
  const w = canvas.width = 512;
  const h = canvas.height = Math.round(w * label.height / label.width);
  const ctx = canvas.getContext("2d");
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(label.width, label.height),
    new THREE.MeshBasicMaterial({ map, toneMapped: false }));
  mesh.name = "Index plate";
  mesh.position.set(label.x, label.y, label.z);
  let last = "", displayReady = false;
  const display = '"Pioneer Display", "Archive Mono", monospace';
  return {
    mesh,
    print(ordinal: number | undefined, total: number, night: boolean) {
      displayReady ||= document.fonts?.check('48px "Pioneer Display"') ?? false;
      const signature = `${ordinal}:${total}:${night}:${displayReady}`;
      if (!ctx || signature === last) return;
      last = signature;
      const ink = night ? "#141315" : "#f4eedb";
      ctx.fillStyle = night ? "#f4eedb" : "#1e191c";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = ink;
      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "left";
      ctx.font = `${Math.round(h * 0.136)}px ${display}`;
      ctx.fillText("INDEX", 27, h * 0.174);
      ctx.fillRect(28, h * 0.231, w - 56, 3);
      // One adjacent, three-ink register on the removable plate. It never
      // carries state and never enters the optical path of the cover.
      for (const [i, ink] of ["#9a2d28", "#eca93b", "#87c0af"].entries()) {
        ctx.fillStyle = ink;
        ctx.fillRect(w - 28 - (3 - i) * 58, Math.round(h * 0.088), 58, Math.round(h * 0.078));
      }
      ctx.fillStyle = ink;
      const value = ordinal ? String(ordinal).padStart(Math.max(2, String(total).length), "0") : "—";
      const size = Math.round(h * 0.787);
      ctx.font = `${size}px ${display}`;
      const fit = Math.min(1, (w - 38) / ctx.measureText(value).width);
      const fitted = Math.floor(size * fit);
      ctx.font = `${fitted}px ${display}`;
      ctx.textAlign = "center";
      ctx.fillText(value, w / 2, h * 0.607 + fitted * 0.375);
      map.needsUpdate = true;
    },
    dispose() { map.dispose(); mesh.geometry.dispose(); mesh.material.dispose(); },
  };
}

export function createTrailVault(): TrailInstrument {
  const scene = new THREE.Scene();
  scene.background = null;
  const camera = new THREE.PerspectiveCamera(18, 1, 5, 42);
  let outline: THREE.Box2;
  const index = new Indexer();
  const plane = new THREE.PlaneGeometry();
  // Keep the textured shader variant warm even while the stage is waiting
  // for artwork. Only this unprinted stock belongs to the instrument.
  const blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  blank.needsUpdate = true;
  const makePrint = (name: string) => {
    const mesh = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map: blank, toneMapped: false }));
    mesh.name = name;
    mesh.visible = false;
    scene.add(mesh);
    return mesh;
  };
  const hero = makePrint("Enlargement");
  const film = Array.from({ length: 11 }, () => makePrint("Positive"));
  type Print = typeof hero;
  const place = (mesh: Print, slot: TrailSlot, x: number, at: typeof gate, night: boolean) => {
    const { texture } = slot;
    const source = texture?.image as { width: number; height: number } | undefined;
    const ratio = source?.width && source.height ? source.width / source.height : 1;
    mesh.material.map = texture ?? blank;
    mesh.material.color.setHex(texture ? 0xffffff : night ? 0x383536 : 0xe6e2cc);
    mesh.position.set(x, at.y, at.z);
    mesh.scale.set(at.size * Math.min(1, ratio), at.size * Math.min(1, 1 / ratio), 1);
    mesh.userData.offset = slot.offset;
    mesh.visible = true;
  };
  let model: Vault | undefined;
  let counter: ReturnType<typeof indexPlate> | undefined;
  let width = 0, height = 0;
  let disposed = false;

  function removeModel() {
    if (model) { scene.remove(model.root); model.dispose(); }
    if (counter) { scene.remove(counter.mesh); counter.dispose(); }
    counter = undefined;
    model = undefined;
  }

  return {
    render(renderer, frame) {
      if (disposed || frame.width <= 0 || frame.height <= 0) {
        width = height = 0;
        return false;
      }
      const aspect = frame.width / frame.height;
      const span: Span = aspect < 1.12 ? 1 : frame.fusion || aspect < 1.53 ? 2 : 3;
      const rebuild = model?.span !== span;
      if (!model || rebuild) {
        removeModel();
        model = createVaultModel(span);
        outline = sight(camera, model);
        scene.add(model.root);
        if (model.label) {
          counter = indexPlate(model.label);
          scene.add(counter.mesh);
        }
      }
      if (rebuild || width !== frame.width || height !== frame.height) {
        width = frame.width;
        height = frame.height;
        frameCamera(camera, outline, width, height);
      }
      const current = frame.slots.find(slot => slot.offset === 0);
      const moving = index.advance(frame, current);
      model.floor.visible = frame.contact;
      model.setNight(frame.night);
      model.pose(index.travel, index.target - index.travel, index.release);
      counter?.print(current?.ordinal, frame.total, frame.night);
      if (current) place(hero, current, 0, gate, frame.night);
      else { hero.visible = false; hero.material.map = blank; }
      let count = 0;
      for (const slot of frame.slots) {
        const x = (slot.offset + index.travel) * model.pitch;
        if (Math.abs(x) > model.aperture + feed.size / 2) continue;
        place(film[count++], slot, x, feed, frame.night);
      }
      for (; count < film.length; count++) {
        film[count].visible = false;
        film[count].material.map = blank;
      }
      scene.background = frame.plate ?? null;
      renderer.render(scene, camera);
      return moving;
    },
    pick(x, y) {
      if (!model || !width || !height || !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
      // Ray/plane hits in the same lens and current pose; the solid feed
      // covers block clicks on an incoming negative before it is exposed.
      const eye = camera.position;
      const ray = new THREE.Vector3(2 * x - 1, 1 - 2 * y, 0.5).unproject(camera).sub(eye);
      const atGate = (gate.z - eye.z) / ray.z;
      if (hero.visible && Math.abs(eye.x + ray.x * atGate) <= gate.size / 2 &&
        Math.abs(eye.y + ray.y * atGate - gate.y) <= gate.size / 2) return 0;
      const atFilm = (feed.z - eye.z) / ray.z;
      if (Math.abs(eye.y + ray.y * atFilm - feed.y) > feed.size / 2 + 0.018 ||
        Math.abs(eye.x + ray.x * (feed.guardZ - eye.z) / ray.z) > model.aperture) return null;
      const u = eye.x + ray.x * atFilm;
      for (const mesh of film) {
        if (mesh.visible && Math.abs(u - mesh.position.x) <= feed.size / 2 + 0.018) return mesh.userData.offset;
      }
      return null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      removeModel();
      for (const mesh of [hero, ...film]) {
        mesh.material.map = null;
        mesh.material.dispose();
      }
      plane.dispose(); blank.dispose();
      scene.background = null;
      scene.clear();
    },
  };
}
