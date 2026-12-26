import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// The upper gate is an optical enlargement of the positive in the lower feed.
// All coordinates are in the machine's frame; +Z faces the operator.
export const gate = { y: 0.64, z: 0.745, size: 3.16 };
export const feed = { y: -1.99, z: 0.69, size: 0.96, guardZ: 0.794 };
export type Span = 1 | 2 | 3;

const pitch = 1.14;
const sides = [-1, 1] as const;
const tau = Math.PI * 2;
type Stock = readonly [day: number, night: number, polished?: boolean];
const shell: Stock = [0xe9e4d3, 0x595553];
const panel: Stock = [0xc9c4b2, 0x383535];
const lip: Stock = [0xfaf6e8, 0xa59e8e];
const alloy: Stock = [0xb7b6af, 0x958f88, true];
const nickel: Stock = [0xf2eee1, 0xddd3bc, true];
const gunmetal: Stock = [0x676662, 0x5a5654, true];
const carbon: Stock = [0x343333, 0x292729];
const rubber: Stock = [0x171516, 0x111012];
const copper: Stock = [0xce6318, 0xe18142];
const anodized: Stock = [0x8b451e, 0xbd7139, true];
const sage: Stock = [0x629e90, 0x87c0af];

/** Accumulate a rigid part in shop coordinates, then submit it as one batch.
 * A second draw for bright metal is useful on the large, fixed casting only. */
class Jig {
  private parts: { shape: THREE.BufferGeometry; stock: Stock }[] = [];

  private add(shape: THREE.BufferGeometry, stock: Stock, x: number, y: number, z: number, angle = 0) {
    if (angle) shape.rotateZ(angle);
    shape.translate(x, y, z);
    this.parts.push({ shape: shape.index ? shape.toNonIndexed() : shape, stock });
  }

  // z is always the finished front surface, not the centre of the stock.
  box(stock: Stock, x: number, y: number, z: number, w: number, h: number, d: number, bevel = 0, angle = 0) {
    const g = bevel ? new RoundedBoxGeometry(w, h, d, 1, bevel) : new THREE.BoxGeometry(w, h, d);
    this.add(g, stock, x, y, z - d / 2, angle);
  }

  plate(stock: Stock, x: number, y: number, z: number, w: number, h: number, d: number, clip: number) {
    const a = w / 2, b = h / 2;
    const s = new THREE.Shape();
    s.moveTo(-a + clip, -b);
    s.lineTo(a - clip, -b); s.lineTo(a, -b + clip); s.lineTo(a, b - clip);
    s.lineTo(a - clip, b); s.lineTo(-a + clip, b); s.lineTo(-a, b - clip);
    s.lineTo(-a, -b + clip); s.closePath();
    this.mill(stock, s, x, y, z, d);
  }

  arc(stock: Stock, z: number, inner: number, outer: number, begin: number, end: number, depth: number) {
    const s = new THREE.Shape();
    s.absarc(0, 0, outer, begin, end, false);
    s.absarc(0, 0, inner, end, begin, true);
    s.closePath();
    this.mill(stock, s, 0, gate.y, z, depth);
  }

  private mill(stock: Stock, s: THREE.Shape, x: number, y: number, z: number, depth: number) {
    const bevel = Math.min(0.018, depth * 0.2);
    const g = new THREE.ExtrudeGeometry(s, {
      depth: depth - bevel * 2, bevelSize: bevel, bevelThickness: bevel,
      bevelSegments: 1, curveSegments: depth > 0.2 ? 40 : 8,
    });
    this.add(g, stock, x, y, z - depth + bevel);
  }

  disc(stock: Stock, x: number, y: number, z: number, radius: number, depth: number) {
    const radial = radius > 0.3 ? 64 : radius > 0.08 ? 28 : 12;
    const g = new THREE.CylinderGeometry(radius, radius, depth, radial).rotateX(Math.PI / 2);
    this.add(g, stock, x, y, z - depth / 2);
  }

  pin(x: number, y: number, seat: number, r = 0.041) {
    this.disc(rubber, x, y, seat + 0.006, r * 1.32, 0.006);
    this.disc(alloy, x, y, seat + 0.019, r, 0.013);
    this.box(carbon, x, y, seat + 0.022, r * 1.48, r * 0.39, 0.003, 0, x * 9 + y);
  }

  wire(stock: Stock, radius: number, points: [number, number, number][]) {
    const path = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
    this.add(new THREE.TubeGeometry(path, 28, radius, 8), stock, 0, 0, 0);
  }

  cast(name: string, material: THREE.Material, bright?: THREE.Material) {
    if (bright) this.parts.sort((a, b) => Number(!!a.stock[2]) - Number(!!b.stock[2]));
    const geometry = mergeGeometries(this.parts.map(p => p.shape));
    const colors = new THREE.BufferAttribute(new Float32Array(geometry.attributes.position.count * 3), 3);
    geometry.setAttribute("color", colors);
    const ranges = this.parts.map(({ shape, stock }) => ({ count: shape.attributes.position.count, stock }));
    this.parts.length = 0;
    if (bright) {
      const cut = ranges.reduce((n, part) => n + (part.stock[2] ? 0 : part.count), 0);
      geometry.addGroup(0, cut, 0);
      geometry.addGroup(cut, colors.count - cut, 1);
    }
    const mesh = new THREE.Mesh(geometry, bright ? [material, bright] : material);
    mesh.name = name;
    mesh.receiveShadow = true;
    const paint = (night: boolean) => {
      const c = new THREE.Color();
      let i = 0;
      for (const { count, stock } of ranges) {
        c.setHex(stock[night ? 1 : 0]);
        for (const end = i + count; i < end; i++) colors.setXYZ(i, c.r, c.g, c.b);
      }
      colors.needsUpdate = true;
    };
    return { mesh, paint };
  }
}

function enlarger(j: Jig) {
  const y = gate.y;
  const first = -0.28 * Math.PI, last = Math.PI - first;
  j.plate(carbon, 0, 0.39, -0.12, 4.42, 3.22, 0.91, 0.28);
  j.arc(gunmetal, 0.04, 1.41, 2.19, first, last, 0.83);
  j.arc(rubber, 0.15, 1.47, 2.15, first, last, 0.32);
  j.arc(alloy, 0.22, 1.55, 1.9, first, last, 0.31);
  // Radial expansion joints follow the casting, not the edge of the album.
  const step = (last - first) / 9;
  for (let i = 0; i < 9; i++) {
    const a = first + i * step, b = a + step;
    j.arc(i === 4 ? copper : shell, 0.29, 1.93, 2.13, a + 0.015, b - 0.015, 0.14);
    for (const t of [a + 0.065, b - 0.065]) j.pin(2.04 * Math.cos(t), y + 2.04 * Math.sin(t), 0.29, 0.029);
  }
  j.plate(gunmetal, 0, y, 0.35, 3.53, 3.53, 0.56, 0.17);
  j.plate(rubber, 0, y, 0.41, 3.59, 3.59, 0.06, 0.16);
  j.plate(shell, 0, y, 0.59, 3.62, 3.62, 0.18, 0.15);
  j.plate(alloy, 0, y, 0.63, 3.46, 3.46, 0.04, 0.08);
  j.box(carbon, 0, y, 0.715, 3.39, 3.39, 0.085, 0.035);
  j.box(rubber, 0, y, 0.73, 3.27, 3.27, 0.015);
  j.box(lip, 0, y, gate.z - 0.004, gate.size + 0.042, gate.size + 0.042, 0.011);
  for (const side of sides) {
    for (const top of sides) {
      j.pin(side * 1.69, y + top * 1.69, 0.635, 0.034);
      j.box(gunmetal, side * 1.975, y + top * 0.93, 0.68, 0.31, 0.26, 0.59, 0.034);
    }
    j.box(rubber, side * 1.935, y, 0.56, 0.14, 1.7, 0.23, 0.024);
    j.box(nickel, side * 1.935, y, 0.61, 0.08, 1.7, 0.05, 0.02);
  }
}

function gripper(side: number) {
  const j = new Jig();
  for (const top of sides) {
    const y = gate.y + top * 0.93;
    // Pads bear only on the metal surround. Even fully seated they are
    // outside the paper margin, and rack outwards to release the gate.
    j.box(rubber, side * 1.689, y, 0.755, 0.114, 0.265, 0.04, 0.009);
    j.box(copper, side * 1.85, y, 0.835, 0.445, 0.235, 0.08, 0.033);
    j.box(anodized, side * 1.865, y, 0.838, 0.032, 0.195, 0.003);
    j.disc(carbon, side * 2, y, 0.848, 0.092, 0.168);
    j.pin(side * 2, y, 0.848, 0.058);
  }
  return j;
}

function drive(j: Jig, wheel: Jig, x: number, width: number) {
  const y = 0.79, r = Math.min(width * 0.405, 0.85);
  j.disc(rubber, x, y, 0.085, r * 1.12, 0.18);
  j.disc(sage, x, y, 0.123, r * 1.075, 0.038);
  j.disc(carbon, x, y, 0.174, r * 1.04, 0.051);
  j.disc(rubber, x, y, 0.218, r, 0.044);
  // The rotating face, its recesses and hub are a single balanced assembly.
  wheel.disc(gunmetal, 0, 0, 0.258, r * 0.945, 0.04);
  wheel.disc(alloy, 0, 0, 0.321, r * 0.89, 0.063);
  for (let i = 0; i < 6; i++) {
    const a = tau * i / 6;
    const dx = r * 0.61 * Math.sin(a), dy = r * 0.61 * Math.cos(a);
    wheel.disc(nickel, dx, dy, 0.325, r * 0.211, 0.004);
    wheel.disc(rubber, dx, dy, 0.33, r * 0.185, 0.005);
    wheel.box(i ? carbon : copper, 0.807 * r * Math.sin(a), 0.807 * r * Math.cos(a), 0.34, r * 0.068, r * 0.153, 0.01, 0, -a);
  }
  wheel.disc(anodized, 0, 0, 0.358, r * 0.332, 0.037);
  wheel.disc(carbon, 0, 0, 0.397, r * 0.265, 0.039);
  wheel.pin(0, 0, 0.397, 0.103 * r);
  // Service loop between the capstan and the transport. The cables end in
  // separate sockets, with slack on the operator side of the casting.
  for (const side of sides) {
    const left = x - width * 0.31 + side * 0.083;
    const right = x + width * 0.31 + side * 0.083;
    const z = 0.354 + side * 0.054;
    for (const u of [left, right]) {
      j.disc(gunmetal, u, -0.415, 0.18, 0.079, 0.26);
      j.disc(nickel, u, -0.415, 0.225, 0.061, 0.045);
      j.disc(rubber, u, -0.415, 0.278, 0.047, 0.053);
    }
    j.wire(side === 1 ? copper : rubber, 0.031, [
      [left, -0.415, 0.269], [left, -0.46, z], [left + 0.071, -0.8, z + 0.06],
      [x, -0.966 + 0.065 * side, z + 0.09], [right - 0.07, -0.77, z + 0.075],
      [right, -0.475, z], [right, -0.415, 0.269],
    ]);
  }
}

function sideBays(j: Jig, wheel: Jig, half: number) {
  const width = half - 2.61, x = 2.35 + width / 2;
  for (const side of sides) {
    j.plate(gunmetal, side * x, 0.26, -0.18, width + 0.19, 3.32, 0.85, 0.19);
    j.plate(rubber, side * x, 0.26, -0.133, width + 0.09, 3.23, 0.047, 0.16);
    j.plate(shell, side * x, 0.25, -0.065, width, 3.15, 0.068, 0.14);
    j.box(alloy, side * (x + width / 2 - 0.088), 0.16, -0.029, 0.029, 2.68, 0.036);
    for (const end of sides) j.pin(side * (x + end * (width / 2 - 0.133)), 1.676, -0.065, 0.032);
  }
  drive(j, wheel, x, width);
  const w = width - 0.205, h = Math.min(w * 1.09, 1.58);
  j.plate(gunmetal, -x, 0.717, 0.013, w + 0.03, h + 0.04, 0.078, 0.068);
  j.box(rubber, -x, 0.717, 0.077, w - 0.013, h, 0.064, 0.029);
  j.box(panel, -x, -0.608, 0.008, w, 0.75, 0.073, 0.024);
  const vents = Math.floor((w - 0.2) / 0.115);
  for (let i = 0; i < vents; i++) {
    const u = -x + (i - (vents - 1) / 2) * 0.115;
    j.box(lip, u, -0.602, 0.014, 0.059, 0.44, 0.006);
    j.box(carbon, u, -0.582, 0.019, 0.059, 0.421, 0.005);
  }
  return { x: -x, y: 0.717, z: 0.082, width: w - 0.1, height: h - 0.092 };
}

function transport(j: Jig, band: Jig, half: number, aperture: number, span: Span) {
  const y = feed.y;
  j.plate(carbon, 0, y, 0.42, half * 2, 1.59, 1.45, 0.115);
  j.box(rubber, 0, y, 0.666, aperture * 2 + 0.28, 1.26, 0.246, 0.036);
  for (const side of sides) {
    const x = side * (half + aperture) / 2;
    j.box(gunmetal, side * (half - 0.69), -2.841, 0.34, 0.89, 0.156, 1.01, 0.047);
    j.box(rubber, side * (half - 0.69), -2.924, 0.34, 0.78, 0.052, 0.96, 0.019);
    j.plate(panel, x, y, feed.guardZ, half - aperture - 0.045, 1.491, 0.085, 0.089);
    // Open-backed guards leave a continuous channel at film depth.
    for (const end of sides) j.box(gunmetal, x, y + end * 0.668, 0.709, 0.77, 0.115, 0.289, 0.016);
    j.disc(carbon, x, y, 0.812, 0.347, 0.018);
    j.disc(alloy, x, y, 0.871, 0.289, 0.059);
    j.disc(gunmetal, x, y, 0.898, 0.23, 0.027);
    j.disc(rubber, x, y, 0.917, 0.134, 0.019);
    j.pin(x, y, 0.917, 0.078);
    for (const end of sides) j.pin(x + side * 0.31, y + end * 0.57, feed.guardZ);
    const v = y + side * 0.663;
    j.box(panel, 0, v, 0.605, aperture * 2, 0.181, 0.184, 0.023);
    j.box(gunmetal, 0, v, 0.675, aperture * 2, 0.094, 0.07, 0.014);
    j.box(nickel, 0, v, 0.743, aperture * 2, 0.064, 0.068, 0.032);
    // Two pressure shoes frame the central positive without touching the art.
    j.box(rubber, 0, v, 0.782, 1.128, 0.213, 0.039, 0.018);
    j.box(copper, 0, v, 0.839, 1.057, 0.163, 0.057, 0.016);
    for (const end of sides) j.pin(end * 0.423, v, 0.839, 0.027);
    j.box(lip, 0, v, 0.843, 0.028, 0.151, 0.004);
  }
  // Five perforations per positive, plus one hidden under each end guard.
  for (const side of sides) {
    j.box(carbon, 0, y + 0.497 * side, 0.68, aperture * 2, 0.016, 0.014);
    for (let i = -span * 5 - 3; i <= span * 5 + 3; i++) {
      band.box(panel, pitch * i / 5, y + side * 0.549, 0.674, 0.108, 0.049, 0.008);
    }
  }
}

// A short soft contact footprint below the feet, separate from cast shadows
// between the actual parts. It fades to zero over the host's own clear colour.
function footprint(half: number) {
  const w = 128, h = 48, bytes = new Uint8Array(w * h * 4);
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const x = Math.abs((u / (w - 1) * 2 - 1) * (half + 0.5));
    const z = v / (h - 1) * 2 - 1;
    const body = Math.exp(-4 * Math.max(0, x - half + 0.72) ** 2 - z * z * 6);
    const foot = Math.exp(-((x - half + 0.69) ** 2) * 5 - z * z * 14);
    bytes.set([255, 255, 255, Math.round(98 * body + 81 * foot)], (v * w + u) * 4);
  }
  const map = new THREE.DataTexture(bytes, w, h);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({ map, color: 0x100e0b, transparent: true, depthWrite: false, toneMapped: false });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(half * 2 + 1, 3.37), material);
  floor.name = "Footprint";
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0.088, -2.953, -0.137);
  return floor;
}

export function createVaultModel(span: Span) {
  const aperture = (span + 0.5) * pitch, half = aperture + 1.055;
  const root = new THREE.Group();
  const enamel = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.52, metalness: 0.085, toneMapped: false });
  const steel = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.31, metalness: 0.32, toneMapped: false });
  const housing = new Jig(), belt = new Jig(), rotor = new Jig();
  enlarger(housing);
  transport(housing, belt, half, aperture, span);
  const label = span > 1 ? sideBays(housing, rotor, half) : null;
  const fixed = housing.cast("Vault casting", enamel, steel);
  fixed.mesh.castShadow = true;
  const film = belt.cast("Film transport", enamel);
  const jaws = sides.map(side => gripper(side).cast("Gate shoe", enamel));
  const parts = [fixed, film, ...jaws];
  const wheel = label ? rotor.cast("Capstan", steel) : null;
  if (wheel && label) {
    wheel.mesh.position.set(-label.x, 0.79, 0);
    parts.push(wheel);
  }
  const floor = footprint(half);
  const key = new THREE.DirectionalLight(0xfff4e4, 3.03);
  key.position.set(-6, 8, 10);
  key.castShadow = true;
  // The embossed housing is the only caster. The small moving assemblies
  // receive its shadows, and never leave a baked silhouette behind.
  Object.assign(key.shadow.camera, { left: -6, right: 6, top: 4.8, bottom: -4.8, near: 5, far: 24 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow, { autoUpdate: false, needsUpdate: true, bias: -0.00018, normalBias: 0.009, radius: 1.8 });
  const edge = new THREE.DirectionalLight(0xd7edff, 2.23);
  edge.position.set(7, 3, -4);
  const sky = new THREE.HemisphereLight(0xfffcf2, 0xaba6a1, 1.74);
  root.add(floor, key, edge, sky, ...parts.map(p => p.mesh));
  let dark: boolean | undefined;
  return {
    root, span, aperture, pitch, half, label, floor,
    setNight(night: boolean) {
      if (dark === night) return;
      dark = night;
      for (const p of parts) p.paint(night);
      sky.intensity = night ? 1.43 : 1.74;
      edge.intensity = night ? 3.1 : 2.23;
    },
    pose(travel: number, turn: number, release: number) {
      film.mesh.position.x = (travel * 5 - Math.round(travel * 5)) * pitch / 5;
      if (wheel) wheel.mesh.rotation.z = turn * (tau / 8);
      jaws[0].mesh.position.x = -0.091 * release;
      jaws[1].mesh.position.x = 0.091 * release;
    },
    dispose() {
      for (const p of parts) p.mesh.geometry.dispose();
      enamel.dispose(); steel.dispose();
      key.shadow.dispose();
      floor.geometry.dispose(); floor.material.map?.dispose(); floor.material.dispose();
      root.clear();
    },
  };
}
