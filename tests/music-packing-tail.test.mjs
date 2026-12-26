import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { MusicInstanceDrawList, isPackedDraw } from '../src/music-instance-draw-list.ts';
import { MusicInstanceShadows } from '../src/music-instance-shadows.ts';
import { MusicReturnDraws } from '../src/music-return-draws.ts';
import { MusicArrayAppearance } from '../src/music-array-appearance.ts';
import { applyCaseMaterials, registerShellLighting, setCaseAlbumOcclusion } from '../src/case-materials.ts';
import { defaultCaseSettings } from '../src/case-settings.ts';
import { shadingOnly } from '../src/music-transmission-reuse.ts';

function mesh(t, x = 0) {
  const pool = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshPhysicalMaterial(), 6);
  for (let i = 0; i < pool.count; i++) {
    pool.setMatrixAt(i, new T.Matrix4().makeTranslation(x + i, i, -i));
    pool.setColorAt(i, new T.Color(x + i, 1, 1));
  }
  t.after(() => { pool.dispose(); pool.geometry.dispose(); pool.material.dispose(); });
  return pool;
}

test('shared and independent sources retain their own first eligible callback order, through abort and retry', t => {
  const list = new MusicInstanceDrawList(); t.after(() => list.dispose());
  const pools = Array.from({ length: 7 }, (_, i) => mesh(t, i * 10));
  const [a, b, c, d, otherOrder, ownColor, subset] = pools;
  for (const [from, to] of [[a, c], [b, d], [b, otherOrder], [a, subset]]) {
    to.instanceMatrix = from.instanceMatrix; to.instanceColor = from.instanceColor;
  }
  ownColor.instanceMatrix = a.instanceMatrix;
  d.previousInstanceMatrix = b.instanceMatrix.clone();
  const source = pools.map(m => [m.geometry, m.instanceMatrix, m.instanceColor, m.previousInstanceMatrix]);
  const restore = () => pools.forEach((m, i) => {
    assert.equal(m.count, 6); assert.equal(m.geometry, source[i][0]);
    assert.equal(m.instanceMatrix, source[i][1]); assert.equal(m.instanceColor, source[i][2]);
    assert.equal(m.previousInstanceMatrix, source[i][3]);
  });
  const scratch = [], order = [subset, a, b, c, d, otherOrder, ownColor, a];
  for (let frame = 0; frame < 16; frame++) {
    const slots = frame % 2 ? [5, 4, 2, 3] : [2, 0];
    const calls = [];
    const pick = m => {
      calls.push(m);
      if (frame === 3 && m === c) throw Error('interrupted selection');
      scratch.length = 0; scratch.push(...slots);
      if (m === otherOrder) scratch.reverse();
      return scratch;
    };
    const run = () => list.render(order, pick, () => {
      assert.deepEqual(calls, [a, b, c, d, otherOrder, ownColor]);
      assert.equal(a.instanceMatrix, c.instanceMatrix); assert.equal(b.instanceMatrix, d.instanceMatrix);
      assert.notEqual(a.instanceMatrix, subset.instanceMatrix); assert.notEqual(d.instanceMatrix, otherOrder.instanceMatrix);
      assert.equal(a.instanceMatrix, ownColor.instanceMatrix); assert.notEqual(a.instanceColor, ownColor.instanceColor);
      assert.equal(ownColor.instanceColor.getX(0), 50 + slots[0]);
      assert.equal(otherOrder.instanceMatrix.array[12], 10 + slots.at(-1));
      assert.equal(d.previousInstanceMatrix.array[12], 10 + slots[0]);
      assert.equal(subset.instanceMatrix.array[12], 4);
      const bound = a.instanceMatrix;
      list.render([a], [1], () => { assert.equal(a.instanceMatrix, bound); assert.equal(a.count, slots.length); });
      if (frame === 7) throw Error('interrupted draw');
    }, undefined, { mesh: subset, slots: [4, 1] });
    if (frame === 3 || frame === 7) assert.throws(run, /interrupted/); else run();
    restore();
  }
});

test('reuse tracks in-place membership, hidden and prefix changes, unsupported rows and disposal', t => {
  const list = new MusicInstanceDrawList(), a = mesh(t), b = mesh(t), c = mesh(t);
  t.after(() => list.dispose());
  const input = [a, a, b], seen = [], source = a.geometry;
  let released = 0;
  list.render(input, m => {
    seen.push(m);
    input[0] = input[1] = c; // this draw still uses the original snapshot
    return [5, 1];
  }, () => {
    assert.ok(isPackedDraw(a.geometry, source));
    a.geometry.addEventListener('dispose', () => released++);
  });
  assert.deepEqual(seen, [a, b]);
  list.enabled = false;
  list.render(input, () => assert.fail('disabled packer'), () => assert.equal(released, 1));
  list.enabled = true;
  b.visible = false;
  list.render(input, [0, 1], () => { assert.equal(c.count, 2); assert.equal(b.count, 6); });
  b.visible = true;
  const attr = new T.InstancedBufferAttribute(new Float32Array(6), 1, false, 2);
  c.geometry.setAttribute('unsupported', attr);
  list.render(input, [4, 0], () => { assert.equal(c.count, 6); assert.equal(b.count, 2); });
  c.geometry.deleteAttribute('unsupported');
  const matrix = c.instanceMatrix;
  for (let i = 0; i < 3; i++) {
    matrix.array = matrix.array.slice(); matrix.array[4 * 16 + 12] = 24 + i;
    list.render(input.slice(), [4, 0], () => assert.equal(c.instanceMatrix.array[12], 24 + i));
    assert.equal(c.instanceMatrix, matrix);
  }
  list.dispose();
  list.render(input, [3, 0], () => assert.equal(c.count, 2));
});

test('MATRIX returns remain private and restore the independent light list on a shadow failure', t => {
  const list = new MusicInstanceDrawList(), shadows = new MusicInstanceShadows();
  const scene = new T.Scene(), pool = mesh(t), sibling = mesh(t), group = new T.Group();
  sibling.instanceMatrix = pool.instanceMatrix;
  pool.castShadow = true;
  const part = new T.Mesh(pool.geometry, pool.material.clone());
  const rows = new MusicArrayAppearance(new T.Color()), lighting = {};
  t.after(() => { shadows.dispose(); list.dispose(); rows.dispose(); part.material.dispose(); });
  for (const m of [part, pool]) {
    m.userData = { caseRhineOptics: true, casePart: 'cover', surface: 'Frosted_Polymer' };
    m.material.onBeforeCompile = shadingOnly(() => {});
    registerShellLighting(m.material, lighting, m.userData.surface);
    applyCaseMaterials(m, defaultCaseSettings().appearances.rhine);
    setCaseAlbumOcclusion(m, true);
  }
  group.add(part); group.position.x = .25; scene.add(pool, sibling, group); scene.updateMatrixWorld(true);
  rows.prepare(pool, true, false); sibling.instanceColor = pool.instanceColor;
  const logical = pool.instanceMatrix, frustum = new T.Frustum().setFromProjectionMatrix(new T.Matrix4());
  const pools = [pool, sibling];
  const shadow = () => {
    const copy = scene.children.find(o => o.userData.musicInstanceShadowCopy);
    assert.ok(part.visible); assert.equal(pool.visible, false); assert.equal(copy.count, 3);
    assert.equal(copy.instanceMatrix.array[12], 5);
    throw Error('aborted shadow');
  };
  const renderer = { shadowMap: { enabled: true, autoUpdate: true, render: shadow } };
  for (const mode of ['native', 'custom', 'capacity', 'native']) {
    const merged = mode === 'native';
    if (mode === 'custom') part.material.defines.CUSTOM = 1;
    else delete part.material.defines.CUSTOM;
    const batch = new MusicReturnDraws(pools, [{ group }], frustum, rows);
    assert.equal(batch.has(pool), mode !== 'custom');
    const slots = mode === 'capacity' ? [5, 4, 3, 2, 1, 0] : [3, 1];
    assert.throws(() => shadows.render(renderer, scene, pools, [5, 0, 2], () => {
      list.render(pools, slots, () => batch.render(renderer, () => {
        assert.equal(part.visible, !merged);
        assert.equal(pool.count, slots.length + Number(merged));
        if (merged) {
          assert.notEqual(pool.instanceMatrix, sibling.instanceMatrix);
          assert.equal(pool.instanceMatrix.array[slots.length * 16 + 12], .25);
        }
        renderer.shadowMap.render([{}], scene, {});
      }), batch);
    }), /aborted shadow/);
    assert.deepEqual(scene.children, [pool, sibling, group]);
    assert.equal(renderer.shadowMap.render, shadow); assert.ok(pool.visible && part.visible);
    assert.equal(pool.instanceMatrix, logical); assert.equal(sibling.instanceMatrix, logical);
    assert.equal(pool.count, 6); assert.equal(sibling.count, 6);
  }
});
