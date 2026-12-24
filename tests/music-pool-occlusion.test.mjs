import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { caseGeometry, flightFixture } from './music-layout-fixture.mjs';
import { MusicArrayAppearance } from '../src/music-array-appearance.ts';
import { renderAuxiliaryGeometry } from '../src/music-auxiliary-geometry.ts';
import { MusicInstanceDrawList } from '../src/music-instance-draw-list.ts';
import { MusicInstanceShadows } from '../src/music-instance-shadows.ts';
import { MusicInstanceTransforms } from '../src/music-instance-transforms.ts';
import { MusicPartDrawSlots } from '../src/music-part-draw-slots.ts';
import { shadingOnly } from '../src/music-transmission-reuse.ts';
const { applyCaseMaterials, setCaseAlbumOcclusion } = await import('../src/case-materials.ts');
const { defaultCaseSettings } = await import('../src/case-settings.ts');

async function fixture(t, structure, overrides = {}) {
  const geometry = await caseGeometry(structure);
  const f = flightFixture(geometry, { sizes: Array(9).fill(35), index: 157, fromShelf: false,
    width: 3840, height: 2160, ...overrides });
  const scene = new T.Scene(), rows = new MusicArrayAppearance(new T.Color());
  const capacity = Math.max(f.samples.length, f.bodies.length);
  const settings = defaultCaseSettings().appearances[structure];
  const shells = geometry.model.children.map(c => {
    const m = new T.InstancedMesh(c.geometry, c.material.clone(), capacity);
    m.userData = { ...c.userData, musicShell: true };
    m.material.onBeforeCompile = shadingOnly(() => {});
    m.frustumCulled = false;
    m.castShadow = ['back', 'frame'].includes(m.userData.casePart);
    scene.add(m);
    return m;
  });
  applyCaseMaterials(geometry.model, settings);
  for (const m of shells) { applyCaseMaterials(m, settings); setCaseAlbumOcclusion(m, true); }
  const matrix = new MusicInstanceTransforms().bind(shells);
  const color = rows.bindShellRows(shells);
  const back = shells.find(m => m.userData.casePart === 'back');
  const parts = new MusicPartDrawSlots(), list = new MusicInstanceDrawList();
  const frustum = new T.Frustum(), slots = [], pose = new T.Matrix4(), box = new T.Box3();
  const bounds = geometry.box.clone().expandByScalar(.01);
  let camera;
  function setView(cam) {
    camera = cam;
    // Scene uses a longer near plane than the clearance-only flight fixture.
    camera.near = 5; camera.far = 300;
    camera.updateProjectionMatrix(); camera.updateMatrixWorld(); scene.updateMatrixWorld();
    frustum.setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  }
  function place(inFlight = false) {
    setView(inFlight ? f.camera : f.matrix.camera);
    const samples = inFlight ? f.bodies : f.samples;
    slots.length = 0;
    for (const [i, s] of samples.entries()) {
      shells[0].setMatrixAt(i, s.matrix);
      rows.write(shells[0], i, s.alpha, s.tint ?? 0);
      const hero = inFlight ? s.hero : s.cell.row === f.matrix.selected.row && s.cell.lane === f.matrix.selected.lane;
      shells[0].getMatrixAt(i, pose);
      if (!hero && frustum.intersectsBox(box.copy(bounds).applyMatrix4(pose))) slots.push(i);
    }
    for (const m of shells) { m.count = samples.length; rows.finish(m, !inFlight, inFlight); }
  }
  function render(enabled, inspect, active = slots) {
    const draws = new Map();
    parts.occlusionEnabled = enabled;
    parts.beginFrame(shells, active, frustum, camera.matrixWorldInverse, camera, rows);
    let proxy;
    list.render(shells, m => {
      const ids = parts.forMesh(m);
      draws.set(m, ids.slice());
      return ids;
    }, () => {
      inspect?.(draws, camera);
      proxy = renderAuxiliaryGeometry(scene, camera, shells, () => {});
    });
    const { submittedTriangles: main, occludedTriangles: saved } = parts.stats;
    return { draws, main, saved, ao: main - proxy };
  }
  place();
  t.after(() => {
    parts.dispose(); list.dispose(); rows.dispose(); f.dispose(); geometry.dispose();
    for (const m of shells) { m.material.dispose(); m.dispose(); }
  });
  return { f, scene, shells, back, rows, settings, matrix, color, slots, frustum, parts, setView, place, render };
}

// Independent world-space reference, using the submitted (already packed)
// triangles rather than the candidate's lookup, projection or local rectangle.
function verifyRays(k, before, draws, camera) {
  const { back, matrix } = k, { index, attributes: { position }, boundingBox } = back.geometry;
  const faces = [];
  for (let i = 0; i < index.count; i += 3) {
    const face = [0, 1, 2].map(j => new T.Vector3().fromBufferAttribute(position, index.getX(i+j)));
    if (face.every(p => p.z === boundingBox.max.z)) faces.push(face);
  }
  const panels = Array.from({ length: back.count }, (_, i) => {
    const transform = new T.Matrix4(); back.getMatrixAt(i, transform);
    return faces.map(face => face.map(p => p.clone().applyMatrix4(transform)));
  });
  const ray = new T.Ray(camera.position.clone()), hit = new T.Vector3();
  for (const [m, ids] of before.draws) {
    const keep = draws.get(m);
    assert.deepEqual(ids.filter(i => keep.includes(i)), keep, 'stable order of remaining draws');
    if (m.material.transmission || ['back', 'frame', 'label', 'cover', 'trim', 'trimHighlight'].includes(m.userData.casePart))
      assert.deepEqual(keep, ids, m.userData.surface);
    for (const id of ids) if (!keep.includes(id)) {
      const transform = new T.Matrix4().fromArray(matrix.array, 16 * id);
      const { min, max } = m.geometry.boundingBox;
      const corners = Array.from({ length: 8 }, (_, n) => new T.Vector3(n&1 ? max.x : min.x,
        n&2 ? max.y : min.y, n&4 ? max.z : min.z).applyMatrix4(transform));
      assert.ok(panels.some(panel => corners.every(p => {
        ray.direction.subVectors(p, ray.origin).normalize();
        return panel.some(([a,b,c]) => ray.intersectTriangle(a,b,c,true,hit) &&
          hit.distanceTo(ray.origin) + .1 < p.distanceTo(ray.origin) && Math.abs(hit.project(camera).z) < 1);
      })), `uncovered ${m.userData.surface} slot ${id}`);
    }
  }
}

for (const structure of ['rhine', 'punk', 'minimal']) test(`${structure}: front coverage and incremental pass budgets`, async t => {
  const k = await fixture(t, structure);
  const before = k.render(false), after = k.render(true, (draws, camera) => verifyRays(k, before, draws, camera));
  assert.equal(before.main - after.main, after.saved);
  if (structure === 'rhine') {
    assert.ok(after.saved > .16 * before.main, 'include adjacent lane, not only next row');
    assert.equal(after.ao, before.ao, 'do not double-count relief already absent from the AO pass');
  } else if (structure === 'punk') {
    assert.ok(after.saved > .75 * before.main);
    assert.ok(after.ao < .25 * before.ao);
  } else assert.equal(after.saved, 0, 'transmitting diffuser cannot be a witness');
  t.diagnostic(`${k.slots.length} MATRIX slots; main ${before.main} → ${after.main}; AO ${before.ao} → ${after.ao}`);
  assert.ok(k.shells.every(m => m.instanceMatrix === k.matrix && m.instanceColor === k.color && m.count === k.f.samples.length));
});

test('wrapped lanes, panning and a reversed ARRAY flight keep their true per-frame poses', async t => {
  const k = await fixture(t, 'rhine', { sizes: [21, 1, 42], index: 63, laneCycle: -4, rowCycle: 3, pan: .86, yaw: 1.3 });
  const baseline = k.render(false);
  const initial = k.render(true, (draws, camera) => verifyRays(k, baseline, draws, camera));
  assert.ok(initial.saved > 0);
  const { f } = k;
  f.frame();
  for (let i = 0; i < 7; i++) {
    if (i === 3) assert.ok(f.flight.retarget(false));
    f.frame(.3); k.place(true);
    assert.deepEqual(k.render(true), k.render(false), 'even with camera supplied, mixed row wrappers fail closed');
  }
  k.place();
  assert.deepEqual(k.render(true), initial);
});

test('no stale witness across frames, missing draws, turning, clipping, customization or mixed alpha', async t => {
  const k = await fixture(t, 'rhine');
  const { f, shells, back, rows, color, parts, frustum } = k;
  const m = shells.find(m => m.userData.surface === 'Internal_Ceramic');
  const b2 = k.render(false), optimized = k.render(true);
  const id = b2.draws.get(m).find(i => !optimized.draws.get(m).includes(i));
  const src = f.samples[id].cell;
  const other = f.samples.findIndex(({cell}) => cell.lane === src.lane && cell.row === src.row - 1);
  const pair = [other, id];
  const kept = () => k.render(true, undefined, pair).draws.get(m).includes(id);
  assert.equal(kept(), false);
  assert.equal(k.render(true, undefined, [id]).draws.get(m).includes(id), true);
  parts.beginFrame(shells, pair, frustum, f.matrix.camera.matrixWorldInverse, f.matrix.camera, rows);
  assert.ok(parts.forMesh(m).includes(id), 'back not submitted yet');
  for (const [object, props] of [[back, { visible: false, frustumCulled: true, onBeforeRender() {} }],
    [back.material, { visible: false, opacity: .8, transparent: true, transmission: .001, depthWrite: false,
      alphaTest: .25, alphaHash: true, side: T.BackSide, clippingPlanes: [new T.Plane()], onBeforeCompile() {} }],
    [m.material, { transparent: true, transmission: .3, polygonOffset: true, onBeforeCompile() {} }],
    [m, { instanceMatrix: m.instanceMatrix.clone() }]]) {
    for (const [key, value] of Object.entries(props)) {
      const saved = object[key]; object[key] = value;
      assert.equal(kept(), true, key); object[key] = saved;
    }
  }
  for (const row of [other, id]) {
    color.setX(row, 1.7); assert.equal(kept(), true); color.setX(row, 2);
    color.setZ(row, 2); assert.equal(kept(), true); color.setZ(row, 1);
    const original = f.samples[row].matrix;
    back.setMatrixAt(row, original.clone().multiply(new T.Matrix4().makeRotationY(.1)));
    assert.equal(kept(), true); back.setMatrixAt(row, original);
  }
  back.setMatrixAt(other, new T.Matrix4().makeTranslation(500, 0, 0));
  assert.equal(kept(), true, 'offscreen back'); back.setMatrixAt(other, f.samples[other].matrix);
  const index = back.geometry.index;
  back.geometry.setIndex([0,1,2]); assert.equal(kept(), true); back.geometry.setIndex(index);
  back.geometry.setDrawRange(0, 3); assert.equal(kept(), true); back.geometry.setDrawRange(0, Infinity);
  rows.unpatch(back.material);
  applyCaseMaterials(back, { ...k.settings, transforms: { back: {
    visible: true, offset: [.002,0,0], rotation: [0,0,0], scale: [1,1,1],
  } } });
  rows.prepare(back, true, false); assert.equal(kept(), true);
  rows.unpatch(back.material); applyCaseMaterials(back, k.settings); rows.prepare(back, true, false);
  assert.equal(kept(), false);
  const behind = f.matrix.camera.clone();
  behind.position.setFromMatrixPosition(f.samples[id].matrix); behind.position.z -= 140;
  behind.lookAt(new T.Vector3().setFromMatrixPosition(f.samples[id].matrix)); k.setView(behind);
  assert.equal(kept(), true);
});

test('compact Punk colour draws cannot shorten shadow lists or leak through an exception', async t => {
  const k = await fixture(t, 'punk');
  const shadows = new MusicInstanceShadows(); t.after(() => shadows.dispose());
  const emblem = k.shells.find(m => m.userData.casePart === 'emblem');
  const casters = [...k.slots, k.f.samples.findIndex((_, i) => !k.slots.includes(i))];
  let shadowed = false;
  function renderShadow() {
    const copy = k.scene.children.find(c => c.userData.musicInstanceShadowCopy && c.userData.casePart === 'emblem');
    assert.equal(copy.count, casters.length);
    for (const [j, i] of casters.entries()) assert.deepEqual(copy.instanceMatrix.array.slice(16*j, 16*j+16),
      k.matrix.array.slice(16*i, 16*i+16));
    shadowed = true;
  }
  const renderer = { shadowMap: { enabled: true, needsUpdate: true, render: renderShadow } };
  assert.throws(() => shadows.render(renderer, k.scene, k.shells, casters, () => k.render(true, () => {
    assert.ok(emblem.count < k.slots.length / 4);
    renderer.shadowMap.render([new T.DirectionalLight()], k.scene, k.f.matrix.camera);
    throw Error('abort frame');
  })), /abort frame/);
  assert.equal(shadowed, true);
  assert.equal(renderer.shadowMap.render, renderShadow);
  assert.ok(k.shells.every(m => m.visible && m.instanceMatrix === k.matrix && m.instanceColor === k.color && m.count === k.f.samples.length));
});
