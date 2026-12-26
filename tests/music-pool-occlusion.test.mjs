import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { caseGeometry, flightFixture } from './music-layout-fixture.mjs';
import { MusicArrayAppearance } from '../src/music-array-appearance.ts';
import { arrayLaneAppearance } from '../src/music-array-motion.ts';
import { MUSIC_SHELF_VIEW } from '../src/music-display-layout.ts';
import { AuxiliaryTriangleSets, renderAuxiliaryGeometry } from '../src/music-auxiliary-geometry.ts';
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
  function render(enabled, inspect, active = slots, returns, heading) {
    const draws = new Map();
    parts.occlusionEnabled = enabled;
    parts.beginFrame(shells, active, frustum, camera.matrixWorldInverse, camera, rows, heading);
    let proxy;
    list.render(shells, m => {
      const ids = parts.forMesh(m);
      draws.set(m, ids.slice());
      return ids;
    }, () => {
      inspect?.(draws, camera);
      proxy = renderAuxiliaryGeometry(scene, camera, shells, () => {});
    }, returns);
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
function rayOracle(back, camera) {
  const { index, attributes: { position }, boundingBox } = back.geometry;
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
  return (corners, witness) => panels.some((panel, i) => (witness === undefined || i === witness) && corners.every(p => {
    ray.direction.subVectors(p, ray.origin).normalize();
    return panel.some(([a,b,c]) => ray.intersectTriangle(a,b,c,true,hit) &&
      hit.distanceTo(ray.origin) + .1 < p.distanceTo(ray.origin) && Math.abs(hit.project(camera).z) < 1);
  }));
}

function verifyRays(k, before, draws, camera) {
  const { back, matrix } = k, covered = rayOracle(back, camera);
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
      assert.ok(covered(corners), `uncovered ${m.userData.surface} slot ${id}`);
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

test('MATRIX departure needs solid neutral rows even when the wrapper supports flight tint', async t => {
  const k = await fixture(t, 'rhine');
  const before = k.render(false);
  for (const mesh of k.shells) k.rows.finish(mesh, true, true);
  assert.equal(k.rows.matrixWrapper(k.back.material), undefined, 'return batching still rejects tint');
  const aligned = k.render(true, (draws, camera) => verifyRays(k, before, draws, camera));
  assert.ok(aligned.saved > 0);
  for (const i of k.slots) k.color.setY(i, 1.2);
  assert.deepEqual(k.render(true), before, 'a tinted panel cannot hide other instances');
  for (const i of k.slots) k.color.setY(i, 1);
  for (const mesh of k.shells) k.rows.finish(mesh, false, true);
  assert.deepEqual(k.render(true), before, 'mixed coverage always bypasses');
});

test('a shared flight heading needs explicit authorization and real panel coverage in world space', async t => {
  const k = await fixture(t, 'rhine');
  const { f, back, rows, parts, color, shells } = k, { camera, aim } = f.matrix;
  const eye = camera.position.clone(), sources = shells.map(m => m.geometry);
  const originalRanges = sources.map(g => ({ ...g.drawRange }));
  const restored = () => shells.forEach((m,i) => {
    assert.equal(m.geometry, sources[i]); assert.deepEqual(m.geometry.drawRange, originalRanges[i]);
    assert.equal(m.instanceMatrix, k.matrix); assert.equal(m.instanceColor, color);
    assert.equal(m.count, f.samples.length);
  });
  for (const heading of [.00001, .013, .037, .055]) {
    const turn = new T.Matrix4().makeRotationY(heading);
    // Rotate the whole rack (translations AND local pitch) and the long-lens
    // camera. Always repack Float32 instances; never undo yaw in the oracle.
    for (const s of f.samples) s.matrix.multiplyMatrices(turn, s.restMatrix);
    camera.position.copy(eye).applyMatrix4(turn); camera.lookAt(aim.clone().applyMatrix4(turn));
    k.place();
    for (const m of shells) rows.finish(m, true, true);
    const before = k.render(false);
    const bypass = (angle, why) => {
      const unchanged = k.render(true, () => parts.renderPacked(() => {
        assert.equal(triangles(shells), before.main, why);
        assert.equal(parts.stats.segmentTriangles, 0, why);
      }), k.slots, undefined, angle);
      assert.equal(unchanged.saved, 0, why);
      for (const m of shells) assert.deepEqual(unchanged.draws.get(m), before.draws.get(m), why);
      restored();
    };
    bypass(undefined, 'no heading supplied');
    bypass(heading > .025 ? .008 : .052, 'unrelated flight heading');
    const after = k.render(true, (draws, cam) => {
      verifyRays(k, before, draws, cam);
      const covered = rayOracle(back, cam), total = triangles(shells);
      const ranges = shells.map(m => ({ ...m.geometry.drawRange }));
      const clip = new T.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
      let hidden = 0, outside = 0;
      parts.renderPacked(() => {
        const removed = total - triangles(shells);
        assert.ok(removed > 0, `expected hidden suffixes at yaw ${heading}`);
        assert.equal(parts.stats.segmentTriangles, removed);
        for (const [i, mesh] of shells.entries()) {
          const g = mesh.geometry, start = g.drawRange.count;
          if (start >= g.index.count) continue;
          assert.notEqual(g, sources[i]); assert.equal(mesh.castShadow, false);
          assert.equal(g.drawRange.start, 0); assert.ok(start > 0 && start % 3 === 0);
          assert.deepEqual(g.index.array, sources[i].index.array);
          assert.deepEqual(sources[i].drawRange, originalRanges[i]);
          const box = new T.Box3(), point = new T.Vector3(), matrix = new T.Matrix4();
          for (let j = start; j < g.index.count; j++)
            box.expandByPoint(point.fromBufferAttribute(g.attributes.position, g.index.getX(j)));
          const { min, max } = box;
          for (let slot = 0; slot < mesh.count; slot++) {
            mesh.getMatrixAt(slot, matrix);
            const corners = Array.from({ length: 8 }, (_, n) => new T.Vector3(n&1 ? max.x : min.x,
              n&2 ? max.y : min.y, n&4 ? max.z : min.z).applyMatrix4(matrix));
            const projected = corners.map(p => new T.Vector4(p.x,p.y,p.z,1).applyMatrix4(clip));
            if (['x','y','z'].some(axis => projected.every(p => p[axis] > p.w) || projected.every(p => p[axis] < -p.w))) {
              outside++; continue;
            }
            assert.ok(covered(corners), `uncovered ${mesh.userData.surface} / ${slot} at yaw ${heading}`);
            hidden++;
          }
        }
      });
      assert.ok(hidden > 0 && outside > 0, 'both panel occlusion and clipping were exercised');
      assert.deepEqual(shells.map(m => m.geometry.drawRange), ranges);
    }, k.slots, undefined, heading);
    assert.ok(after.saved > 0, `expected whole-part occlusion at yaw ${heading}`);
    assert.equal(before.main - after.main, after.saved);
    t.diagnostic(`yaw ${heading}: ${after.saved} whole + ${parts.stats.segmentTriangles} suffix triangles`);
    restored();
    for (const id of k.slots) color.setY(id, 1.25);
    bypass(heading, 'non-neutral tint');
    for (const id of k.slots) color.setY(id, 1);
    for (const m of shells) rows.finish(m, false, true);
    bypass(heading, 'mixed coverage wrapper');
  }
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

function triangles(shells) {
  return shells.reduce((n, m) => n + (m.visible ? m.count * Math.min(m.geometry.index.count, m.geometry.drawRange.count) / 3 : 0), 0);
}

test('each omitted Rhine index tail is behind one submitted panel or wholly offscreen in every packed pose', async t => {
  const k = await fixture(t, 'rhine'), { parts, shells, f, back } = k;
  const sources = shells.map(m => m.geometry), seen = new Set();
  const camera = f.matrix.camera, eye = camera.position.clone();
  for (const pan of [0, -.84, 2.47, 4.88]) {
    camera.position.copy(eye).add(new T.Vector3(.05 * pan, -.03 * pan, 0)); camera.lookAt(f.matrix.aim);
    for (const s of f.samples) {
      s.matrix.copy(s.restMatrix);
      s.matrix.elements[12] += pan;
      s.matrix.elements[14] += .45 * pan;
      if (pan) s.matrix.elements[13] += .6 * Math.exp(-((s.cell.row + 2 - f.matrix.selected.row) ** 2));
    }
    k.place();
    k.render(true, () => {
      const covered = rayOracle(back, camera), original = triangles(shells);
      const ranges = shells.map(m => ({ ...m.geometry.drawRange }));
      let originalAO, reducedAO;
      renderAuxiliaryGeometry(k.scene, camera, shells, () => { originalAO = triangles(shells); });
      parts.segmentsEnabled = false;
      parts.renderPacked(() => assert.equal(triangles(shells), original));
      parts.segmentsEnabled = true;
      parts.renderPacked(() => {
        const removed = original - triangles(shells);
        assert.equal(removed, parts.stats.segmentTriangles);
        if (!pan) {
          assert.ok(removed > 1_200_000);
          t.diagnostic(`Rhine MATRIX: ${original} → ${original - removed} triangles per colour pass; ${removed} trimmed`);
        }
        for (const [i,m] of shells.entries()) {
          const g = m.geometry, start = g.drawRange.count;
          if (start >= g.index.count) continue;
          seen.add(m.userData.surface);
          assert.notEqual(g, sources[i]); assert.equal(m.castShadow, false);
          assert.equal(g.drawRange.start, 0); assert.ok(start > 0 && start % 3 === 0);
          assert.deepEqual(g.index.array, sources[i].index.array, 'no index replacement or reordering');
          assert.deepEqual(sources[i].drawRange, ranges[i], 'shared hero geometry is immutable');
          const bounds = new T.Box3(), v = new T.Vector3(), matrix = new T.Matrix4();
          for (let j = start; j < g.index.count; j++)
            bounds.expandByPoint(v.fromBufferAttribute(g.attributes.position, g.index.getX(j)));
          const { min, max } = bounds;
          for (let j = 0; j < m.count; ++j) {
            m.getMatrixAt(j, matrix);
            const corners = Array.from({ length: 8 }, (_, n) => new T.Vector3(n&1 ? max.x : min.x,
              n&2 ? max.y : min.y, n&4 ? max.z : min.z).applyMatrix4(matrix));
            const ndc = corners.map(c => c.clone().project(camera));
            assert.ok(['x','y','z'].some(axis => ndc.every(p => p[axis] > 1) || ndc.every(p => p[axis] < -1)) ||
              covered(corners), `visible ${m.userData.surface} at ${j}, pan ${pan}`);
          }
        }
        renderAuxiliaryGeometry(k.scene, camera, shells, () => { reducedAO = triangles(shells); });
        assert.equal(originalAO - reducedAO, removed);
      });
      assert.deepEqual(shells.map(m => m.geometry.drawRange), ranges);
    });
  }
  assert.deepEqual([...seen].sort(), ['Case_Engraving', 'Case_Engraving_Highlight', 'Optical_Edges', 'Titanium_Fasteners']);
});

test('only a private complete draw may shorten; one visible return, custom state or missing panel cancels it', async t => {
  const k = await fixture(t, 'rhine'), { parts, shells, back, f } = k;
  const target = shells.find(m => m.userData.surface === 'Case_Engraving');
  const source = target.geometry, full = source.index.count;
  const visible = () => assert.ok(target.geometry.drawRange.count >= full);
  const untouched = () => k.render(true, () => parts.renderPacked(visible));
  const camera = f.matrix.camera;
  for (const [object, key, value] of [[target,'castShadow',true], [target.material,'transparent',true],
    [target.material,'onBeforeCompile',()=>{}], [target.material,'depthWrite',false], [target.material,'side',T.BackSide],
    [target.material,'transmission',.3], [back.material,'opacity',.3], [back.material,'depthWrite',false],
    [back.material,'side',T.BackSide], [back.material,'transmission',.01], [k.scene,'overrideMaterial',target.material]]) {
    const old = object[key]; object[key] = value; untouched(); object[key] = old;
  }
  source.addGroup(0, full, 0); untouched(); source.clearGroups();
  source.setDrawRange(0, 3); untouched(); source.setDrawRange(0, Infinity);
  k.render(true, () => {
    const n = back.count; back.count = 0; parts.renderPacked(visible); back.count = n;
    const x = camera.position.x; camera.position.x += 5; parts.renderPacked(visible); camera.position.x = x;
    const packed = target.geometry;
    packed.setDrawRange(3, full-3);
    parts.renderPacked(() => assert.deepEqual(packed.drawRange, { start: 3, count: full-3 }));
    packed.setDrawRange(0, Infinity);
    const color = target.instanceColor, a = color.getX(0);
    color.setX(0, 1.5); parts.renderPacked(visible); color.setX(0, a);
    assert.throws(() => parts.renderPacked(() => {
      assert.ok(packed.drawRange.count < full); throw Error('abort colour');
    }), /abort colour/);
    assert.equal(packed.drawRange.count, Infinity);
  });
  let appended = false;
  k.render(true, () => parts.renderPacked(visible), k.slots, {
    has: m => m === target,
    append(m, start, matrix, color) {
      const raised = camera.getWorldDirection(new T.Vector3()).multiplyScalar(65).add(camera.position);
      new T.Matrix4().makeTranslation(raised.x, raised.y, raised.z).toArray(matrix.array, 16 * start);
      color.setXYZ(start, 2, 1, 1); appended = true; return 1;
    },
  });
  assert.ok(appended); assert.equal(target.geometry, source);
  // Non-compact prefix: no private draw geometry to modify, even when the
  // lower detail is completely offscreen for this slot.
  const pose = f.samples[k.slots[20]].matrix;
  target.setMatrixAt(0, pose);
  k.render(true, () => parts.renderPacked(() => {
    assert.equal(target.geometry, source); visible(); assert.equal(parts.stats.segmentTriangles, 0);
  }), [0]);
  f.frame(); f.frame(.15); k.place(true);
  k.render(true, () => parts.renderPacked(() => assert.equal(parts.stats.segmentTriangles, 0)));
});

test('two opaque neighbours must cover every optical-print slab, including both ends and both seams', async t => {
  const k = await fixture(t, 'rhine'), { parts, back, rows, frustum } = k;
  const rim = k.shells.find(m => m.userData.surface === 'Optical_Edges');
  const original = rim.geometry, list = new MusicInstanceDrawList(); t.after(() => list.dispose());
  parts.refineSegments = false;
  let end;
  k.render(true, () => parts.renderPacked(() => { end = rim.geometry.drawRange.count; }));
  assert.ok(end > 0 && end < original.index.count && end % 3 === 0);
  const bounds = new T.Box3(), front = new T.Box3(), v = new T.Vector3();
  for (let i = end; i < original.index.count; i++)
    bounds.expandByPoint(v.fromBufferAttribute(original.attributes.position, original.index.getX(i)));
  const p = back.geometry.attributes.position;
  for (const id of back.geometry.index.array) if (p.getZ(id) === back.geometry.boundingBox.max.z)
    front.expandByPoint(v.fromBufferAttribute(p, id));
  const { min, max } = bounds, y0 = min.y, y3 = max.y;
  const y1 = (2*y0 + y3)/3, y2 = (y0 + 2*y3)/3;
  const corners = (a, b) => Array.from({ length: 8 }, (_, i) =>
    new T.Vector3(i&1 ? max.x : min.x, i&2 ? b : a, i&4 ? max.z : min.z));
  const camera = new T.PerspectiveCamera(10, 16/9, 5, 300);
  camera.position.set(0, 0, 140); camera.lookAt(0, 0, 0); k.setView(camera);
  const meshes = [back, rim];
  const check = (bottomEnd, topStart, expected, refine = true) => {
    back.setMatrixAt(2, new T.Matrix4());
    back.setMatrixAt(3, new T.Matrix4().makeTranslation(0, bottomEnd - front.max.y, .62));
    back.setMatrixAt(4, new T.Matrix4().makeTranslation(0, topStart - front.min.y, 1.24));
    parts.refineSegments = refine;
    parts.beginFrame(meshes, [2,3,4], frustum, camera.matrixWorldInverse, camera, rows);
    list.render(meshes, m => {
      const ids = parts.forMesh(m);
      assert.equal(ids.length, 3);
      return m === back ? [4,3] : [2];
    }, () => {
      const covered = rayOracle(back, camera);
      assert.equal(covered(corners(y0,y3)), false, 'neither panel alone covers the whole print');
      if (expected) for (const box of [corners(y0,y1), corners(y1,y2), corners(y2,y3)]) assert.ok(covered(box));
      const before = rim.geometry.drawRange.count;
      parts.renderPacked(() => assert.equal(rim.geometry.drawRange.count, expected ? end : before));
      assert.equal(rim.geometry.drawRange.count, before);
    });
    assert.equal(rim.geometry, original);
    assert.equal(parts.stats.segmentTriangles, expected ? (original.index.count-end)/3 : 0);
  };
  for (const seam of [y1,y2]) {
    check(seam+.035, seam-.035, false, false); // previous whole-panel proof
    check(seam+.035, seam-.035, true);
    check(seam-.01, seam+.01, false); // gap notwithstanding covered outer corners
  }
  check(y0-.035, y1-.035, false);
  check(y2+.035, y3+.035, false);
  check(y1+.025, y2-.025, false); // missing middle slab
  k.color.setX(3, 1.6); check(y1+.035, y1-.035, false);
});

async function shelfFixture(t) {
  const k = await fixture(t, 'rhine', { sizes: [560], index: 160, fromShelf: true });
  const { camera, cells, pose, spacing, selected } = k.f.array;
  const text = k.shells.find(m => m.userData.surface === 'Moulded_Lettering');
  const list = new MusicInstanceDrawList(); t.after(() => list.dispose());
  k.setView(camera);
  const frame = (offset, hero) => {
    const active = [];
    for (const [i, cell] of cells.slice(0, 9 * MUSIC_SHELF_VIEW.slots).entries()) {
      const { alpha, tint } = arrayLaneAppearance(cell.lane, selected.lane + offset);
      if (alpha < .04 || i === hero) continue;
      const matrix = pose(cell);
      matrix.elements[12] -= offset * spacing.column;
      if (i === hero - 1) matrix.elements[13] += 1.35; // still returning, not at rest
      k.back.setMatrixAt(i, matrix);
      k.rows.write(k.shells[0], i, alpha, tint);
      active.push(i);
    }
    for (const m of k.shells) { m.count = 9 * MUSIC_SHELF_VIEW.slots; k.rows.finish(m, false, true); }
    return active;
  };
  const plan = slots => k.parts.shelfLettering(k.shells, slots, camera, k.rows);
  return { ...k, text, camera, list, frame, plan };
}

test('ARRAY cross-rack motion culls only moulded lettering behind its actual matching Bayer panel', async t => {
  const { frame, plan, shells, matrix, color, camera, scene, text, back, list, parts } = await shelfFixture(t);
  const geometry = shells.map(m => m.geometry), bounds = text.geometry.boundingBox;
  const ao = () => {
    let n;
    renderAuxiliaryGeometry(scene, camera, shells, () => { n = triangles(shells); });
    return n;
  };
  let mixed = 0, saved = 0;
  for (const [offset, hero] of [[.125, 28], [.5, 41], [.875, 49], [1.375, 62], [1.5, 66], [.75, 31]]) {
    const slots = frame(offset, hero), order = slots.slice();
    parts.shelfLetteringEnabled = false;
    assert.equal(plan(slots), undefined); assert.equal(parts.stats.shelfLetteringTriangles, 0);
    let original, originalAO;
    list.render(shells, slots, () => { original = triangles(shells); originalAO = ao(); });
    parts.shelfLetteringEnabled = true;
    const only = plan(slots);
    assert.equal(only.mesh, text); assert.deepEqual(slots, order);
    assert.deepEqual(only.slots, slots.filter(i => only.slots.includes(i)));
    assert.ok(only.slots.includes(hero+1), 'the separate hero cannot act as a panel');
    assert.ok(only.slots.includes(hero-1), 'a returning part can rise out of the shadow');
    list.render(shells, slots, () => {
      const covered = rayOracle(back, camera);
      for (const mesh of shells) {
        if (mesh === text) continue;
        assert.equal(mesh.count, slots.length); assert.equal(mesh.instanceMatrix, back.instanceMatrix);
        assert.equal(mesh.instanceColor, back.instanceColor);
      }
      for (const [j,i] of slots.entries()) {
        assert.deepEqual(back.instanceMatrix.array.slice(16*j,16*j+16), matrix.array.slice(16*i,16*i+16));
        if (only.slots.includes(i)) continue;
        assert.equal(slots[j-1], i-1); assert.notEqual(i % MUSIC_SHELF_VIEW.slots, 0);
        const a = back.instanceColor.getX(j)-1;
        if (a < 1) mixed++;
        assert.equal(a, back.instanceColor.getX(j-1)-1);
        assert.equal(back.instanceColor.getY(j), back.instanceColor.getY(j-1));
        for (let k = 0; k < 16; ++k) assert.ok(Math.abs(a - (k+.5)/16) >= 1/64);
        const transform = new T.Matrix4().fromArray(matrix.array, i*16), { min, max } = bounds;
        const corners = Array.from({ length: 8 }, (_, n) => new T.Vector3(n&1 ? max.x : min.x,
          n&2 ? max.y : min.y, n&4 ? max.z : min.z).applyMatrix4(transform));
        assert.ok(covered(corners, j-1), `slot ${i} at offset ${offset} lacks a common physical witness`);
      }
      assert.equal(text.count, only.slots.length);
      for (const [j,i] of only.slots.entries())
        assert.deepEqual(text.instanceMatrix.array.slice(16*j,16*j+16), matrix.array.slice(16*i,16*i+16));
      const removed = original - triangles(shells);
      assert.equal(removed, parts.stats.shelfLetteringTriangles);
      assert.equal(ao(), originalAO, 'existing AO proxy is not an additional saving');
      saved += removed;
    }, undefined, only);
    assert.ok(shells.every((m,i) => m.geometry === geometry[i] && m.instanceMatrix === matrix && m.instanceColor === color));
  }
  assert.ok(mixed > 0 && saved > 6 * 300_000);
  t.diagnostic(`${saved} colour triangles saved across 6 poses, ${mixed} fractional-coverage instances`);
});

test('ARRAY keeps Bayer threshold neighbours, malformed rows, unsupported hooks and custom poses', async t => {
  const { frame, plan, text, rows, back, color, camera, scene, settings } = await shelfFixture(t);
  frame(.5, 22);
  const pair = [46,47], update = a => { for (const i of pair) color.setXYZ(i, 1+a, 1.5, 1); };
  const keep = why => assert.equal(plan(pair), undefined, why);
  for (let n = 0; n < 16; n++) {
    const edge = (n+.5)/16;
    for (const delta of [-1/128, -1/4096, 0, 1/4096, 1/128]) {
      update(edge + delta); keep(`unsafe Bayer threshold ${n}, delta ${delta}`);
    }
    update((n+1)/16); assert.deepEqual(plan(pair).slots, [46]);
  }
  update(.5);
  for (const [component, value] of [['setX',1.501], ['setY',1.4], ['setZ',2]]) {
    color[component](46,value); keep(component); update(.5);
  }
  for (const slots of [[47], [45,47], [47,46], [46,46], [46,47,999]]) assert.equal(plan(slots), undefined);
  const pose = new T.Matrix4();
  for (const [i, slot] of pair.entries()) {
    back.getMatrixAt(slot, pose); back.setMatrixAt(39+i, pose); color.setXYZ(39+i,1.5,1.5,1);
  }
  assert.equal(plan([39,40]), undefined, 'adjacent addresses across two rack blocks');
  for (const [obj, prop, value] of [[text,'castShadow',true], [text,'instanceColor',color.clone()],
    [text,'instanceMatrix',text.instanceMatrix.clone()], [back,'visible',false], [back,'frustumCulled',true],
    [back.material,'visible',false], [back.material,'transmission',.001], [back.material,'opacity',.8],
    [back.material,'depthWrite',false], [back.material,'alphaTest',.5], [back.material,'onBeforeCompile',()=>{}],
    [text.material,'transparent',true], [text.material,'onBeforeCompile',()=>{}], [scene,'overrideMaterial',text.material]]) {
    const old = obj[prop]; obj[prop] = value; keep(prop); obj[prop] = old;
  }
  const original = new T.Matrix4(); back.getMatrixAt(46,original);
  for (const change of [new T.Matrix4().makeRotationY(.001), new T.Matrix4().makeScale(1,1,.9),
    new T.Matrix4().makeTranslation(.01,0,0), new T.Matrix4().makeTranslation(0,-1.35,0)]) {
    back.setMatrixAt(46,original.clone().multiply(change)); keep('mismatched panel');
  }
  back.setMatrixAt(46,original);
  const index = back.geometry.index;
  back.geometry.setIndex([0,1,2]); keep('panel holes'); back.geometry.setIndex(index);
  back.geometry.setDrawRange(0,3); keep('partial panel'); back.geometry.setDrawRange(0,Infinity);
  rows.finish(back,true,true); keep('different coverage wrappers');
  rows.finish(text,true,true); keep('fractional data in solid shader');
  update(1); assert.deepEqual(plan(pair).slots,[46]);
  rows.finish(back,true,false); keep('not the shelf wrapper');
  rows.finish(back,true,true);
  const x = camera.position.x; camera.position.x += .01; keep('stale camera'); camera.position.x = x;
  rows.unpatch(text.material);
  applyCaseMaterials(text,{...settings, transforms:{lettering:{visible:true,offset:[.01,0,0],rotation:[0,0,0],scale:[1,1,1]}}});
  rows.finish(text,true,true); keep('edited lettering');
});

test('ARRAY lettering override leaves the shadow slots and logical pools intact on abort', async t => {
  const { frame, plan, shells, back, text, matrix, color, list, camera, scene } = await shelfFixture(t);
  const shadows = new MusicInstanceShadows(); t.after(() => shadows.dispose());
  const slots = frame(.5, 46), casters = [0, ...slots], only = plan(slots);
  const original = text.geometry;
  let drewShadow = false;
  const render = () => {
    const copy = scene.children.find(m => m.userData.musicInstanceShadowCopy && m.userData.casePart === 'back');
    assert.equal(copy.count, casters.length);
    for (const [i,id] of casters.entries()) assert.deepEqual(copy.instanceMatrix.array.slice(i*16,i*16+16),
      matrix.array.slice(id*16,id*16+16));
    drewShadow = true;
  };
  const renderer = { shadowMap: { enabled: true, needsUpdate: true, render } };
  assert.throws(() => shadows.render(renderer, scene, shells, casters, () => list.render(shells, slots, () => {
    assert.ok(text.count < back.count); assert.equal(back.count, slots.length);
    renderer.shadowMap.render([new T.DirectionalLight()], scene, camera);
    throw Error('abort shelf draw');
  }, undefined, only)), /abort shelf draw/);
  assert.ok(drewShadow); assert.equal(renderer.shadowMap.render, render);
  assert.equal(text.geometry, original);
  assert.ok(shells.every(m => m.visible && m.instanceMatrix === matrix && m.instanceColor === color &&
    m.count === 9 * MUSIC_SHELF_VIEW.slots));
});

// Independent screen-space SAT over projected box edge normals. Splitting a
// mesh may only move a retained tail past prefixes it cannot touch on screen.
function projectedBox(mesh, i, bounds, camera) {
  const matrix = new T.Matrix4(); mesh.getMatrixAt(i, matrix);
  const { min, max } = bounds;
  const corners = Array.from({ length: 8 }, (_, n) => new T.Vector3(n&1 ? max.x : min.x, n&2 ? max.y : min.y,
    n&4 ? max.z : min.z).applyMatrix4(matrix));
  const points = corners.map(p => {
    const q = p.clone().project(camera);
    return new T.Vector2(q.x*1920, q.y*1080);
  });
  return { corners, points };
}

function separatePixels(a, b) {
  const axis = new T.Vector2();
  for (const points of [a,b]) for (let i = 0; i < 8; ++i) for (const bit of [1,2,4]) if (!(i & bit)) {
    const p = points[i], q = points[i|bit];
    axis.set(q.y-p.y,p.x-q.x).normalize();
    let minA = Infinity, minB = Infinity, maxA = -Infinity, maxB = -Infinity;
    for (let j = 0; j < 8; ++j) {
      const x = axis.dot(a[j]), y = axis.dot(b[j]);
      minA = Math.min(minA,x); maxA = Math.max(maxA,x);
      minB = Math.min(minB,y); maxB = Math.max(maxB,y);
    }
    if (minB > maxA + .3 || minA > maxB + .3) return true;
  }
  return false;
}

async function detailFixture(t) {
  const k = await shelfFixture(t);
  const { shells, back, text, rows, camera, scene, parts, list } = k;
  const names = ['Case_Engraving','Case_Engraving_Highlight','Titanium_Fasteners'];
  const pieces = names.map(s => shells.find(m => m.userData.surface === s));
  const main = new T.WebGLRenderTarget(3840,2160,{ samples:4, type:T.HalfFloatType });
  const other = main.clone(), normal = new T.MeshNormalMaterial(), sets = new AuxiliaryTriangleSets();
  t.after(() => { main.dispose(); other.dispose(); normal.dispose(); sets.dispose(); });
  let target, record;
  const direct = (...args) => record?.(...args);
  const renderer = { capabilities:{precision:'highp'}, xr:{enabled:false}, shadowMap:{type:T.PCFShadowMap},
    getRenderTarget:()=>target, getCurrentViewport:v=>v.copy(target.viewport), renderBufferDirect:direct };
  const draw = (m, cam = camera, material = m.material, group = null) =>
    renderer.renderBufferDirect(cam, scene, m.geometry, material, m, group);
  function run(slots, { prime = true, override = true, production = false, packed, onDraw, body } = {}) {
    const only = k.plan(slots);
    assert.equal(only?.mesh, text);
    const calls = [];
    target = main;
    record = (cam, sc, g, m, obj, group) => {
      if (group) calls.push({ m, obj, group:{...group}, count:obj.count, matrix:obj.instanceMatrix, color:obj.instanceColor });
      onDraw?.(cam, sc, g, m, obj, group);
    };
    list.render(shells,slots,()=>{
      const original = shells.map(m => [m.instanceMatrix,m.instanceColor,m.count,m.geometry,m.geometry.drawRange.start,m.geometry.drawRange.count]);
      const undo = packed?.(only);
      const issue = () => {
        if (body) body(draw, only, value => {target=value;});
        else { draw(back); for (const m of pieces) draw(m); }
      };
      try {
        if (production) rows.renderMixedRows(renderer,shells,()=>parts.renderShelfDetails(renderer,issue),camera);
        else parts.renderShelfDetails(renderer, () => prime ? rows.renderMixedRows(renderer,shells,issue) : issue());
      }
      finally {
        undo?.();
        assert.equal(renderer.renderBufferDirect,direct);
        for (const [i,m] of shells.entries()) {
          const [matrix,color,count,g,start,len] = original[i];
          assert.equal(m.instanceMatrix,matrix); assert.equal(m.instanceColor,color); assert.equal(m.count,count);
          assert.equal(m.geometry,g); assert.deepEqual(g.drawRange,{start,count:len});
        }
      }
    },undefined,override ? only : undefined);
    return {calls,keep:only.slots.slice()};
  }
  return { ...k, run, pieces, renderer, main, other, normal, sets };
}

test('ARRAY production order: mixed depth ends, solid middle and borrowed detail rows coexist and unwind', async t=>{
  const { frame,run,rows,parts,back,text,pieces,shells,renderer,matrix,color,camera,scene }=await detailFixture(t);
  const slots=frame(.5,20), direct=renderer.renderBufferDirect;
  const middle=slots.filter(i=>color.getX(i)===2), first=slots.indexOf(middle[0]);
  const head=slots.slice(0,first), tail=slots.slice(first+middle.length);
  assert.deepEqual([head.length,middle.length,tail.length],[19,60,20]);
  const body=draw=>{draw(back);draw(text);for (const piece of pieces)draw(piece);};
  const restored=()=>{
    assert.equal(renderer.renderBufferDirect,direct);
    assert.equal(back.material.depthFunc,T.LessEqualDepth);assert.equal(back.material.depthWrite,true);
    assert.equal(rows.shelfWrapper(back.material)?.fullCoverage,false);
    assert.ok(shells.every(m=>m.instanceMatrix===matrix&&m.instanceColor===color&&m.count===180));
  };
  const phases=[];
  const {keep,calls}=run(slots,{production:true,body,onDraw(cam,sc,g,m,obj,group){
    assert.equal(cam,camera);assert.equal(sc,scene);assert.equal(g,obj.geometry);
    assert.ok(m.depthTest);
    if (obj===back) {
      assert.equal(group,null);
      const solid=rows.shelfWrapper(m)?.fullCoverage;
      const phase=!m.colorWrite?'depth':solid?'solid':'equal';
      assert.equal(m===back.material,phase!=='depth');
      assert.equal(m.depthWrite,phase!=='equal');
      assert.equal(m.depthFunc,phase==='equal'?T.EqualDepth:T.LessEqualDepth);
      const expected=[head,head,middle,tail,tail][phases.length];
      assert.equal(obj.count,expected.length);
      for(const [i,id] of expected.entries()) {
        assert.deepEqual(obj.instanceMatrix.array.slice(i*16,i*16+16),matrix.array.slice(id*16,id*16+16));
        assert.deepEqual(obj.instanceColor.array.slice(i*3,i*3+3),color.array.slice(id*3,id*3+3));
      }
      phases.push(phase);
    } else {
      assert.equal(m,obj.material);assert.ok(m.colorWrite&&m.depthWrite);assert.equal(m.depthFunc,T.LessEqualDepth);
      const donor=obj===text||group.start>0?text:back;
      assert.equal(obj.instanceMatrix,donor.instanceMatrix);assert.equal(obj.instanceColor,donor.instanceColor);
      assert.equal(obj.count,donor.count);
      phases.push(obj===text?'text':group.start?'suffix':'prefix');
    }
  }});
  assert.deepEqual(phases,['depth','equal','solid','depth','equal','text','prefix','suffix','prefix','suffix','prefix','suffix']);
  assert.equal(rows.solidDraws,1);assert.equal(calls.length,6);assert.equal(parts.stats.shelfDetailDraws,3);
  assert.ok(keep.length<slots.length);
  assert.equal(parts.stats.shelfLetteringTriangles,5652*(slots.length-keep.length));
  assert.equal(parts.stats.shelfDetailTriangles,5932*(slots.length-keep.length));
  restored();
  for(const point of ['equal','solid','suffix']) {
    const failure=Error(`abort ${point}`);
    assert.throws(()=>run(slots,{production:true,body,onDraw(cam,sc,g,m,obj,group){
      if (point==='suffix'?group?.start:obj===back&&m===back.material&&
          (point==='solid'?rows.shelfWrapper(m).fullCoverage:m.depthFunc===T.EqualDepth)) throw failure;
    }}),error=>error===failure);
    restored();
  }
  assert.equal(run(slots,{production:true,body}).calls.length,6);assert.equal(rows.solidDraws,1);restored();
});

test('ARRAY detail: only independently covered suffixes borrow lettering; other passes and projected order stay intact', async t => {
  const { frame, run, parts, camera, scene, shells, text, back, pieces, normal, sets } = await detailFixture(t);
  let saved = 0, fractional = 0, swaps = 0;
  for (const [offset,prime] of [[.125,true],[.5,true],[.875,false]]) {
    const slots = frame(offset,20);
    let originalAO, activeAO;
    const ao = () => {
      let n = 0;
      renderAuxiliaryGeometry(scene,camera,shells,()=>{
        for (const o of shells) if (o.visible) n += o.count*Math.min(o.geometry.drawRange.count,o.geometry.index.count)/3;
      },sets);
      return n;
    };
    parts.shelfDetailsEnabled = false;
    assert.equal(run(slots,{body(draw){draw(back); for (const m of pieces) draw(m); originalAO=ao();}}).calls.length,0);
    parts.shelfDetailsEnabled = true;
    const {calls,keep}=run(slots,{prime,body(draw,only){
      draw(back);
      for (const m of shells) if (m!==back) draw(m);
      activeAO=ao();
      scene.overrideMaterial=normal;
      try { for (const m of pieces) draw(m,camera,normal); }
      finally { scene.overrideMaterial=null; }
      const witness=rayOracle(back,camera);
      for (const [j,m] of pieces.entries()) {
        const n=[2048,2816,1068][j]*3, g=m.geometry, first=g.index.count-n;
        const suffix=new T.Box3(), prefix=new T.Box3(), p=new T.Vector3();
        for(let id=0;id<g.index.count;id++) (id<first ? prefix : suffix).expandByPoint(p.fromBufferAttribute(g.attributes.position,g.index.getX(id)));
        const heads=slots.map((_,i)=>projectedBox(m,i,prefix,camera).points);
        for (const [i,slot] of slots.entries()) {
          const tail=projectedBox(m,i,suffix,camera);
          if (!only.slots.includes(slot)) {
            assert.equal(slots[i-1],slot-1); assert.notEqual(slot%20,0);
            assert.ok(witness(tail.corners,i-1));
            if (m.instanceColor.getX(i)<2) fractional++;
          } else for (let l=i+1;l<slots.length;l++) {
            assert.ok(separatePixels(tail.points,heads[l]),`${m.userData.surface} reordered ${i} / ${l}`); ++swaps;
          }
        }
      }
    },onDraw(cam,sc,g,m,o,group){
      if (!group) return;
      assert.equal(cam,camera); assert.equal(sc,scene); assert.equal(sc.overrideMaterial,null);
      assert.equal(o.material,m); assert.equal(g,o.geometry); assert.ok(pieces.includes(o));
      const source=group.start===0 ? back : text;
      assert.equal(o.instanceMatrix,source.instanceMatrix); assert.equal(o.instanceColor,source.instanceColor); assert.equal(o.count,source.count);
    }});
    assert.equal(calls.length,6); assert.equal(parts.stats.shelfDetailDraws,3); assert.equal(activeAO,originalAO);
    for (const [i,m] of pieces.entries()) {
      const a=calls[i*2],b=calls[i*2+1];
      assert.equal(a.obj,m); assert.equal(b.obj,m); assert.equal(a.count,slots.length); assert.equal(b.count,keep.length);
      assert.equal(a.group.start,0); assert.equal(a.group.count,b.group.start);
      assert.equal(b.group.start+b.group.count,m.geometry.index.count); assert.equal(b.group.count,[2048,2816,1068][i]*3);
    }
    assert.equal(parts.stats.shelfDetailTriangles,5932*(slots.length-keep.length));
    saved+=parts.stats.shelfDetailTriangles;
  }
  assert.ok(fractional>0 && swaps>0 && saved>900_000);
  t.diagnostic(`${saved} fewer colour triangles; ${fractional} mixed suffixes; ${swaps} disjoint projected pairs`);
});

test('ARRAY detail: unknown materials, absent depth writes, other cameras, mismatched rows and lifts keep the full draw', async t => {
  const { frame,run,back,text,parts,camera,renderer,main,other,pieces }=await detailFixture(t);
  const slots=frame(.5,20);
  assert.equal(run(slots).calls.length,6);
  const full=(options,reason)=>{
    assert.equal(run(slots,options).calls.length,0,reason);
    assert.equal(parts.stats.shelfDetailTriangles,0); assert.equal(parts.stats.shelfDetailDraws,0);
  };
  full({override:false},'unpacked donor');
  full({body(draw){draw(pieces[0]); draw(back);}},'panel not yet drawn');
  full({body(draw,only,setTarget){draw(back);setTarget(other);draw(pieces[0]);}},'other framebuffer');
  full({body(draw){draw(back);draw(pieces[0],camera.clone());}},'other camera');
  full({prime:false,body(draw){
    back.material.depthWrite=false;back.material.depthFunc=T.EqualDepth;
    try { draw(back); draw(pieces[0]); }
    finally { back.material.depthWrite=true;back.material.depthFunc=T.LessEqualDepth; }
  }},'EqualDepth without prime');
  for (const [object,key,value] of [[renderer.xr,'enabled',true],[main,'samples',0],[main.viewport,'w',100],
    [pieces[0].material,'transmission',.001],[pieces[1].material,'opacity',.99],[pieces[1].material,'onBeforeCompile',()=>{}],
    [pieces[1].material,'alphaTest',.01],[pieces[2],'castShadow',true],[pieces[0].geometry.drawRange,'count',6]]) {
    const old=object[key]; object[key]=value;
    try { full({},key); } finally { object[key]=old; }
  }
  const mismatch=(get,component,value)=>({packed(){
    const arr=get().array,original=arr[component];arr[component]=value;return ()=>{arr[component]=original;};
  }});
  full(mismatch(()=>text.instanceColor,1,1.333),'different packed tint');
  full(mismatch(()=>text.instanceMatrix,0,.9),'different donor transform');
  full(mismatch(()=>back.instanceMatrix,16*3+5,.97),'tilted panel');
  const row=slots.find(id=>id%20===1 && back.instanceColor.getX(id)===2);
  const pose=new T.Matrix4(); back.getMatrixAt(row,pose);pose.elements[13]-=.85;back.setMatrixAt(row,pose);
  const result=run(slots);
  assert.ok(!result.keep.includes(row),'lettering is still covered');
  assert.equal(result.calls.length,0,'the lower screw is not');
  frame(.5,20);
  back.getMatrixAt(40,pose);back.setMatrixAt(60,pose);
  full({},'exception tail overlaps a later prefix');
});

test('ARRAY detail: abort inside the borrowed suffix restores the compact and logical row buffers',async t=>{
  const { frame,run,parts,shells,matrix,color,back,text }=await detailFixture(t),slots=frame(.5,20);
  assert.throws(()=>run(slots,{onDraw(cam,sc,g,m,obj,group){
    if (!group?.start) return;
    assert.equal(obj.instanceMatrix,text.instanceMatrix); assert.equal(obj.instanceColor,text.instanceColor);
    assert.ok(obj.count<back.count);throw Error('abort shortened draw');
  }}),/abort shortened draw/);
  assert.ok(shells.every(m=>m.instanceMatrix===matrix && m.instanceColor===color && m.count===180));
  assert.equal(run(slots).calls.length,6); assert.equal(parts.stats.shelfDetailDraws,3);
});

// Capture r183's instance-major streams, not just their aggregate count. A
// rising copy in the middle of the pool prevents the old all-or-nothing cut.
async function matrixDetailFixture(t) {
  const k = await fixture(t, 'rhine');
  const { f, scene, rows, parts, shells, back } = k, camera = f.matrix.camera;
  const sets = new AuxiliaryTriangleSets(), normal = new T.MeshNormalMaterial({ blending: T.NoBlending });
  rows.patchAuxiliary(normal, true, false);
  const main = new T.WebGLRenderTarget(3840,2160,{ type:T.HalfFloatType, samples:4 }), ao = main.clone();
  ao.samples = 0;
  t.after(() => { sets.dispose(); normal.dispose(); main.dispose(); ao.dispose(); });
  const [ring,highlight,screw,rim] = ['Case_Engraving','Case_Engraving_Highlight','Titanium_Fasteners','Optical_Edges']
    .map(s => shells.find(m => m.userData.surface === s));
  function lift(row, amount) {
    for (const s of f.samples) {
      s.matrix.copy(s.restMatrix);
      if (s.cell.lane === f.matrix.selected.lane && s.cell.row === f.matrix.selected.row + row) s.matrix.elements[13] += amount;
    }
    k.place();
  }
  lift(-1,2.1);
  let target, record;
  const direct = (...args) => record(...args);
  const renderer = { capabilities:{ precision:'highp' }, shadowMap:{ type:T.PCFShadowMap }, xr:{ enabled:false },
    toneMapping:T.ACESFilmicToneMapping,
    getRenderTarget:()=>target, renderBufferDirect:direct };
  function run({ enabled = true, noBack = false, anotherTarget = false, cameraForDraw = camera, edit, duringAO, onDraw } = {}) {
    const commands = [];
    parts.matrixDetailsEnabled = enabled;
    let oracle;
    record = (cam,sc,g,m,obj,group) => {
      onDraw?.(cam,sc,g,m,obj,group);
      const start = Math.max(g.drawRange.start,group?.start??0);
      const end = Math.min(g.index.count,g.drawRange.start+g.drawRange.count,group?group.start+group.count:Infinity);
      const phase = m === normal ? 'normal' : m.side === T.BackSide ? 'transmission' : 'main';
      commands.push({ obj, phase, start, grouped: !!group, geometry:g, count:obj.count,
        ids:g.index.array.slice(start,end), matrices:obj.instanceMatrix.array.slice(0,obj.count*16),
        colors:obj.instanceColor.array.slice(0,obj.count*3) });
    };
    const send = m => renderer.renderBufferDirect(cameraForDraw,scene,m.geometry,scene.overrideMaterial??m.material,m,null);
    k.render(true,()=>{
      const initial = shells.map(m=>[m.geometry,m.instanceMatrix,m.instanceColor,m.count]);
      const undo = edit?.();
      try {
        parts.renderPacked(()=>{
          oracle = rayOracle(back,camera);
          target = main;
          // Like WebGLRenderer r183 renderTransmissionPass: neither borrowed
          // state is restored by Three if a direct draw propagates an error.
          const tone=renderer.toneMapping;
          renderer.toneMapping=T.NoToneMapping;
          if (!noBack) send(back);
          if (anotherTarget) target = ao;
          send(ring); send(highlight); send(screw);
          assert.equal(rim.material.side,T.DoubleSide);
          rim.material.side=T.BackSide;rim.material.needsUpdate=true;
          send(rim);
          rim.material.side=T.DoubleSide;rim.material.needsUpdate=true;
          renderer.toneMapping=tone;
          send(rim);
          target = ao;
          renderAuxiliaryGeometry(scene,camera,shells,()=>{
            scene.overrideMaterial=normal;
            const restore = duringAO?.();
            try {
              if (!noBack) send(back);
              if (anotherTarget) target = main;
              for (const m of [ring,highlight,screw,rim]) send(m);
            } finally { restore?.(); scene.overrideMaterial=null; }
          },sets);
        },renderer);
      } finally {
        undo?.(); assert.equal(renderer.renderBufferDirect,direct);
        for (const [i,m] of shells.entries()) {
          const [g,matrix,color,count] = initial[i];
          assert.equal(m.geometry,g); assert.equal(m.instanceMatrix,matrix); assert.equal(m.instanceColor,color); assert.equal(m.count,count);
        }
      }
    });
    return { commands, oracle, ...parts.stats };
  }
  return { ...k, ring, highlight, screw, rim, normal, main, ao, camera, renderer, lift, run };
}

test('MATRIX ordered detail: exact instance and index prefixes in colour, both glass passes and mapped normal proxies', async t=>{
  const { run, camera, lift, rim, shells } = await matrixDetailFixture(t);
  let total=0,aux=0,pairs=0;
  for (const [r,h] of [[-1,2.1],[2,2.6],[-2,1.45]]) {
    lift(r,h);
    const base=run({enabled:false}), actual=run();
    let next=0,primary=0,ambient=0;
    for (const ref of base.commands) {
      const head=actual.commands[next++];
      assert.equal(head.obj,ref.obj); assert.equal(head.phase,ref.phase); assert.equal(head.geometry,ref.geometry);
      assert.equal(head.grouped,false); assert.equal(head.start,ref.start); assert.deepEqual(head.ids,ref.ids);
      assert.deepEqual(head.matrices,ref.matrices.slice(0,head.count*16));
      assert.deepEqual(head.colors,ref.colors.slice(0,head.count*3));
      if (head.count===ref.count) continue;
      const rest=actual.commands[next++];
      assert.equal(rest.obj,ref.obj);assert.equal(rest.phase,ref.phase);assert.equal(rest.geometry,ref.geometry);
      assert.ok(rest.grouped && rest.count>=24 && rest.ids.length<ref.ids.length);
      assert.equal(rest.start,ref.start);assert.deepEqual(rest.ids,ref.ids.slice(0,rest.ids.length));
      assert.deepEqual(rest.matrices,ref.matrices.slice(head.count*16));
      assert.deepEqual(rest.colors,ref.colors.slice(head.count*3));
      const saved=(ref.ids.length-rest.ids.length)*rest.count/3;
      if (ref.phase==='normal') { ambient+=saved; continue; }
      primary+=saved;
      if (ref.phase==='transmission') assert.equal(ref.obj,rim);
      const omitted = new T.Box3(), v = new T.Vector3();
      for (const id of ref.ids.slice(rest.ids.length)) omitted.expandByPoint(v.fromBufferAttribute(ref.geometry.attributes.position,id));
      const { min,max }=omitted;
      for (let i=0;i<rest.count;i++) {
        const pose = new T.Matrix4().fromArray(rest.matrices,i*16);
        const corners = (a,b)=>Array.from({length:8},(_,j)=>new T.Vector3(j&1?max.x:min.x,j&2?b:a,j&4?max.z:min.z).applyMatrix4(pose));
        const all=corners(min.y,max.y), ndc=all.map(x=>x.clone().project(camera));
        if (['x','y','z'].some(axis=>ndc.every(p=>p[axis]>1)||ndc.every(p=>p[axis]<-1))) continue;
        pairs++;
        if (actual.oracle(all)) continue;
        assert.equal(ref.obj,rim,'only the optical print may use more than one panel');
        const y1=(min.y*2+max.y)/3,y2=(min.y+max.y*2)/3;
        for(const [a,b] of [[min.y,y1],[y1,y2],[y2,max.y]])assert.ok(actual.oracle(corners(a,b)));
      }
    }
    assert.equal(next,actual.commands.length);
    assert.equal(primary,actual.matrixDetailTriangles);assert.equal(ambient,actual.matrixAuxiliaryTriangles);
    assert.equal(actual.commands.length-base.commands.length,actual.matrixDetailDraws);
    assert.ok(actual.commands.some(c=>c.grouped && c.phase==='normal' && c.start>0),'non-zero AO cone offset');
    assert.equal(actual.commands.filter(c=>c.obj===rim && c.grouped).length,h>2?3:0);
    total+=primary;aux+=ambient;
  }
  assert.ok(total>2_000_000 && aux>1_300_000 && pairs>100);
  assert.ok(shells.every(m=>!m.geometry.hasAttribute('__musicMatrixDetailRows')),'only the private clone owns the offset VBO');
  t.diagnostic(`${pairs} in-view groups verified by world-space rays; ${total} fewer colour and ${aux} fewer normal triangles`);
});

test('MATRIX ordered detail: missing or mismatched depth, untrusted clips, non-neutral data and stale AO mappings fall back',async t=>{
  const { run,parts,camera,renderer,back,ring,rim,normal }=await matrixDetailFixture(t);
  const full=options=>assert.ok(run(options).commands.every(c=>!c.grouped));
  assert.equal(run().matrixDetailDraws,9);
  full({noBack:true}); full({anotherTarget:true}); full({cameraForDraw:camera.clone()});
  for (const [obj,key,value] of [[renderer.xr,'enabled',true],[renderer.shadowMap,'type',T.VSMShadowMap],
    [renderer,'clippingPlanes',[new T.Plane()]],[back.material,'alphaTest',.3],[back.material,'depthWrite',false]]) {
    const prior=obj[key];obj[key]=value;try { full(); } finally { obj[key]=prior; }
  }
  const excluded=(obj,options)=>assert.ok(run(options).commands.every(c=>c.obj!==obj||!c.grouped));
  parts.matrixOpticalDetailsEnabled=false;excluded(rim);parts.matrixOpticalDetailsEnabled=true;
  for(const [obj,key,value] of [[ring,'castShadow',true],[ring.material,'onBeforeCompile',()=>{}],[ring.material,'transparent',true]]) {
    const prior=obj[key];obj[key]=value;try { excluded(ring); } finally {obj[key]=prior;}
  }
  excluded(ring,{edit(){const old=ring.instanceColor, c=ring.instanceColor=old.clone();c.setX(0,1.5);return ()=>{ring.instanceColor=old;};}});
  parts.matrixAuxiliaryDetailsEnabled=false;assert.equal(run().matrixAuxiliaryTriangles,0);parts.matrixAuxiliaryDetailsEnabled=true;
  normal.wireframe=true;assert.equal(run().matrixAuxiliaryTriangles,0);normal.wireframe=false;
  const changed=run({duringAO(){
    const g=ring.geometry, ix=g.index, first=g.drawRange.start;
    const original=ix.getX(first);ix.setX(first,65530);ix.needsUpdate=true;
    return ()=>{ix.setX(first,original);ix.needsUpdate=true;};
  }});
  assert.ok(changed.commands.every(c=>c.phase!=='normal'||c.obj!==ring||!c.grouped));
  assert.equal(run().matrixDetailDraws,9,'versioned recovery');
});

test('MATRIX ordered detail: an interrupted second group restores both passes and logical buffers',async t=>{
  const {run,rim,normal,shells,matrix,color,renderer}=await matrixDetailFixture(t);
  // The two filtered GLB surfaces start with explicit finite ranges.
  const initial=shells.map(m=>({geometry:m.geometry,range:{...m.geometry.drawRange},count:m.count}));
  for(const where of ['main','back','final','normal']) {
    const version=rim.material.version, failure=Error(`interrupt ${where}`);
    assert.throws(()=>run({onDraw(cam,sc,g,m,o,group){
      if (!group) return;
      const stage=m===normal?'normal':m.side===T.BackSide?'back':o===rim?'final':'main';
      if (where!==stage) return;
      assert.equal(renderer.toneMapping,stage==='main'||stage==='back'?T.NoToneMapping:T.ACESFilmicToneMapping);
      throw failure;
    }}),error=>error===failure);
    assert.equal(rim.material.side,T.DoubleSide);
    assert.equal(rim.material.version,version+(where==='main'?0:2),'one invalidation per real side change');
    assert.equal(renderer.toneMapping,T.ACESFilmicToneMapping);
    for(const [i,m] of shells.entries()) {
      assert.equal(m.instanceColor,color);assert.equal(m.instanceMatrix,matrix);
      assert.equal(m.geometry,initial[i].geometry);assert.equal(m.count,initial[i].count);
      assert.deepEqual(m.geometry.drawRange,initial[i].range);
    }
  }
  const version=rim.material.version;
  assert.equal(run().matrixDetailDraws,9);
  assert.equal(rim.material.version,version+2,'successful transmission owns its own restoration');
  assert.equal(renderer.toneMapping,T.ACESFilmicToneMapping);
});

test('MATRIX ordered detail: an unrelated renderer failure is not a borrowed group',async t=>{
  const {run,renderer,back,rim}=await matrixDetailFixture(t);
  const version=rim.material.version;
  assert.throws(()=>run({onDraw(cam,scene,g,m,obj){
    if(obj===back)throw Error('independent draw failed');
  }}),/independent draw failed/);
  assert.equal(renderer.toneMapping,T.NoToneMapping);
  assert.equal(rim.material.version,version);
});
