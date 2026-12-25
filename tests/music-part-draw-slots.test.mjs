import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { MusicAffineBox3, setAffineBounds } from '../src/music-affine-box.ts';
import { MusicPartDrawSlots } from '../src/music-part-draw-slots.ts';

test('affine pool offsets match all eight Three corners, including reflections, shear and zero scale', () => {
  const local = new T.Box3(new T.Vector3(-2.27, .175, -.17), new T.Vector3(2.21, 3.6, .22));
  const out = new MusicAffineBox3(), buffer = new Float32Array(16 * 41), m = new T.Matrix4();
  for (let i = 1; i <= 40; i++) {
    m.makeRotationFromEuler(new T.Euler(.013 * i, i * .3, -.1 * i))
      .scale(new T.Vector3(i % 3 - 1, .01 * i, 1.2)).setPosition(i * .113, 4 - i / 10, -2.17 - i * .62);
    m.elements[4] += .125;
    m.toArray(buffer, i * 16);
    m.fromArray(buffer, i * 16);
    const expected = local.clone().applyMatrix4(m);
    assert.ok(setAffineBounds(out, local, buffer, i * 16) && out.equals(expected));
    assert.ok(out.copy(local).applyMatrix4(m).equals(expected));
  }
  const saved = out.clone();
  for (const [component, value] of [[3, .005], [15, 0], [12, Infinity], [10, NaN]]) {
    m.identity().toArray(buffer, 16);
    buffer[16 + component] = value;
    assert.equal(setAffineBounds(out, local, buffer, 16), false);
    assert.ok(out.equals(saved));
  }
});

test('live matrices, exact edge padding and general/custom paths stay conservative', t => {
  const parts = new MusicPartDrawSlots(), m = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshStandardMaterial(), 5);
  t.after(() => { parts.dispose(); m.dispose(); m.material.dispose(); m.geometry.dispose(); });
  const frustum = new T.Frustum().setFromProjectionMatrix(new T.Matrix4());
  const slots = [2, 3, 0, 1, 4];
  const get = () => { parts.beginFrame([m], slots, frustum); return parts.forMesh(m); };
  [1.539, 1.541, 0, 4, -1.55].forEach((x, i) => m.setMatrixAt(i, new T.Matrix4().makeTranslation(x, 0, 0)));
  assert.deepEqual(get(), [2, 0]);
  m.instanceMatrix.array[3 * 16 + 12] = .25; // no intervening upload or version bump
  assert.deepEqual(get(), [2, 3, 0]);
  m.matrixWorld.makeTranslation(.2, 0, 0);
  assert.deepEqual(get(), [2, 3, 4]);
  m.matrixWorld.identity();
  m.getMatrixAt = (id, target) => target.makeTranslation(id === 1 ? 0 : 10, 0, 0);
  assert.deepEqual(get(), [1]);
  delete m.getMatrixAt;
  m.instanceMatrix.array[1 * 16 + 15] = 2;
  assert.deepEqual(get(), [2, 3, 0, 1]);
  m.instanceMatrix.array[1 * 16 + 15] = 1;
  m.instanceMatrix.array[12] = NaN;
  assert.deepEqual(get(), slots);
  m.instanceMatrix.array[12] = 8;
  m.material.displacementMap = new T.Texture();
  assert.deepEqual(get(), slots);
  m.material.displacementMap.dispose(); m.material.displacementMap = null;
  m.material.onBeforeCompile = () => {};
  assert.deepEqual(get(), slots);
});
