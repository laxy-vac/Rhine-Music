import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { MusicInstanceDrawList } from '../src/music-instance-draw-list.ts';

function fixture(t) {
  const list = new MusicInstanceDrawList(), geometry = new T.BoxGeometry(), material = new T.MeshBasicMaterial();
  const a = new T.InstancedMesh(geometry, material, 4), b = new T.InstancedMesh(geometry, material, 4);
  for (let i = 0; i < 4; i++) {
    a.setMatrixAt(i, new T.Matrix4().makeTranslation(10 + i, 0, 0));
    a.setColorAt(i, new T.Color(i, 1, 1));
  }
  b.instanceMatrix = a.instanceMatrix; b.instanceColor = a.instanceColor;
  const tile = new T.InstancedBufferAttribute(new Uint16Array([6, 7, 8, 9]), 1);
  geometry.setAttribute('tile', tile);
  t.after(() => { list.dispose(); a.dispose(); b.dispose(); geometry.dispose(); material.dispose(); });
  return { a, b, geometry, list, tile, source: a.instanceMatrix };
}

test('prefix, invalid, duplicate and mutable callback orders never alias different compact data', t => {
  const { a, b, list, geometry, source } = fixture(t);
  for (const [slots, count] of [[[],0], [[0,1],2], [[0,1,2,3],4], [[2,-1],4], [[4],4], [[.1],4], [[0,0,0,0,0],4]]) {
    list.render([a], slots, () => {
      assert.equal(a.count, count); assert.equal(a.geometry, geometry); assert.equal(a.instanceMatrix, source);
    });
    assert.equal(a.count, 4);
  }
  let calls = 0;
  const scratch = [0,1,2,3];
  const order = m => { calls++; scratch.splice(0, 4, ...(m === a ? [3,2,0,1] : [2,3,0,1])); return scratch; };
  assert.throws(() => list.render([a, b, a], order, () => {
    assert.equal(calls, 2); assert.notEqual(a.instanceMatrix, b.instanceMatrix);
    assert.equal(a.instanceMatrix.array[12], 13); assert.equal(b.instanceColor.getX(0), 2);
    assert.deepEqual(Array.from(b.geometry.attributes.tile.array), [8,9,6,7]);
    throw Error('cancel');
  }), /cancel/);
  for (const m of [a,b]) { assert.equal(m.instanceMatrix, source); assert.equal(m.geometry, geometry); }
  list.render([a,b], [3,1], () => {
    assert.equal(a.instanceMatrix, b.instanceMatrix); assert.equal(a.instanceColor, b.instanceColor);
  });
});

test('unchanged packed values skip writes; unconsumed dirty tails survive shrinking and signed zero', t => {
  const { a, list, source } = fixture(t);
  let packed;
  list.render([a], [3,1,2], () => { packed = a.instanceMatrix; packed.clearUpdateRanges(); });
  const version = packed.version;
  list.render([a], [3,1,2], () => assert.equal(packed.version, version));
  source.array[2 * 16 + 12] = 99;
  list.render([a], [3,1,2], () => assert.deepEqual(packed.updateRanges, [{ start:44, count:1 }]));
  source.array[3 * 16 + 1] = -0;
  list.render([a], [3], () => {
    assert.ok(Object.is(packed.array[1], -0));
    assert.deepEqual(packed.updateRanges, [{ start:1, count:44 }]);
  });
  list.render([a], [3,1,2], () => assert.equal(packed.array[44], 99));
});
