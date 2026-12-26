import * as THREE from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

// The upper gate is an optical enlargement of the positive in the lower feed.
// All coordinates are in the machine's frame; +Z faces the operator.
export const gate = { y: 0.66, z: 0.82, size: 3.36 };
export const feed = { y: -2.085, z: 1.01, size: 1.135, guardZ: 1.115 };
export type Span = 1 | 2 | 3;

const pitch = 1.34;
const sides = [-1, 1] as const;
const tau = Math.PI * 2;
type Point = [number, number, number];
type Stock = readonly [day: number, night: number, polished?: boolean];
const shell: Stock = [0xf1e9d6, 0xbdb6a6];
const panel: Stock = [0x9d998c, 0x484d51];
const lip: Stock = [0xfff8e6, 0xeee7d5];
const alloy: Stock = [0xb8b9b4, 0x9fa3a5, true];
const nickel: Stock = [0xefeee9, 0xe9e4d8, true];
const gunmetal: Stock = [0x515453, 0x555a5d, true];
const carbon: Stock = [0x2b2a29, 0x2a2d32];
const rubber: Stock = [0x171516, 0x141315];
const copper: Stock = [0xca531b, 0xf98739];
const anodized: Stock = [0x9a4526, 0xe29749, true];
const brass: Stock = [0xd6a560, 0xf6bf6f, true];

function polar(radius: number, angle: number, z: number): Point {
  return [radius * Math.cos(angle), gate.y + radius * Math.sin(angle), z];
}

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

  arc(stock: Stock, z: number, inner: number, outer: number, begin: number, end: number, depth: number, y = gate.y) {
    const s = new THREE.Shape();
    s.absarc(0, 0, outer, begin, end, false);
    s.absarc(0, 0, inner, end, begin, true);
    s.closePath();
    this.mill(stock, s, 0, y, z, depth);
  }

  // [radius, axial station] pairs describe the machined cross-section of a
  // race, rather than a stack of opaque discs filling the optical tunnel.
  race(stock: Stock, profile: [number, number][], y = gate.y) {
    const g = new THREE.LatheGeometry(profile.map(p => new THREE.Vector2(...p)), 112);
    this.add(g.rotateX(Math.PI / 2), stock, 0, y, 0);
  }

  rod(stock: Stock, radius: number, start: Point, end: Point, segments = 12) {
    const a = new THREE.Vector3(...start), b = new THREE.Vector3(...end);
    const direction = b.clone().sub(a);
    const g = new THREE.CylinderGeometry(radius, radius, direction.length(), segments);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize()));
    a.lerp(b, 0.5);
    this.add(g, stock, a.x, a.y, a.z);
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

  wire(stock: Stock, radius: number, points: Point[]) {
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
        for (const end = i + count; i < end; i++) {
          // Baked falloff down the bore also survives the no-shadow preset.
          const light = 0.44 + 0.56 * THREE.MathUtils.smoothstep(geometry.attributes.position.getZ(i), -1.92, 0.36);
          colors.setXYZ(i, c.r * light, c.g * light, c.b * light);
        }
      }
      colors.needsUpdate = true;
    };
    return { mesh, paint };
  }
}

/** A long open optical tube, with triangular webs between the two unequal
 * flanges. The ribs have actual gaps: the print behind is visible through it. */
function chamber(j: Jig, wheel: Jig) {
  j.race(alloy, [[2.83, -1.98], [2.9, -1.95], [2.91, -1.89], [2.91, -1.79],
    [2.87, -1.76], [2.64, -1.76], [2.6, -1.8], [2.6, -1.95], [2.83, -1.98]]);
  j.race(carbon, [[2.47, -1.93], [2.53, -1.85], [2.53, -0.64], [2.24, -0.64],
    [2.18, -0.68], [2.16, -1.92], [2.47, -1.93]]);
  j.race(brass, [[2.55, -1.24], [2.57, -1.23], [2.57, -1.16], [2.5, -1.15]]);
  for (let i = 0; i < 24; i++) {
    const a = tau * i / 24;
    const low = polar(2.8, a, -1.76), high = polar(2.69, a + tau / 48, -0.59);
    j.rod(i % 3 ? alloy : nickel, i % 3 ? 0.034 : 0.055, low, high, 8);
    j.rod(gunmetal, 0.031, high, polar(2.8, a + tau / 24, -1.76), 8);
    j.rod(carbon, 0.083, low, polar(2.8, a, -1.66), 8);
  }
  // Turned outer barrel, gasket and lip. The open sectors of the tiled
  // collar expose the dark running rail and its closer-set registration marks.
  j.race(gunmetal, [[2.64, -0.69], [2.76, -0.64], [2.78, -0.58], [2.78, -0.43],
    [2.72, -0.38], [2.72, -0.07], [2.68, -0.01], [2.36, -0.01], [2.25, -0.62], [2.64, -0.69]]);
  j.race(nickel, [[2.715, -0.32], [2.745, -0.3], [2.745, -0.245], [2.72, -0.22]]);
  j.race(rubber, [[2.69, -0.07], [2.69, 0.048], [2.385, 0.048], [2.385, -0.12]]);
  j.race(alloy, [[2.405, -0.21], [2.405, 0.109], [2.393, 0.135], [2.365, 0.135],
    [2.35, 0.11], [2.35, 0.022], [2.08, 0.022], [2.015, -0.16], [1.89, -1.7], [1.98, -1.78]]);
  for (let i = 0; i < 12; i++) {
    const a = (i - 0.5) * tau / 12;
    if (i === 0 || i === 4 || i === 7) {
      for (let k = 0; k < 8; k++) {
        const t = a + (k + 0.5) * tau / 96;
        j.box(k % 4 === 0 ? brass : alloy, ...polar(2.553, t, 0.089), 0.168, 0.031, 0.041, 0, t);
      }
      continue;
    }
    const b = a + tau / 12;
    j.arc(i === 1 ? copper : i === 6 ? panel : shell, 0.215, 2.434, 2.684, a + 0.014, b - 0.014, 0.167);
    for (const t of [a + 0.061, b - 0.061]) j.pin(...polar(2.56, t, 0.215), 0.032);
  }
  // The capstan is the entire moving calibrated annulus inside the barrel,
  // not an unrelated reel. Its angular travel comes directly from film pitch.
  wheel.race(carbon, [[2.335, 0.028], [2.335, 0.131], [2.305, 0.162], [2.13, 0.162],
    [2.084, 0.119], [2.084, 0.028], [2.335, 0.028]], 0);
  wheel.race(nickel, [[2.137, 0.146], [2.137, 0.166], [2.11, 0.175], [2.09, 0.166], [2.09, 0.12]], 0);
  for (let i = 0; i < 96; i++) {
    const a = i * tau / 96;
    wheel.box(i % 8 ? alloy : lip, 2.221 * Math.cos(a), 2.221 * Math.sin(a), 0.167,
      i % 8 ? 0.055 : 0.133, i % 8 ? 0.013 : 0.035, 0.005, 0, a);
  }
  for (let i = 0; i < 3; i++) {
    const a = i * tau / 3 + 0.19;
    wheel.arc(copper, 0.198, 2.16, 2.29, a, a + 0.26, 0.03, 0);
  }
}

function enlarger(j: Jig) {
  const y = gate.y;
  // The central print is suspended across the bore, rather than being a
  // door on a solid cabinet. Its neutral matte also holds non-square artwork.
  j.plate(gunmetal, 0, y, 0.686, 3.57, 3.57, 0.245, 0.119);
  j.plate(alloy, 0, y, 0.744, 3.538, 3.538, 0.058, 0.081);
  j.box(carbon, 0, y, 0.803, 3.477, 3.477, 0.059, 0.02);
  j.box(rubber, 0, y, gate.z - 0.003, 3.412, 3.412, 0.014);
  for (const side of sides) {
    const x = 1.92 * side;
    for (const top of sides) {
      const v = y + top * 1.038;
      const t = Math.atan2(top * 1.31, side * 2.21);
      j.rod(gunmetal, 0.095, polar(2.56, t, 0.21), [x, v, 0.611]);
      j.rod(nickel, 0.052, [x, v, 0.612], [side * 1.724, v, 0.612]);
      j.box(carbon, x, v, 0.773, 0.337, 0.216, 0.258, 0.027);
      j.pin(side * 1.71, y + top * 1.71, 0.803, 0.022);
      // Registration brackets sit outboard of the emulsion on both axes.
      j.box(lip, side * 1.538, y + top * 1.712, 0.806, 0.279, 0.018, 0.003);
      j.box(lip, side * 1.712, y + top * 1.538, 0.806, 0.018, 0.279, 0.003);
    }
    j.rod(nickel, 0.043, [x, y - 1.28, 0.635], [x, y + 1.28, 0.635]);
    j.rod(brass, 0.021, [x + side * 0.084, y - 1.14, 0.64], [x + side * 0.084, y + 1.14, 0.64]);
  }
}

function gripper(side: number) {
  const j = new Jig();
  for (const top of sides) {
    const y = gate.y + top * 1.038;
    // Pads bear only on the metal surround. Even fully seated they are
    // outside the paper margin, and rack outwards to release the gate.
    j.box(rubber, side * 1.755, y, 0.835, 0.081, 0.198, 0.032, 0.009);
    j.plate(shell, side * 1.901, y, 0.903, 0.34, 0.179, 0.068, 0.036);
    j.box(copper, side * 1.802, y, 0.908, 0.061, 0.163, 0.005);
    j.disc(gunmetal, side * 1.999, y, 0.925, 0.081, 0.152);
    j.pin(side * 1.999, y, 0.925, 0.046);
  }
  return j;
}

function outriggers(j: Jig, half: number, span: Span) {
  // Both long spars carry the weight into the two end blocks of the bridge.
  for (const side of sides) {
    const a = Math.atan2(-0.75, side * 2.53);
    const lug: Point = [side * (half - 0.44), -1.29, 0.43];
    j.rod(gunmetal, 0.118, polar(2.68, a, -0.39), lug);
    j.rod(alloy, 0.056, polar(2.8, a, -1.785), lug);
    j.rod(nickel, 0.039, polar(2.65, a, -0.27), [lug[0], lug[1] + 0.11, lug[2]]);
  }
  if (span === 1) return null;
  // A single cantilevered, screen-printed identity plate, not a second door.
  const large = span === 3, x = large ? -3.93 : -3.36, y = large ? 0.17 : -0.026;
  const width = large ? 1.86 : 1.256, height = width * 0.746;
  for (const side of sides) {
    const from: Point = [x + 0.23 * side, y + height / 2 - 0.073, 0.415];
    const angle = Math.PI - 0.57 + 0.096 * side;
    j.rod(side < 0 ? alloy : gunmetal, side < 0 ? 0.052 : 0.095, from, polar(2.567, angle, 0.215));
    j.rod(alloy, 0.058, [x + width * 0.31 * side, y - height / 2, 0.47],
      [x + width * 0.43 * side, -1.33, 0.5]);
  }
  j.plate(carbon, x, y, 0.589, width + 0.21, height + 0.195, 0.281, 0.112);
  j.plate(alloy, x, y, 0.649, width + 0.152, height + 0.135, 0.06, 0.081);
  j.box(rubber, x, y, 0.724, width + 0.064, height + 0.059, 0.075, 0.022);
  j.box(anodized, x - width / 2 - 0.093, y, 0.668, 0.029, height * 0.68, 0.08);

  // Only one sector is serviced. Three hoses with distinct ferrules follow
  // the same curve, with a little extra length to accommodate the carriage.
  const terminal = half - 0.732;
  j.plate(gunmetal, 2.665, 0.74, 0.278, 0.37, 0.79, 0.35, 0.08);
  j.plate(panel, terminal, -1.174, 0.799, 0.875, 0.308, 0.521, 0.075);
  j.box(carbon, terminal, -1.125, 0.819, 0.662, 0.155, 0.02);
  for (let i = -1; i <= 1; i++) {
    const v = 0.74 + i * 0.218, u = terminal + i * 0.219;
    const finish = i === 1 ? brass : nickel;
    j.disc(rubber, 2.673, v, 0.337, 0.097, 0.059);
    j.disc(finish, 2.673, v, 0.422, 0.073, 0.085);
    j.disc(carbon, 2.673, v, 0.472, 0.061, 0.05);
    j.rod(finish, 0.091, [u, -1.02, 0.524], [u, -0.935, 0.524]);
    j.rod(rubber, 0.064, [u, -0.935, 0.524], [u, -0.846, 0.524]);
    j.wire(i === 0 ? copper : rubber, i === 0 ? 0.041 : 0.047, [
      [2.673, v, 0.46], [2.712, v, 0.58], [2.943, v - 0.068, 0.734],
      [2.82 + (u - 2.82) * 0.55, v - 0.26, 0.784], [u - 0.097, -0.114 + i * 0.146, 0.711],
      [u, -0.665, 0.562], [u, -0.863, 0.524],
    ]);
  }
  return { x, y, z: 0.728, width, height };
}

function transport(j: Jig, band: Jig, half: number, aperture: number, span: Span) {
  const y = feed.y;
  j.box(rubber, 0, y, 0.989, aperture * 2 + 0.26, 1.442, 0.45, 0.028);
  for (const side of sides) {
    const x = side * (half + aperture) / 2;
    // Twin machined runners take the film in front of the chamber. The
    // pressure jaws land above/below it; neither touches a moving image.
    const v = y + side * 0.78;
    j.box(carbon, 0, v, 0.923, 2 * half, 0.158, 0.628, 0.027);
    j.rod(nickel, 0.055, [-half, v, 1.022], [half, v, 1.022], 20);
    j.rod(alloy, 0.032, [-half, v + side * 0.136, 0.56], [half, v + side * 0.136, 0.56]);
    j.plate(gunmetal, 0, v, 1.142, 1.284, 0.216, 0.067, 0.047);
    j.box(copper, 0, v, 1.189, 0.822, 0.182, 0.047, 0.012);
    j.box(rubber, 0, v, 1.195, 0.073, 0.182, 0.006);
    j.box(lip, 0, v, 1.199, 0.024, 0.182, 0.004);
    for (const end of sides) {
      j.pin(end * 0.521, v, 1.142, 0.037);
      j.box(gunmetal, x, y + end * 0.759, 1.029, 0.91, 0.108, 0.11, 0.016);
      j.rod(brass, 0.076, [x - 0.47, y + end * 0.78, 1.022], [x + 0.47, y + end * 0.78, 1.022]);
    }
    j.plate(carbon, x, y, 0.927, half - aperture - 0.025, 1.825, 0.69, 0.144);
    // The feed end has a sprung brake; the other end is a keyed drive.
    const z = feed.guardZ;
    j.plate(side < 0 ? shell : alloy, x, y, z, half - aperture - 0.045, 1.667, 0.085, 0.119);
    if (side < 0) {
      j.box(carbon, x, y + 0.198, z + 0.02, 0.879, 0.811, 0.02, 0.009);
      for (let i = 0; i < 9; i++) {
        j.box(i === 8 ? copper : alloy, x, y - 0.125 + i * 0.08, z + 0.062, 0.823, 0.041, 0.042);
      }
      j.rod(gunmetal, 0.107, [x - 0.392, y - 0.471, z + 0.05], [x + 0.392, y - 0.471, z + 0.05]);
      for (const end of sides) j.pin(x + end * 0.302, y - 0.471, z + 0.15, 0.046);
    } else {
      j.disc(gunmetal, x, y, z + 0.059, 0.485, 0.059);
      j.disc(nickel, x, y, z + 0.11, 0.44, 0.051);
      j.disc(rubber, x, y, z + 0.127, 0.382, 0.017);
      j.disc(anodized, x, y, z + 0.174, 0.241, 0.047);
      j.disc(carbon, x, y, z + 0.207, 0.193, 0.033);
      j.pin(x, y, z + 0.207, 0.095);
      for (let i = 0; i < 8; i++) {
        j.disc(i === 3 ? copper : nickel, x + Math.cos(i * tau / 8) * 0.31,
          y + Math.sin(i * tau / 8) * 0.31, z + 0.133, 0.034, 0.006);
      }
      for (const end of sides) j.box(carbon, x, y + end * 0.647, z + 0.003, 0.764, 0.027, 0.003);
    }
  }
  // Five perforations per positive, plus one hidden under each end guard.
  for (const side of sides) {
    j.box(gunmetal, 0, y + 0.591 * side, 0.998, aperture * 2, 0.012, 0.009);
    for (let i = -span * 5 - 3; i <= span * 5 + 3; i++) {
      band.box(panel, pitch * i / 5, y + side * 0.659, 1.002, 0.122, 0.061, 0.013);
    }
  }
}

// Contact matte on the print behind the instrument. This separate, unlit
// receiver preserves the silhouette even if cast shadows are switched off.
function footprint(half: number, label: ReturnType<typeof outriggers>) {
  const w = 256, h = 144, bytes = new Uint8Array(w * h * 4);
  const width = 2 * half + 1.28, height = 8;
  for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
    const x = (u / (w - 1) - 0.5) * width, y = (v / (h - 1) - 0.5) * height;
    const drum = Math.hypot(x - 0.235, y - gate.y - 0.124) - 2.655;
    const rail = Math.max(Math.abs(x) - half, Math.abs(y - feed.y) - 0.85);
    const dial = label ? Math.max(Math.abs(x - label.x) - label.width / 2, Math.abs(y - label.y) - label.height / 2) : Infinity;
    const d = Math.min(drum, rail, dial);
    const alpha = 122 - 82 * THREE.MathUtils.smoothstep(d, -0.08, 0.1) - 40 * THREE.MathUtils.smoothstep(d, -0.13, 0.34);
    bytes.set([255, 255, 255, Math.round(alpha)], (v * w + u) * 4);
  }
  const map = new THREE.DataTexture(bytes, w, h);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const material = new THREE.MeshBasicMaterial({ map, color: 0x0b0b0c, transparent: true, depthWrite: false, toneMapped: false });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  floor.name = "Footprint";
  return floor;
}

function machinedAlloy() {
  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.29, metalness: 0.47, toneMapped: false });
  // Long overhead reflectors only in the metal pass. Their highlights follow
  // the bevel normals, without a PMREM capture or touching the album shaders.
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <opaque_fragment>", `
      vec3 eye = normalize(vViewPosition);
      vec3 beam = reflect(-eye, normal);
      float strip = 1.0 - smoothstep(.026, .145, abs(beam.y - .57 + .15 * beam.x));
      float edge = 1.0 - smoothstep(.018, .081, abs(beam.x - .76));
      float rim = pow(1.0 - clamp(dot(normal, eye), 0.0, 1.0), 3.0);
      vec3 lamps = vec3(1.0, .93, .77) * strip + vec3(.71, .84, 1.0) * (.74 * edge + rim);
      outgoingLight += lamps * (.07 + diffuseColor.rgb * .62);
      #include <opaque_fragment>
    `);
  };
  material.customProgramCacheKey = () => "trail-turned-metal-v1";
  return material;
}

export function createVaultModel(span: Span) {
  const aperture = (span + 0.5) * pitch, half = aperture + 1.22;
  const root = new THREE.Group();
  const enamel = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.43, metalness: 0.085, toneMapped: false });
  const steel = machinedAlloy();
  const housing = new Jig(), belt = new Jig(), rotor = new Jig();
  chamber(housing, rotor);
  enlarger(housing);
  transport(housing, belt, half, aperture, span);
  const label = outriggers(housing, half, span);
  const fixed = housing.cast("Vault casting", enamel, steel);
  fixed.mesh.castShadow = true;
  const film = belt.cast("Film transport", enamel);
  const jaws = sides.map(side => gripper(side).cast("Gate shoe", enamel));
  const wheel = rotor.cast("Capstan", steel);
  wheel.mesh.position.y = gate.y;
  const parts = [fixed, film, ...jaws, wheel];
  const floor = footprint(half, label);
  const key = new THREE.DirectionalLight(0xfff4e4, 4.53);
  key.position.set(-4.8, 7, 5.95);
  key.castShadow = true;
  // The embossed housing is the only caster. The small moving assemblies
  // receive its shadows, and never leave a baked silhouette behind.
  Object.assign(key.shadow.camera, { left: -6.4, right: 6.4, top: 5.9, bottom: -5.9, near: 2, far: 20 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow, { autoUpdate: false, needsUpdate: true, bias: -0.00018, normalBias: 0.009, radius: 1.32 });
  const edge = new THREE.DirectionalLight(0xd7edff, 2.3);
  edge.position.set(6.4, 7.5, -5);
  const sky = new THREE.HemisphereLight(0xfffcf2, 0x8b8480, 1.05);
  root.add(floor, key, edge, sky, ...parts.map(p => p.mesh));
  let dark: boolean | undefined;
  return {
    root, span, aperture, pitch, label, floor, casting: fixed.mesh,
    setNight(night: boolean) {
      if (dark === night) return;
      dark = night;
      for (const p of parts) p.paint(night);
      key.intensity = night ? 4.06 : 4.53;
      sky.intensity = night ? 0.79 : 1.05;
      edge.intensity = night ? 3.95 : 2.3;
    },
    pose(travel: number, turn: number, release: number) {
      film.mesh.position.x = (travel * 5 - Math.round(travel * 5)) * pitch / 5;
      wheel.mesh.rotation.z = turn * (tau / 32);
      jaws[0].mesh.position.x = -0.126 * release;
      jaws[1].mesh.position.x = 0.126 * release;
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
