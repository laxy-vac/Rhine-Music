import * as THREE from "three";
import type { TrailInstrument } from "./trail-instrument";

const backgrounds = [
  new URL("./assets/style/trail/receive-day.webp", import.meta.url).href,
  new URL("./assets/style/trail/receive-night.webp", import.meta.url).href,
];

/** A fixed optical axis, not a carousel of planets. Equal-sized photographic
 * plates move along a rising path in depth. The reticle stays in the gate. */
export function createObservatory(invalidate: () => void): TrailInstrument {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, .05, 100);
  const ray = new THREE.Raycaster();
  const point = new THREE.Vector2();
  const plates = new THREE.Group();
  const disk = new THREE.PlaneGeometry(1, 1);
  const blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  blank.needsUpdate = true;
  const mount = new THREE.MeshBasicMaterial({ toneMapped: false });
  const border = new THREE.MeshBasicMaterial({ toneMapped: false });
  const edge = new THREE.BoxGeometry(1.075, 1.075, .038);
  const paper = new THREE.BoxGeometry(1.036, 1.036, .012);
  const fronts = Array.from({ length: 11 }, () => {
    const group = new THREE.Group();
    const image = new THREE.Mesh(disk, new THREE.MeshBasicMaterial({ map: blank, toneMapped: false }));
    const frame = new THREE.Mesh(edge, border);
    const mat = new THREE.Mesh(paper, mount);
    mat.position.z = .026;
    image.position.z = .034;
    group.add(frame, mat, image);
    plates.add(group);
    return { group, image, frame };
  });
  scene.add(plates);
  const graticule = new THREE.Group();
  const hair = new THREE.LineBasicMaterial({ transparent: true, opacity: .62, depthWrite: false });
  const reference = new THREE.LineBasicMaterial({ transparent: true, opacity: .38, depthWrite: false });
  const wire = (path: THREE.Vector3[], material: THREE.LineBasicMaterial) => {
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(path), material);
    graticule.add(line);
    return line;
  };
  const ring = Array.from({ length: 193 }, (_, index) => {
    const a = index / 192 * Math.PI * 2;
    return new THREE.Vector3(Math.cos(a) * .81, Math.sin(a) * .81, 0);
  });
  const rail = wire(Array.from({ length: 97 }, () => new THREE.Vector3()), reference);
  const wires = [wire(ring, hair), rail];
  for (const angle of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    const line = wire([new THREE.Vector3(.76, 0, 0), new THREE.Vector3(.87, 0, 0)], hair);
    line.rotation.z = angle;
    wires.push(line);
  }
  scene.add(graticule);
  const platesArt: (THREE.Texture | undefined)[] = [];
  const loader = new THREE.TextureLoader();
  let disposed = false;
  let lastAspect = 0, lastArt: THREE.Texture | undefined;
  let activeKey: string | undefined;
  let travel = 0, arrival = 0;

  function field(night: boolean, aspect: number) {
    const index = night ? 1 : 0;
    const art = platesArt[index] ??= loader.load(backgrounds[index], () => {
      if (disposed) return;
      lastArt = undefined;
      invalidate();
    });
    if (lastArt === art && lastAspect === aspect) return;
    art.colorSpace = THREE.SRGBColorSpace;
    // Keep the receiving dish and eclipse inside the composition. Taller
    // apertures extend the quiet sky, rather than stretching either subject.
    const width = Math.min(1, Math.max(.90, aspect / 2.1));
    const height = Math.min(1, width * 1.5 / aspect);
    art.repeat.set(width, height);
    art.offset.set((1 - width) * .32, Math.max(0, .48 - height * .81));
    scene.background = art.image ? art : new THREE.Color(night ? 0x181610 : 0xf6e5bf);
    border.color.setHex(night ? 0xd2975f : 0x322b20);
    mount.color.setHex(night ? 0x201f1d : 0xfff8df);
    hair.color.setHex(night ? 0xe5b570 : 0x6c4023);
    reference.color.setHex(night ? 0xffdb99 : 0x372812);
    camera.aspect = aspect;
    // Keep the reticle and the trace fixed in projection but behind even
    // the outermost plate. A foreground trace used to ink the cover itself.
    const focalDistance = distance(aspect);
    camera.near = focalDistance * .25;
    camera.far = focalDistance * 24;
    graticule.position.z = -focalDistance * 20;
    graticule.scale.setScalar(20);
    camera.updateProjectionMatrix();
    const positions = rail.geometry.getAttribute("position");
    const span = 2 * focalDistance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    for (let i = 0; i < positions.count; i++) {
      const u = i / (positions.count - 1) - .5;
      positions.setXYZ(i, u * span * aspect, rise(u) * span, -.001);
    }
    positions.needsUpdate = true;
    rail.geometry.computeBoundingSphere();
    lastAspect = aspect;
    lastArt = art;
  }

  function rise(u: number) { return u * (.42 - u * u * .66); }
  function distance(aspect: number) { return Math.max(3.48, 6.48 / aspect); }

  return {
    render(renderer, frame) {
      const aspect = frame.width / frame.height;
      field(frame.night, aspect);
      const current = frame.slots.find(slot => slot.offset === 0);
      if (!activeKey || (!frame.shift && activeKey !== current?.key) || frame.reduced) {
        travel = arrival = 0;
      } else if (frame.shift) {
        travel = Math.abs(travel + frame.shift) <= 4 ? travel + frame.shift : 0;
        arrival = travel;
      } else {
        const amount = 1 - Math.exp(-Math.min(.05, frame.dt) * 25);
        travel += (0 - travel) * amount;
        if (Math.abs(travel) < .002) travel = arrival = 0;
      }
      activeKey = current?.key;
      const base = distance(aspect);
      const focalSpan = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * .5));
      const pitch = THREE.MathUtils.clamp(.465 / aspect, .132, .228);
      const outerPitch = (.47 - pitch) / (1 - Math.exp(-.57 * 3));
      // A single shutter movement moves the reference plate, its frame and
      // hit surface together. At the ends of finite shelves no clones appear.
      let used = 0;
      for (const slot of frame.slots) {
        const d = slot.offset + travel;
        const k = Math.abs(d);
        // Four stations per side remain individually readable. A fifth
        // enters from outside the aperture only while its neighbor moves.
        if (k >= 5) continue;
        const u = Math.sign(d) * (k <= 1 ? pitch * k : k > 4 ? .47 + (k - 4) * .055
          : pitch + outerPitch * (1 - Math.exp(-.57 * (k - 1))));
        const z = base * (1 + 1.7 * k * k / (1 + k * .36));
        const { group, image, frame: holder } = fronts[used++];
        group.visible = true;
        holder.userData.offset = slot.offset;
        group.position.set(u * z * focalSpan * aspect, rise(u) * z * focalSpan, -z);
        group.rotation.y = -Math.atan(1.35 * u);
        const texture = slot.texture;
        const size = texture?.image as { width: number; height: number } | undefined;
        const ratio = size?.height ? size.width / size.height : 1;
        image.scale.set(Math.min(1, ratio), Math.min(1, 1 / ratio), 1);
        image.material.map = texture ?? blank;
        image.material.color.setHex(texture ? 0xffffff : frame.night ? 0x40362c : 0xe6e2cc);
      }
      for (; used < fronts.length; used++) {
        fronts[used].group.visible = false;
        fronts[used].image.material.map = blank;
      }
      graticule.rotation.z = arrival ? Math.sign(arrival) * Math.min(1, Math.abs(travel)) * .055 : 0;
      renderer.render(scene, camera);
      return !!travel;
    },
    pick(x, y) {
      if (disposed || x < 0 || x > 1 || y < 0 || y > 1) return null;
      ray.setFromCamera(point.set(x * 2 - 1, 1 - y * 2), camera);
      const hits = ray.intersectObjects(fronts.filter(item => item.group.visible).map(item => item.frame), false);
      return hits[0]?.object.userData.offset ?? null;
    },
    dispose() {
      disposed = true;
      for (const plate of fronts) plate.image.material.dispose();
      for (const line of wires) line.geometry.dispose();
      for (const art of platesArt) art?.dispose();
      for (const resource of [disk, edge, paper, blank, mount, border, hair, reference]) resource.dispose();
      scene.clear();
    },
  };
}
