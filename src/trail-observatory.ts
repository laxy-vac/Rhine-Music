import * as THREE from "three";
import type { TrailInstrument } from "./trail-instrument";
import { meridian, TransitDrive } from "./trail-meridian.ts";

// A punched negative without a scan stays recognizable as a physical record.
// This drawing never shares a canvas or a shader with a supplied cover.
function printTab(c: CanvasRenderingContext2D, serial: string, empty: boolean) {
  const h = empty ? 256 : 84;
  c.fillStyle = "#17191c"; c.fillRect(0, 0, 256, h);
  if (empty) {
    c.save();
    c.translate(128, 128);
    c.fillStyle = "#acaca2";
    for (let i = 0; i < 4; i++) {
      c.rotate(Math.PI / 2);
      c.fillRect(-111, -111, 33, 3); c.fillRect(-111, -111, 3, 33);
    }
    c.fillStyle = "#87c0af"; c.fillRect(-42, -66, 84, 6);
    c.fillStyle = "#eca93b"; c.fillRect(-42, -60, 84, 6);
    c.fillStyle = "#ae362b"; c.fillRect(-42, -54, 84, 6);
    c.restore();
  } else {
    c.fillStyle = "#e9ab50";
    c.fillRect(2, 0, 10, h); c.fillRect(244, 0, 10, h);
  }
  c.textAlign = "center";
  c.fillStyle = "#fff5dc";
  c.font = `bold ${empty ? 108 : 78}px Consolas, monospace`;
  c.fillText(serial, 128, empty ? 174 : 67, empty ? 200 : 207);
}

function negativeNumber(plane: THREE.PlaneGeometry) {
  const canvas = typeof document !== "undefined" ? document.createElement("canvas") : undefined;
  if (canvas) canvas.width = canvas.height = 256;
  const c = canvas?.getContext("2d", { alpha: false });
  const map = canvas && c ? new THREE.CanvasTexture(canvas) : null;
  if (map) map.colorSpace = THREE.SRGBColorSpace;
  const material = new THREE.MeshBasicMaterial({ map, toneMapped: false });
  const mesh = new THREE.Mesh(plane, material);
  mesh.name = "Exposure number";
  let value = -1, blank = false;
  return {
    mesh,
    set(ordinal: number, side: number, distance: number, empty: boolean, lower: number) {
      const focus = distance < .5;
      const tall = Math.min(.14, (focus ? 22 : 16) / side);
      mesh.visible = empty || (side * tall >= 13 && distance < 2.25);
      if (!mesh.visible) return;
      if (value !== ordinal || blank !== empty) {
        value = ordinal;
        blank = empty;
        if (map && c) {
          printTab(c, String(ordinal).padStart(3, "0"), empty);
          map.repeat.y = empty ? 1 : 84 / 256;
          map.offset.y = 1 - map.repeat.y;
          map.needsUpdate = true;
        }
      }
      mesh.position.set(0, empty ? 0 : -lower - tall * .5, .034);
      mesh.scale.set(empty ? .936 : tall * 256 / 84, empty ? .936 : tall, 1);
      material.color.setHex(focus && !empty ? 0xffce73 : 0xffffff);
    },
    dispose() { map?.dispose(); material.dispose(); },
  };
}

/** A meridian transit instrument: the centre of the aperture is fixed. The
 * observer sights each exposure as it crosses the top of the printed arc. */
export function createObservatory(): TrailInstrument {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const ray = new THREE.Raycaster();
  const point = new THREE.Vector2();
  const localRay = new THREE.Ray(), inverse = new THREE.Matrix4(), intercept = new THREE.Vector3();
  const plates = new THREE.Group();
  const disk = new THREE.PlaneGeometry(1, 1);
  const blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  blank.needsUpdate = true;
  const mount = new THREE.MeshBasicMaterial({ toneMapped: false });
  const border = new THREE.MeshBasicMaterial({ toneMapped: false });
  const edge = new THREE.BoxGeometry(1, 1, .024);
  const paper = new THREE.BoxGeometry(.966, .966, .008);
  edge.computeBoundingBox();
  disk.computeBoundingBox();
  const brass = new THREE.MeshBasicMaterial({ color: 0xe8a53e, toneMapped: false });
  const locator = new THREE.MeshBasicMaterial({ toneMapped: false });
  const jaw = new THREE.BoxGeometry(.245, .027, .015);
  const fronts = Array.from({ length: 11 }, () => {
    const group = new THREE.Group();
    const image = new THREE.Mesh(disk, new THREE.MeshBasicMaterial({ map: blank, toneMapped: false }));
    const frame = new THREE.Mesh(edge, border);
    const mat = new THREE.Mesh(paper, mount);
    const clip = new THREE.Mesh(jaw, brass), number = negativeNumber(disk);
    mat.position.z = .017;
    image.position.z = .026;
    clip.position.set(0, .488, .022);
    group.add(frame, mat, image, clip, number.mesh);
    plates.add(group);
    return { group, image, frame, mat, number, clip };
  });
  scene.add(plates);
  const targets: THREE.Mesh[] = [];
  const drive = new TransitDrive();
  const reticle = new THREE.Group();
  const hair = new THREE.LineBasicMaterial({ color: 0xfff1ce, toneMapped: false });
  const sweep = new THREE.Line(new THREE.BufferGeometry().setFromPoints(Array.from({ length: 193 }, (_, i) => {
    const a = i * Math.PI / 96;
    return new THREE.Vector3(Math.sin(a) * .972, Math.cos(a) * .972, 0);
  })), hair);
  // The brass carriage is a position indicator, making one complete turn per
  // catalogue cycle. Its resting position is derived from data, never time.
  const pointer = new THREE.Mesh(new THREE.RingGeometry(.922, 1.036, 24, 1, Math.PI / 2 - .146, .292), brass);
  const pin = new THREE.Mesh(new THREE.CircleGeometry(.036, 20, Math.PI / 2), mount);
  pin.position.set(0, .978, .003);
  pointer.add(pin);
  pointer.position.z = .002;
  reticle.add(sweep, pointer);
  scene.add(reticle);
  let disposed = false, field = meridian(1), focal = 0, base = 0;

  function aim(aspect: number, compact: boolean) {
    field = meridian(aspect, compact);
    focal = Math.min(.48, 1.32 / aspect);
    base = 1 / (field.station(0).size * aspect * focal);
    camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(focal / 2));
    camera.aspect = aspect;
    camera.near = base * .25;
    camera.far = base * 20;
    camera.updateProjectionMatrix();
    // Both index and wire remain behind every plate, including incoming ones.
    const depth = base * 16;
    reticle.position.set(0, (.5 - field.origin) * depth * focal, -depth);
    reticle.scale.setScalar(field.radius * depth * focal);
  }

  return {
    render(renderer, frame) {
      if (disposed || frame.width <= 0 || frame.height <= 0) return false;
      const aspect = frame.width / frame.height;
      scene.background = frame.plate ?? null;
      const compact = frame.height < 160 || (frame.width < 560 && frame.height < 280);
      if (!base || field.aspect !== aspect || field.compact !== compact) aim(aspect, compact);
      border.color.setHex(frame.night ? 0xcac2ae : 0x181719);
      mount.color.setHex(frame.night ? 0x16171d : 0x363334);
      locator.color.setHex(frame.night ? 0xffba47 : 0xb22d13);
      const current = frame.slots.find(slot => slot.offset === 0);
      let travel = drive.advance(current?.key, frame.shift, frame.dt, frame.reduced);
      // A rapid burst on a short shelf can outrun even an adjacent shift. Do
      // not pass a blank interval through the gate while awaiting a missing slot.
      if (travel && !frame.slots.some(s => s.offset === -Math.round(travel))) {
        travel = drive.advance(current?.key, 0, 0, true);
      }
      pointer.visible = !!current && frame.total > 1;
      if (current && pointer.visible) pointer.rotation.z = -2 * Math.PI * (current.ordinal - 1 - travel) / frame.total;
      targets.length = 0;
      let used = 0;
      for (const slot of frame.slots) {
        const d = slot.offset + travel;
        const k = Math.abs(d);
        if (k >= field.exit) continue;
        const { x, y, size } = field.station(d);
        const depth = base * (1 + k * .62 + k * k * .28), span = depth * focal;
        const { group, image, frame: holder, mat, number, clip } = fronts[used++];
        group.visible = true;
        holder.userData.offset = slot.offset || 0;
        targets.push(holder);
        group.position.set(x * span * aspect, (.5 - y) * span, -depth);
        const yaw = -x * .55, side = size * span * aspect;
        group.rotation.set(0, yaw, -x * .135);
        // Compensate for projected width at the two ends of the orbit.
        group.scale.set(side / (Math.cos(yaw) - x * aspect * focal * Math.sin(yaw)), side, side);
        const texture = slot.texture;
        const source = texture?.image as { width: number; height: number } | undefined;
        const ratio = source?.height && source.width ? source.width / source.height : 1;
        const opening = .896 + .043 * (1 - Math.min(1, k));
        image.scale.set(opening * Math.min(1, ratio), opening * Math.min(1, 1 / ratio), 1);
        // The carriage follows the print, not a square placeholder. For very
        // thin scans retain a grabbable mount and leave the original intact.
        const min = compact ? .8 : .57;
        const width = Math.max(min, Math.min(1, image.scale.x + 1 - opening));
        const height = Math.max(min, Math.min(1, image.scale.y + 1 - opening));
        holder.scale.set(width, height, 1); mat.scale.copy(holder.scale);
        clip.position.y = height * .5 - .012;
        const sighted = slot.key === frame.sighted;
        mat.material = sighted ? locator : mount;
        clip.material = sighted ? locator : brass;
        clip.scale.set(sighted ? 2 : 1, sighted ? 1.6 : 1, 1);
        image.material.map = texture ?? blank;
        image.material.color.setHex(texture ? 0xffffff : frame.night ? 0x293333 : 0xd4c7a5);
        clip.visible = sighted || k < 2.5;
        number.set(slot.ordinal, size * frame.width, k, !texture, height * .5 - .005);
        if (number.mesh.visible) {
          number.mesh.userData.exposure = holder.userData.offset;
          targets.push(number.mesh);
        }
      }
      for (; used < fronts.length; used++) {
        fronts[used].group.visible = false;
        fronts[used].image.material.map = blank;
      }
      renderer.render(scene, camera);
      return !!travel;
    },
    pick(x, y) {
      if (disposed || !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
      ray.setFromCamera(point.set(x * 2 - 1, 1 - y * 2), camera);
      // Both supports are rectangles. Intersect their actual local extents,
      // not two coplanar triangles whose shared diagonal can reject both hits.
      let nearest = Infinity, offset: number | null = null;
      for (const target of targets) {
        localRay.copy(ray.ray).applyMatrix4(inverse.copy(target.matrixWorld).invert());
        if (!localRay.intersectBox(target.geometry.boundingBox!, intercept)) continue;
        const d = intercept.applyMatrix4(target.matrixWorld).distanceToSquared(ray.ray.origin);
        if (d >= nearest) continue;
        nearest = d;
        offset = target.userData.offset ?? target.userData.exposure;
      }
      return offset;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      targets.length = 0;
      for (const plate of fronts) { plate.image.material.dispose(); plate.number.dispose(); }
      scene.background = null;
      for (const resource of [disk, edge, paper, blank, mount, border, hair, brass, locator, jaw, sweep.geometry, pointer.geometry, pin.geometry]) resource.dispose();
      scene.clear();
    },
  };
}
