import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { caseGeometry, flightFixture } from './music-layout-fixture.mjs';
import { MusicSSAOPass } from '../src/music-ssao-pass.ts';
import { MusicInstanceDrawList } from '../src/music-instance-draw-list.ts';
import { arrayLaneAppearance } from '../src/music-array-motion.ts';
const { applyCaseMaterials } = await import('../src/case-materials.ts');
const { defaultCaseSettings } = await import('../src/case-settings.ts');

// The actual ARRAY camera, shell and poses, midway between two 20-slot shelves.
// Exercise the production override and real packing without a GL context.
async function fixture(t) {
  const g = await caseGeometry('rhine');
  applyCaseMaterials(g.model, defaultCaseSettings().appearances.rhine);
  const flight = flightFixture(g, { sizes: Array(12).fill(20), index: 100, width: 3840, height: 2160 });
  const { array } = flight, { selected, camera } = array;
  camera.near = 5; camera.far = 300; camera.updateProjectionMatrix();
  const scene = new T.Scene(), list = new MusicInstanceDrawList();
  const slots = array.cells.filter(cell => cell.foobarEntryKey &&
    (cell.lane !== selected.lane || cell.row !== selected.row) && arrayLaneAppearance(cell.lane, selected.lane + .5).alpha > 0);
  assert.equal(slots.length, 99);
  const indices = slots.map((_, i) => i + 1);
  const shells = g.model.children.map(source => {
    const mesh = new T.InstancedMesh(source.geometry, source.material, slots.length + 1);
    mesh.frustumCulled = false;
    mesh.castShadow = ['frame', 'back'].includes(source.userData.casePart);
    mesh.userData = { ...source.userData, musicShell: true };
    slots.forEach((cell, i) => {
      const m = array.pose(cell), { alpha, tint } = arrayLaneAppearance(cell.lane, selected.lane + .5);
      m.elements[12] -= array.spacing.column * .5;
      mesh.setMatrixAt(i + 1, m);
      mesh.setColorAt(i + 1, new T.Color(1 + alpha, 1 + tint, 1));
    });
    scene.add(mesh);
    return mesh;
  });
  scene.updateMatrixWorld(true);
  const part = name => shells.find(m => m.userData.casePart === name);
  const pane = part('cover'), back = part('back'), frame = part('frame');
  const pass = new MusicSSAOPass(scene, camera, 3840, 2160, 32);
  pass.kernelRadius = .18; pass.minDistance = .001; pass.maxDistance = .035;
  pass.adaptiveSampling = true; pass.auxiliaryShells = () => shells;
  const read = new T.WebGLRenderTarget(3840, 2160, { type: T.HalfFloatType, depthBuffer: false });
  const write = read.clone();
  const renderer = {
    extensions: { has: () => true }, capabilities: { precision: 'highp' },
    shadowMap: { enabled: true, autoUpdate: false, needsUpdate: false, type: T.PCFShadowMap },
    getClearColor: c => c, getClearAlpha: () => 1, autoClear: true,
    setRenderTarget() {}, clear() {}, setClearAlpha() {}, setClearColor() {},
    render(obj) { if (obj === scene && scene.overrideMaterial === pass.normalMaterial) this.capture(); },
  };
  function draw(check = () => {}) {
    const src = shells.map(o => o.geometry);
    let captured = false;
    renderer.capture = () => { captured = true; check(); };
    try { pass.render(renderer, write, read, 0, false); }
    finally {
      assert.equal(captured, true);
      for (const [i, mesh] of shells.entries()) {
        assert.equal(mesh.geometry, src[i]); assert.equal(mesh.visible, true);
      }
    }
  }
  t.after(() => {
    pass.dispose(); list.dispose(); read.dispose(); write.dispose(); shells.forEach(m => m.dispose());
    flight.dispose(); g.dispose();
  });
  return { camera, shells, pane, back, frame, pass, renderer, draw, packed: run => list.render(shells, indices, run) };
}

function vertex(buffer, i) { return new T.Vector3().fromBufferAttribute(buffer, i); }
function face(g, i, name = 'position') {
  return [0, 1, 2].map(k => vertex(g.attributes[name], g.index.getX(i + k)));
}

// Independent witnesses: intersect each removed point's ray with the original
// pane triangles, rather than consulting any precomputed occlusion rectangles.
function witnesses(pane, camera) {
  const g = pane.geometry, z = g.boundingBox.max.z, triangles = [];
  for (let i = 0; i < g.index.count; i += 3) {
    const pts = face(g, i);
    if (pts.every(p => p.z === z)) triangles.push(new T.Triangle(...pts));
  }
  triangles.sort((a, b) => b.getArea() - a.getArea());
  const m = new T.Matrix4(), ray = new T.Ray(), hit = new T.Vector3();
  const eyes = Array.from({ length: pane.count }, (_, i) => {
    pane.getMatrixAt(i, m);
    return camera.position.clone().applyMatrix4(m.invert());
  });
  return p => {
    assert.ok(z > p.z + .005);
    for (const eye of eyes) {
      ray.origin.copy(eye); ray.direction.subVectors(p, eye).normalize();
      assert.ok(triangles.some(f => ray.intersectTriangle(f.a, f.b, f.c, true, hit) &&
        hit.distanceToSquared(eye) < p.distanceToSquared(eye)));
    }
  };
}

function verifyPlate(g, opened, witness) {
  const n = g.attributes.position.count;
  assert.equal(opened.attributes.position.count, n + 4);
  assert.equal(opened.index.count, g.index.count + 18);
  for (const name of ['position', 'normal']) assert.deepEqual(
    opened.attributes[name].array.subarray(0, n * 3), g.attributes[name].array);
  const inner = [0, 1, 2, 3].map(i => vertex(opened.attributes.position, n + i));
  inner.forEach(witness);
  witness(new T.Box3().setFromPoints(inner).getCenter(new T.Vector3()));
  const start = opened.index.array.findIndex(i => i >= n) - 2;
  assert.deepEqual([...opened.index.array.slice(0, start)], [...g.index.array.slice(0, start)]);
  assert.deepEqual([...opened.index.array.slice(start + 24)], [...g.index.array.slice(start + 6)]);
  const original = [start, start + 3].map(i => new T.Triangle(...face(g, i)));
  let area = 0, maxNormalError = 0;
  const boundary = new Set();
  for (let i = start; i < start + 24; i += 3) {
    const vertices = face(opened, i), ring = new T.Triangle(...vertices);
    assert.ok(ring.getNormal(new T.Vector3()).z > .9999999);
    assert.ok(vertices.every(v => v.z === original[0].a.z));
    area += ring.getArea();
    for (let k = 0; k < 3; k++) {
      const a = opened.index.getX(i + k), b = opened.index.getX(i + (k + 1) % 3);
      if (a < n && b < n) boundary.add(`${a}/${b}`);
    }
    // Perspective-correct interpolation at an interior point is affine in
    // this local plane. Reproduce the vertex and fragment normalization.
    const point = ring.getMidpoint(new T.Vector3());
    const side = original.findIndex(t => t.containsPoint(point));
    assert.notEqual(side, -1);
    const bary = original[side].getBarycoord(point, new T.Vector3()).toArray();
    const mix = (g, i, weights) => face(g, i, 'normal').reduce((sum, normal, k) =>
      sum.addScaledVector(normal.normalize(), weights[k]), new T.Vector3()).normalize();
    const old = mix(g, start + side * 3, bary), next = mix(opened, i, [1/3, 1/3, 1/3]);
    maxNormalError = Math.max(maxNormalError, old.distanceTo(next));
  }
  const [a,b,c,,,d] = g.index.array.subarray(start, start + 6);
  assert.deepEqual(boundary, new Set([`${a}/${b}`, `${b}/${c}`, `${c}/${d}`, `${d}/${a}`]));
  const hole = new T.Triangle(inner[0], inner[1], inner[2]).getArea() * 2;
  const source = original[0].getArea() + original[1].getArea();
  assert.ok(Math.abs(source - area - hole) < 1e-10);
  assert.ok(hole > .74 * source && maxNormalError < 1e-9);
  return { hole, source, maxNormalError };
}

test('99-slot mixed ARRAY: prove the retained plate rings, glass witnesses, savings and isolated toggles', async t => {
  const { pane, frame, back, pass, camera, shells, packed, draw } = await fixture(t);
  packed(() => {
    const witness = witnesses(pane, camera);
    const plates = [frame, back], originals = plates.map(m => m.geometry);
    const rims = shells.filter(m => ['trim', 'trimHighlight'].includes(m.userData.casePart));
    const indices = m => {
      const g = m.geometry, { start, count } = g.drawRange;
      return g.index.array.slice(start, start + count);
    };
    let before;
    pass.arrayFaceClipping = pass.arrayRimCulling = false;
    draw(() => { before = rims.map(indices); });
    const base = pass.auxiliaryTrianglesSaved;
    assert.equal(pass.arrayFaceAreaSaved, 0);
    pass.arrayRimCulling = true;
    let removed = 0;
    draw(() => {
      plates.forEach((m, i) => assert.equal(m.geometry, originals[i]));
      rims.forEach((m, k) => {
        const a = before[k], b = indices(m), omitted = new Set();
        let cursor = 0;
        for (let i = 0; i < a.length; i += 3) {
          if (b[cursor] === a[i] && b[cursor + 1] === a[i+1] && b[cursor + 2] === a[i+2]) cursor += 3;
          else { removed++; omitted.add(a[i]).add(a[i+1]).add(a[i+2]); }
        }
        assert.equal(cursor, b.length);
        for (const id of omitted) witness(vertex(m.geometry.attributes.position, id));
      });
    });
    assert.equal(removed, 2467);
    assert.equal(pass.arrayRimTrianglesSaved, removed * 99);
    assert.equal(pass.auxiliaryTrianglesSaved, base + removed * 99);
    pass.arrayRimCulling = false; pass.arrayFaceClipping = true;
    let opened, released = 0;
    draw(() => {
      opened = plates.map(m => m.geometry);
      opened.forEach((g, i) => {
        const check = verifyPlate(originals[i], g, witness);
        t.diagnostic(`${plates[i].userData.surface}: ${JSON.stringify(check)}`);
        g.addEventListener('dispose', () => ++released);
      });
    });
    assert.equal(pass.arrayRimTrianglesSaved, 0);
    assert.equal(pass.auxiliaryTrianglesSaved, base - 12 * 99);
    assert.ok(pass.arrayFaceAreaSaved > 22 * 99);
    pass.arrayRimCulling = true;
    draw(() => plates.forEach((m, i) => assert.equal(m.geometry, opened[i])));
    assert.equal(pass.auxiliaryTrianglesSaved, base + (removed - 12) * 99);
    assert.equal(pass.ssaoMaterial.defines.KERNEL_SIZE, 32);
    assert.equal(pass.ssaoMaterial.defines.MUSIC_AO_PHASES, 4);
    assert.throws(() => draw(() => { throw Error('normal draw failed'); }), /normal draw failed/);
    originals.forEach(g => g.dispose());
    assert.equal(released, 2);
  });
});

test('pending light passes, Bayer ties, transforms and partial ranges never borrow incompatible plates', async t => {
  const { pane, frame, back, pass, renderer, packed, draw } = await fixture(t);
  packed(() => {
    const f = frame.geometry, b = back.geometry;
    const full = () => draw(() => { assert.equal(frame.geometry, f); assert.equal(back.geometry, b); });
    const originalAlpha = pane.instanceColor.getX(0);
    renderer.shadowMap.needsUpdate = true; full(); renderer.shadowMap.needsUpdate = false;
    renderer.shadowMap.autoUpdate = true; full(); renderer.shadowMap.autoUpdate = false;
    pane.instanceColor.setX(0, 1 + .5 / 16); full(); pane.instanceColor.setX(0, originalAlpha);
    renderer.capabilities.precision = 'mediump'; full(); renderer.capabilities.precision = 'highp';
    pane.geometry.setDrawRange(0, 6); full(); pane.geometry.setDrawRange(0, Infinity);
    pass.normalMaterial.flatShading = true; full(); pass.normalMaterial.flatShading = false;
    draw(); assert.ok(pass.arrayFaceAreaSaved > 0);
    f.setDrawRange(3, 12); b.setDrawRange(0, 15); full();
    assert.deepEqual(f.drawRange, { start: 3, count: 12 });
    f.setDrawRange(0, Infinity); b.setDrawRange(0, Infinity);
    const attr = f.attributes.normal;
    for (let i = 0; i < attr.count; ++i) attr.setX(i, .25);
    attr.needsUpdate = true;
    b.attributes.position.setZ(0, 1); b.attributes.position.needsUpdate = true;
    full();
    assert.equal(pass.arrayFaceAreaSaved, 0);
  });
});
