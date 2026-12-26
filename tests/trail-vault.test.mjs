import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createTrailVault } from '../src/trail-vault.ts';

// Inspect the actual Three scene submitted to the stage, not a second layout
// model. Only the canvas and WebGL submission are stubbed in this Node test.
function fixture(t) {
  const labels = [];
  const canvas = { getContext: () => ({
    fillRect() {}, fillText(text) { labels.push(text); },
    measureText(text) { return { width: text.length * 115 }; },
  }) };
  const original = globalThis.document;
  globalThis.document = { createElement(tag) { assert.equal(tag, 'canvas'); return canvas; } };
  const machine = createTrailVault();
  t.after(() => {
    machine.dispose();
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  const covers = Array.from({ length: 32 }, () => {
    const texture = new THREE.Texture({ width: 512, height: 512 });
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  });
  const view = {};
  const renderer = Object.freeze({ render(scene, camera) {
    scene.updateMatrixWorld(true);
    view.scene = scene;
    view.camera = camera;
  } });
  const frame = (ordinal = 8, props = {}) => machine.render(renderer, {
    width: 965, height: 475, shift: 0, dt: 1 / 60, time: 0,
    fusion: false, night: false, reduced: false, contact: true, total: covers.length,
    slots: Array.from({ length: 11 }, (_, i) => {
      const offset = i - 5, n = ordinal + offset;
      return { offset, ordinal: n, key: `record:${n}`, texture: covers[n - 1] };
    }), ...props,
  });
  const positives = () => view.scene.children.filter(m => m.visible && m.name === 'Positive');
  const hit = (mesh, u = 0, v = 0) => {
    const p = new THREE.Vector3(u, v, 0).applyMatrix4(mesh.matrixWorld).project(view.camera);
    return machine.pick((p.x + 1) / 2, (1 - p.y) / 2);
  };
  return { frame, view, machine, labels, covers, positives, hit };
}

test('real film gates stay framed and unobscured in vault, fusion and narrow crops', t => {
  const { frame, view, machine, labels, covers, positives, hit } = fixture(t);
  assert.equal(machine.pick(0.5, 0.5), null);
  for (const [width, height, fusion, count] of [
    [965, 475, false, 7], [1170, 621, false, 7], [690, 475, true, 5],
    [840, 621, true, 5], [300, 540, false, 3], [92, 530, true, 3],
  ]) {
    assert.equal(frame(8, { width, height, fusion }), false);
    assert.equal(positives().length, count);
    const hero = view.scene.getObjectByName('Enlargement');
    assert.equal(hero.material.map, covers[7]);
    assert.equal(labels.at(-1), '08');
    const surfaces = [];
    let draws = 0;
    const v = new THREE.Vector3();
    view.scene.traverseVisible(mesh => {
      if (!mesh.isMesh) return;
      draws += Array.isArray(mesh.material) ? mesh.geometry.groups.length : 1;
      if (mesh.name === 'Footprint') return;
      surfaces.push(mesh);
      const positions = mesh.geometry.attributes.position;
      for (let i = 0; i < positions.count; i++) {
        v.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld).project(view.camera);
        if (!(Math.abs(v.x) < 1 && Math.abs(v.y) < 1 && Math.abs(v.z) < 1)) {
          assert.fail(`${width}x${height} clipped ${mesh.name} at ${v.toArray()}`);
        }
      }
    });
    assert.ok(draws <= 16, `expected batched geometry, got ${draws} draws`);
    const ray = new THREE.Raycaster();
    for (const mesh of [hero, ...positives()]) {
      const offset = mesh.userData.offset;
      assert.equal(mesh.material.map, covers[7 + offset]);
      assert.equal(mesh.material.toneMapped, false);
      assert.equal(mesh.material.color.getHex(), 0xffffff);
      for (const [u, w] of [[0, 0], [-.499, -.499], [.499, -.499], [-.499, .499], [.499, .499]]) {
        assert.equal(hit(mesh, u, w), offset);
        const sample = new THREE.Vector3(u, w, 0).applyMatrix4(mesh.matrixWorld);
        ray.setFromCamera(sample.clone().project(view.camera), view.camera);
        // PlaneGeometry's exact centre lies on a shared triangle edge. A
        // floating-point tie can miss both triangles, so test the whole ray
        // from the eye up to the known surface, against every other part.
        assert.ok(ray.ray.distanceToPoint(sample) < 1e-9);
        assert.ok(ray.ray.direction.z < 0);
        ray.far = view.camera.position.distanceTo(sample);
        const blocker = ray.intersectObjects(surfaces, false).find(h => h.object !== mesh);
        assert.ok(!blocker, `${mesh.name} ${offset} hidden by ${blocker?.object.name} at ${u},${w}`);
      }
    }
    assert.equal(machine.pick(0.01, 0.99), null);
    assert.equal(machine.pick(1.01, 0.42), null);
  }
});

test('contact settings switch the reader footprint without rebuilding the machine', t => {
  const {frame,view} = fixture(t);
  frame();
  const feet = view.scene.getObjectByName('Footprint');
  assert.equal(feet.visible,true);
  frame(8, {contact:false});
  assert.equal(view.scene.getObjectByName('Footprint'),feet);
  assert.equal(feet.visible,false);
  frame(9, {contact:true,night:true});
  assert.equal(feet.visible,true);
});

test('regauging in motion preserves identity and returns from the current mechanical pose', t => {
  const { frame, view, covers, positives, hit } = fixture(t);
  const plate = () => view.scene.getObjectByName('Enlargement');
  const position = () => positives().find(m => m.material.map === covers[7]);
  const jaw = () => view.scene.getObjectByName('Gate shoe').position.x;
  const wheel = () => view.scene.getObjectByName('Capstan').rotation.z;
  frame();
  const angle = wheel();
  assert.equal(frame(9, { shift: 1, dt: 10 }), true);
  assert.equal(position().position.x, 0);
  assert.equal(hit(position()), -1);
  assert.equal(plate().material.map, covers[8]);
  frame(9, { dt: 0.044 });
  const x = position().position.x, lifted = jaw(), turned = wheel();
  assert.ok(x < 0 && lifted < 0 && turned > angle);
  assert.equal(frame(8, { shift: -1 }), true);
  assert.ok(Math.abs(position().position.x - x) < 1e-9);
  assert.equal(jaw(), lifted);
  assert.equal(wheel(), turned);
  assert.equal(hit(position()), 0);
  assert.equal(plate().material.map, covers[7]);
  assert.equal(frame(8, { dt: 0.14 }), false);
  assert.equal(position().position.x, 0);
  assert.equal(Math.abs(jaw()), 0);
  assert.equal(wheel(), angle);
  frame(10, { shift: 2 });
  frame(11, { shift: 1 });
  assert.equal(frame(12, { shift: 1, reduced: true }), false);
  assert.equal(plate().material.map, covers[11]);
  assert.equal(hit(positives().find(m => m.position.x === 0)), 0);
  frame(13, { shift: 1 });
  assert.equal(frame(20), false); // unrelated shelf change, no residual feed
  assert.equal(plate().material.map, covers[19]);
});

test('async covers fit without tint or mutation; empty and disposed readers are inert', t => {
  const { frame, view, machine, labels, positives, hit, covers } = fixture(t);
  const texture = covers[4];
  texture.image = { width: 300, height: 600 };
  const version = texture.version;
  let borrowedDisposals = 0;
  texture.addEventListener('dispose', () => borrowedDisposals++);
  const slot = { ordinal: 5, offset: 0, key: 'fifth', texture: null };
  frame(5, { slots: [slot] });
  const { scene } = view;
  const hero = scene.getObjectByName('Enlargement');
  const shadow = scene.getObjectByProperty('castShadow', true).shadow;
  shadow.map = new THREE.WebGLRenderTarget(1, 1);
  const owned = new Set([shadow.map]);
  scene.traverse(mesh => {
    if (!mesh.isMesh) return;
    owned.add(mesh.geometry);
    for (const mat of [mesh.material].flat()) {
      owned.add(mat);
      if (mat.map) owned.add(mat.map);
    }
  });
  const freed = new Map();
  for (const item of owned) item.addEventListener('dispose', () => freed.set(item, (freed.get(item) ?? 0) + 1));
  const casting = scene.getObjectByName('Vault casting');
  const paint = casting.geometry.attributes.color;
  const day = paint.getX(0);
  assert.equal(frame(5, { slots: [{ ...slot, texture }], night: true }), false);
  assert.notEqual(paint.getX(0), day);
  assert.equal(positives().length, 1);
  assert.equal(hero.material.map, texture);
  assert.equal(hero.material.color.getHex(), 0xffffff);
  assert.equal(hero.scale.x / hero.scale.y, 0.5);
  assert.equal(labels.at(-1), '05');
  assert.equal(hit(hero), 0);
  frame(5, { width: 0 });
  assert.equal(hit(hero), null);
  assert.equal(frame(5, { slots: [], total: 0 }), false);
  assert.equal(hit(hero), null);
  assert.equal(positives().length, 0);
  machine.dispose(); machine.dispose();
  assert.equal(machine.pick(0.5, 0.5), null);
  assert.equal(frame(), false);
  assert.equal(freed.size, owned.size);
  assert.ok([...freed.values()].every(n => n === 1));
  assert.equal(texture.version, version);
  assert.equal(texture.flipY, true);
  assert.equal(texture.colorSpace, THREE.SRGBColorSpace);
  assert.equal(borrowedDisposals, 0);
});
