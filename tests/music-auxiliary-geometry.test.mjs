import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { caseGeometry } from './music-layout-fixture.mjs';
import { auxiliaryDepthGap, AuxiliaryTriangleSets, renderAuxiliaryGeometry } from '../src/music-auxiliary-geometry.ts';
import { MusicInstanceDrawList } from '../src/music-instance-draw-list.ts';
import { MusicSSAOPass } from '../src/music-ssao-pass.ts';
const { applyCaseMaterials } = await import('../src/case-materials.ts');
const { defaultCaseSettings } = await import('../src/case-settings.ts');

async function fixture(t, structure) {
  const { model, dispose } = await caseGeometry(structure);
  const appearance = defaultCaseSettings().appearances[structure];
  applyCaseMaterials(model, appearance);
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(3, 16 / 9, 5, 300);
  const view = (yaw, pitch) => {
    camera.position.setFromSphericalCoords(140, T.MathUtils.degToRad(90 - pitch), T.MathUtils.degToRad(yaw));
    camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
  };
  view(-59, 25);
  scene.add(model);
  const shells = model.children.map(part => {
    const mesh = new T.InstancedMesh(part.geometry, part.material, 4);
    mesh.userData = { ...part.userData, musicShell: true };
    mesh.frustumCulled = false;
    mesh.castShadow = ['frame', 'back'].includes(part.userData.casePart);
    for (let i = 0; i < 4; ++i) {
      mesh.setMatrixAt(i, new T.Matrix4().makeRotationX(.02 * i).setPosition(0, -3, -i));
      mesh.setColorAt(i, new T.Color(2 - i / 4, 1, 1));
    }
    scene.add(mesh);
    return mesh;
  });
  scene.updateMatrixWorld();
  const pane = shells.find(m => m.userData.casePart === 'cover');
  const run = draw => renderAuxiliaryGeometry(scene, camera, shells, draw);
  t.after(() => { shells.forEach(m => m.dispose()); dispose(); });
  return { model, scene, camera, view, shells, pane, run, appearance };
}

test('live GLB support proof reduces only native relief, never the colour model, frame, glass, plaque or casters', async t => {
  assert.ok(3840 * .4 * .0008 * auxiliaryDepthGap < .13);
  for (const [structure, expected] of [['rhine', 13540], ['punk', 90428], ['minimal', 0]]) {
    const { shells, run, model, view } = await fixture(t, structure);
    const triangles = meshes => meshes.reduce((n, m) => n + m.geometry.index.count / 3, 0);
    for (const [yaw, pitch] of [[-59, 25], [38, 35]]) {
      view(yaw, pitch);
      const saved = run(() => {
        assert.ok(model.children.every(m => m.visible));
        assert.ok(shells.filter(m => m.castShadow || ['cover', 'label', 'clip', 'spine'].includes(m.userData.casePart))
          .every(m => m.visible));
        assert.equal(triangles(shells.filter(m => !m.visible)), expected);
      });
      assert.equal(saved, 4 * expected);
      assert.ok(shells.every(m => m.visible));
    }
    t.diagnostic(`${structure}: ${expected}/${triangles(shells)} auxiliary triangles saved per full shell`);
  }
});

test('packed ordered subsets can reuse a pane; unmatched returning poses or Bayer masks cannot', async t => {
  const { run, shells, pane } = await fixture(t, 'rhine');
  const ink = shells.find(m => m.userData.casePart === 'ink');
  const list = new MusicInstanceDrawList();
  t.after(() => list.dispose());
  const during = visible => () => assert.equal(ink.visible, visible);
  list.render(shells, mesh => mesh === pane ? [0, 2, 3] : [0, 3], () => {
    assert.equal(run(during(false)), 2 * 13540);
    ink.instanceColor.setX(1, 1.1);
    run(during(true));
    ink.instanceColor.setX(1, pane.instanceColor.getX(2));
    ink.instanceMatrix.setX(1, 3);
    run(during(true));
  });
  assert.equal(ink.count, 4);
  assert.throws(() => run(() => { during(false)(); throw Error('aborted'); }), /aborted/);
  assert.ok(shells.every(m => m.visible));
});

test('customized GLB pieces, holes, hidden backing, emergence, grazing and non-rigid poses fall back', async t => {
  const { model, pane, shells, run, appearance, view } = await fixture(t, 'punk');
  const emblem = shells.find(m => m.userData.casePart === 'emblem');
  const full = () => assert.equal(run(() => assert.ok(shells.every(m => m.visible))), 0);
  assert.equal(run(() => {}), 4 * 90428);
  pane.material.visible = false; full(); pane.material.visible = true;
  pane.instanceColor.setZ(1, 2); full(); pane.instanceColor.setZ(1, 1);
  view(87, 15); full(); view(180, 0); full(); view(38, 35);
  const index = pane.geometry.index;
  pane.geometry.setIndex([0, 1, 2]); full(); pane.geometry.setIndex(index);
  assert.equal(run(() => {}), 4 * 90428);
  applyCaseMaterials(model, { ...appearance, transforms: { emblem: {
    visible: true, offset: [.5, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
  } } });
  assert.equal(run(() => assert.ok(emblem.visible)), 4 * (90428 - 40364));
  applyCaseMaterials(model, appearance);
  assert.equal(run(() => {}), 4 * 90428);
  pane.setMatrixAt(1, new T.Matrix4().makeScale(1, 1, .5)); full();
});

test('flight yaw uses local viewing angle and rejects mirrored, skewed or back-facing panes', async t => {
  const { shells, run, view } = await fixture(t, 'rhine');
  view(20, 25);
  const orbit = new T.Matrix4().makeRotationY(.17).multiply(new T.Matrix4().makeRotationX(-.022));
  const set = m => { for (const mesh of shells) mesh.setMatrixAt(1, m); };
  set(orbit); assert.equal(run(() => {}), 4 * 13540);
  set(orbit.clone().scale(new T.Vector3(-1, 1, 1))); assert.equal(run(() => {}), 0);
  const skew = orbit.clone(); skew.elements[4] += .001;
  set(skew); assert.equal(run(() => {}), 0);
  set(orbit.clone().multiply(new T.Matrix4().makeRotationY(Math.PI))); assert.equal(run(() => {}), 0);
});

const rimPrefix = new Map([['Optical_Edges', 752], ['Case_Engraving', 3104], ['Case_Engraving_Highlight', 3872]]);

// Independently ray-test the discarded vertices against the actual front
// triangles; do not reuse the production slope bands as the reference.
function frontWitness(pane, camera) {
  const { index, attributes: { position }, boundingBox } = pane.geometry;
  const faces = [], ray = new T.Ray(), point = new T.Vector3(), hit = new T.Vector3(), m = new T.Matrix4();
  for (let i = 0; i < index.count; i += 3) {
    const face = [0, 1, 2].map(k => new T.Vector3().fromBufferAttribute(position, index.getX(i + k)));
    if (face.every(p => p.z === boundingBox.max.z)) faces.push(face);
  }
  const eyes = Array.from({ length: pane.count }, (_, slot) => {
    pane.getMatrixAt(slot, m);
    return camera.position.clone().applyMatrix4(m.invert());
  });
  return (vertices, id) => {
    point.fromBufferAttribute(vertices, id);
    assert.ok(boundingBox.max.z - point.z > .005, 'never omit a coplanar or protruding vertex');
    for (const eye of eyes) {
      ray.origin.copy(eye);
      ray.direction.subVectors(point, eye).normalize();
      assert.ok(faces.some(([a, b, c]) => ray.intersectTriangle(a, b, c, true, hit) &&
        hit.distanceToSquared(eye) < point.distanceToSquared(eye)), 'missing front-face witness');
    }
  };
}

function checkSubset(source, actual, witness) {
  assert.deepEqual(actual.attributes.position.array, source.attributes.position.array);
  assert.deepEqual(actual.attributes.normal.array, source.attributes.normal.array);
  const a = source.index.array, b = actual.index.array;
  const limit = Math.min(source.drawRange.start + source.drawRange.count, a.length);
  const end = actual.drawRange.start + actual.drawRange.count;
  let cursor = actual.drawRange.start, removed = 0;
  const verified = new Set();
  for (let i = source.drawRange.start; i < limit; i += 3) {
    if (cursor < end && a[i] === b[cursor] && a[i+1] === b[cursor+1] && a[i+2] === b[cursor+2]) {
      cursor += 3;
      continue;
    }
    removed++;
    for (let v = i; v < i + 3; v++) if (!verified.has(a[v])) {
      witness(source.attributes.position, a[v]);
      verified.add(a[v]);
    }
  }
  assert.equal(cursor, end, 'ordered subset must not reintroduce a clipped triangle');
  return removed;
}

test('native AO rim subsets preserve the ordered visible indices and honour already packed draw ranges', async t => {
  const { scene, camera, shells, view, pane } = await fixture(t, 'rhine');
  const list = new MusicInstanceDrawList(), sets = new AuxiliaryTriangleSets();
  t.after(() => { list.dispose(); sets.dispose(); });
  const rims = shells.filter(m => rimPrefix.has(m.userData.surface));
  assert.equal(rims.length, 3);
  const logical = rims.map(m => m.geometry);
  let disposed = 0;
  list.render(shells, [1, 3], () => {
    const packed = rims.map(m => m.geometry), cached = new Set();
    for (const [yaw, pitch, clip, expected] of [[-59, 25, false, 6785], [-59, 25, true, 3268],
      [38, 35, false, 5608], [0, 25, false, 3841], [38, 35, 'shifted', undefined]]) {
      view(yaw, pitch);
      const witness = frontWitness(pane, camera);
      const ranges = packed.map((g, i) => {
        const range = [clip === 'shifted' ? 30 : 0, clip ? rimPrefix.get(rims[i].userData.surface) * 3 : Infinity];
        g.setDrawRange(...range);
        return range;
      });
      let removed = 0;
      const saved = renderAuxiliaryGeometry(scene, camera, shells, () => {
        for (const [i, mesh] of rims.entries()) {
          const geometry = mesh.geometry;
          assert.equal(mesh.visible, true);
          if (geometry === packed[i]) continue;
          if (!cached.has(geometry)) geometry.addEventListener('dispose', () => ++disposed);
          cached.add(geometry);
          removed += checkSubset(packed[i], geometry, witness);
        }
      }, sets);
      if (expected !== undefined) assert.equal(removed, expected);
      assert.equal(sets.saved, removed * 2);
      assert.equal(saved, (13540 + removed) * 2);
      for (const [i, mesh] of rims.entries()) {
        assert.equal(mesh.geometry, packed[i]);
        assert.deepEqual([mesh.geometry.drawRange.start, mesh.geometry.drawRange.count], ranges[i]);
      }
      t.diagnostic(`yaw ${yaw}, clip ${clip}: ${removed} additional AO triangles omitted per shell`);
    }
    assert.equal(cached.size, 3, 'one index buffer per source, reused across angles and packed ranges');
    assert.throws(() => renderAuxiliaryGeometry(scene, camera, shells, () => { throw Error('abort'); }, sets), /abort/);
    rims.forEach((m, i) => assert.equal(m.geometry, packed[i]));
  });
  rims.forEach((m, i) => assert.equal(m.geometry, logical[i]));
  list.dispose();
  assert.equal(disposed, 3, 'source disposal releases each auxiliary buffer');
});

test('unmatched rows, customized parts and a partial pane cannot remove detail triangles', async t => {
  const { camera, scene, pane, shells } = await fixture(t, 'rhine');
  const sets = new AuxiliaryTriangleSets();
  t.after(() => sets.dispose());
  const rim = shells.find(m => m.userData.surface === 'Case_Engraving');
  const source = rim.geometry;
  const draw = () => renderAuxiliaryGeometry(scene, camera, shells, () => assert.equal(rim.geometry, source), sets);
  pane.geometry.setDrawRange(0, 3); draw();
  assert.equal(sets.saved, 0);
  pane.geometry.setDrawRange(0, Infinity);
  rim.instanceColor.setX(2, 1.125); draw();
  rim.instanceColor.setX(2, pane.instanceColor.getX(2));
  source.setDrawRange(1, 22); draw();
  source.setDrawRange(0, Infinity);
  source.attributes.position.setZ(0, 1);
  source.attributes.position.needsUpdate = true;
  draw();
});

test('the production SSAO pass can disable auxiliary substitution independently of sampling and debug modes', async t => {
  const { camera, scene, shells } = await fixture(t, 'rhine');
  const pass = new MusicSSAOPass(scene, camera, 3840, 2160, 64);
  pass.kernelRadius = .18; pass.minDistance = .001; pass.maxDistance = .035;
  pass.auxiliaryShells = () => shells;
  const read = new T.WebGLRenderTarget(3840, 2160), write = read.clone();
  t.after(() => { pass.dispose(); read.dispose(); write.dispose(); });
  let omitted;
  const renderer = {
    autoClear: true, extensions: { has: () => true }, getClearColor: c => c, getClearAlpha: () => 1,
    setClearAlpha() {}, setClearColor() {}, clear() {}, setRenderTarget() {},
    render(obj) { if (obj === scene && scene.overrideMaterial === pass.normalMaterial) omitted = shells.filter(m => !m.visible); },
  };
  function render(expected, additional = 0) {
    omitted = undefined;
    pass.render(renderer, write, read, 0, false);
    assert.equal(pass.auxiliaryDetailTrianglesSaved, additional);
    assert.equal(pass.auxiliaryTrianglesSaved, expected + additional);
    assert.equal(omitted.reduce((n, m) => n + m.count * m.geometry.index.count / 3, 0), expected);
    assert.ok(shells.every(m => m.visible));
  }
  render(4 * 13540);
  pass.auxiliaryGeometryEnabled = false; render(0);
  pass.adaptiveSampling = true; render(0);
  pass.auxiliaryGeometryEnabled = true; render(4 * 13540);
  read.texture.type = T.HalfFloatType;
  render(4 * 13540, 4 * 6785);
  pass.auxiliaryTriangleCulling = false; render(4 * 13540);
  pass.auxiliaryTriangleCulling = true;
  pass.normalMaterial.wireframe = true; render(4 * 13540);
  pass.normalMaterial.wireframe = false;
  pass.output = MusicSSAOPass.OUTPUT.Normal; render(0);
  pass.output = MusicSSAOPass.OUTPUT.Default; pass.minDistance = .0001; render(0);
});
