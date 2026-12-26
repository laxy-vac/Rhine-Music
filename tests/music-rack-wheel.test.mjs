import assert from 'node:assert/strict';
import test from 'node:test';
import { damp } from '../src/motion.ts';
import { arrayLaneAppearance, MusicArrayMotion } from '../src/music-array-motion.ts';
import { MUSIC_ARRAY_VIEW as M, MUSIC_SHELF_VIEW as S } from '../src/music-display-layout.ts';
import './music-layout-fixture.mjs'; // resolve the renderer's extensionless imports without a browser

const { MusicSceneResources } = await import('../src/music-scene-resources.ts');
const { musicShelfPoolCell } = await import('../src/music-spatial-layout.ts');
const { LOOP_COLUMNS, MUSIC_LOOP_ROWS } = await import('../src/archive-loop.ts');
const { minimalCaseLayout: layout } = await import('../src/case-layout.ts');
const style = { design: 'rhine', floor: 'real' };
const palette = { bg: '#e8e5e1', surface: '#efede7', accent: '#b56834', line: '#afb4b9' };
const keys = Array.from({ length: 14 }, (_, i) => `category:shelf:${i}`);
const floorY = M.floorY + layout.bounds.min[1], column = -Math.max(S.columnSpacing, layout.width + .5);
function frame(center, motion = new MusicArrayMotion(M.firstRow)) {
  const slots = Array.from({ length: LOOP_COLUMNS * S.slots }, (_, index) => {
    const cell = musicShelfPoolCell(index, Math.round(center), S.slots);
    const lane = cell.lane, row = cell.row - M.firstRow;
    const { alpha, tint } = arrayLaneAppearance(lane, center);
    const x = (lane - center) * column, z = (cell.row - M.centerRow) * -S.rowSpacing +
      motion.rail(lane, -S.rowSpacing, M.centerRow, M.inspectionZ);
    return { x, y: floorY, z, lane, row, alpha, tint, visible: lane >= 0 && lane < keys.length && alpha >= .0001,
      assembly: lane < 0 ? undefined : { laneX: x, frontZ: z + (row + 1.5) * S.rowSpacing,
        floorY, rowRatio: (row + 1.5) / (S.slots + 2) } };
  });
  return { shelf: true, width: layout.width, depth: layout.depth, floorY, rowSpacing: S.rowSpacing, slots };
}

function rack() {
  const r = new MusicSceneResources(LOOP_COLUMNS * MUSIC_LOOP_ROWS);
  r.setStyle(style, false, palette);
  return r;
}
function instances(r) {
  const result = [];
  r.group.traverse(o => { if (o.isInstancedMesh) result.push(o); });
  return result;
}
const bytes = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength);

test('ARRAY folds keep every triangle and material seam in three rail draws per camera pass', () => {
  const live = rack();
  try {
    live.update(frame(4.25));
    const left = live.laneLeftGuide, right = live.laneRightGuide;
    assert.equal(left.count, right.count);
    assert.ok(left.count > 1);
    assert.equal(right.material, live.supportPlateMaterial);
    assert.equal(right.geometry.groups.length, 0);
    assert.equal(right.geometry.index, null);
    assert.equal(right.geometry.attributes.position.count, 32 * 3);
    assert.deepEqual(left.material, [live.edgeMaterial, live.backstopTopMaterial]);
    const { index, groups, attributes } = left.geometry;
    assert.equal(groups.length, 2);
    assert.equal(index.count, 68 * 3);
    assert.equal(index.count, attributes.position.count);
    // Original contour's folded top and lower lip; both end cuts are body.
    const metal = new Set([2,3,4,5,6,7,8,9,10,12,13,14]);
    const original = Array.from({ length: index.count }, (_, i) => i);
    for (const [finish, group] of groups.entries()) {
      assert.equal(group.materialIndex, finish);
      assert.deepEqual([...index.array.slice(group.start, group.start + group.count)],
        original.filter(i => metal.has(Math.floor(i / 6)) === Boolean(finish)));
    }
  } finally { live.dispose(); }
});

test('ARRAY wheel, reversal and stop retain complete Three matrices, color bits and flight handoff', () => {
  const live = rack(), full = rack(), meshes = instances(live), reference = instances(full);
  const check = (packet, snapshot = false) => {
    // A fresh style invalidates all motion reuse. Keep the same pools and tail contents.
    full.setStyle(style, false, palette);
    full.update(packet);
    live.update(packet);
    assert.equal(live.group.visible, full.group.visible);
    for (const [index, mesh] of meshes.entries()) {
      const other = reference[index];
      assert.equal(mesh.name, other.name);
      assert.equal(mesh.count, other.count, mesh.name);
      for (const attr of ['instanceMatrix', 'instanceColor'])
        assert.ok(bytes(mesh[attr].array).equals(bytes(other[attr].array)), `${mesh.name}: ${attr}`);
    }
    if (snapshot) {
      assert.deepEqual(live.captureShelfFrame(), full.captureShelfFrame());
      assert.ok(live.flightBounds.equals(full.flightBounds));
    }
  };
  try {
    const rail = new MusicArrayMotion(M.firstRow), focus = { value: 0, velocity: 0 };
    rail.bind(keys, 2, M.firstRow, true, 6);
    let target = 2 * S.slots, next = 0, count = 0;
    for (let i = 0; i < 440; i++) {
      while (count < 256 && next <= i * 1000 / 120) { target += count++ < 128 ? 1 : -1; next += 8; }
      const lane = Math.floor(target / S.slots), row = target % S.slots + M.firstRow;
      damp(focus, (lane - M.centerLane) * column, 3.7, 1 / 120);
      rail.step(lane, row, 9, 1 / 120, false, 6);
      check(frame(focus.value / column + M.centerLane, rail), i % 47 === 0);
    }
    const atEdge = frame(13);
    check(atEdge);
    const tray = live.group.getObjectByName('Record shelf tray');
    const version = tray.instanceMatrix.version;
    live.update(atEdge);
    assert.equal(tray.instanceMatrix.version, version, 'idle frames must not dirty geometry');
    for (const deployment of [0, .36, .9, 1]) check({ ...atEdge, deployment }, true);
    check({ ...atEdge, shelf: false });
    check({ ...atEdge, width: 5, depth: .8, rowSpacing: 1.2 }, true);
    const normal = frame(2.4);
    check(normal);
    const slots = normal.slots.slice();
    slots[0] = { ...slots[0], row: 1, alpha: .75, tint: .3 };
    slots[1] = { ...slots[1], assembly: { ...slots[1].assembly, floorY: floorY + .25 } };
    slots[3] = { ...slots[3], alpha: 0 };
    slots[5] = { ...slots[5], lane: NaN };
    slots[11] = { ...slots[11], visible: false };
    check({ ...normal, slots }, true);
    check(normal, true);
    check({ ...normal, slots: normal.slots.map(slot => ({ ...slot, visible: false })) });
    check(frame(.25), true);
    // No GPU submissions here: shorter prefixes must not erase an outstanding tail.
    check(atEdge);
    assert.ok(tray.instanceMatrix.updateRanges[0].count > tray.count * 16);
  } finally { live.dispose(); full.dispose(); }
});

test('working slots never overwrite a retained frame, skipped submission or flight snapshot', () => {
  const live = rack(), rail = new MusicArrayMotion(M.firstRow);
  rail.bind(keys, 0, M.firstRow, true, 6);
  const spacing = { column, row: -S.rowSpacing }, center = { x: .021, z: -.037 };
  const banks = new Set(), positions = new Set();
  let snapshot, expectedSnapshot;
  try {
    for (let i = 0; i < 90; i++) {
      const focus = i < 30 ? i / 6 : i < 60 ? 5 : (89 - i) / 6;
      const track = (focus - M.centerLane) * column, entry = i < 10 ? -.07 : 0;
      const cells = Array.from({ length: LOOP_COLUMNS * S.slots }, (_, id) => musicShelfPoolCell(id, Math.round(focus), S.slots));
      const appearance = lane => arrayLaneAppearance(lane, focus);
      const railAt = lane => rail.rail(lane, spacing.row, M.centerRow, M.inspectionZ);
      const before = live.captureShelfFrame();
      const slots = live.browseSlots(cells, spacing, track, center, entry, floorY, keys.length, appearance, railAt);
      assert.deepEqual(live.captureShelfFrame(), before, 'next frame must not write through to the previous one');
      banks.add(slots);
      for (let j = 0; j < cells.length; j++) {
        positions.add(slots[j]);
        const cell = cells[j], lane = cell.lane, row = cell.row - M.firstRow, { alpha, tint } = appearance(lane);
        const x = (lane - M.centerLane) * column - track + center.x;
        const z = (cell.row - M.centerRow) * spacing.row + entry + railAt(lane) + center.z;
        assert.deepEqual(slots[j], { lane, row, x, y: floorY, z, alpha, tint,
          visible: lane >= 0 && lane < keys.length && alpha >= .0001,
          assembly: lane < 0 ? undefined : { laneX: x, floorY, frontZ: z + (row + 1.5) * S.rowSpacing,
            rowRatio: (row + 1.5) / (S.slots + 2) } });
      }
      live.update({ ...frame(focus), slots });
      if (i === 15) { snapshot = live.captureShelfFrame(); expectedSnapshot = structuredClone(snapshot); }
    }
    assert.equal(banks.size, 2);
    assert.equal(positions.size, 2 * LOOP_COLUMNS * S.slots);
    assert.deepEqual(snapshot, expectedSnapshot);
    // A handoff can share a whole slot or only its assembly. Neither may be
    // mutated if the working bank is reused after the handoff is released.
    const entries = [...banks][0].slice();
    entries[25] = { ...entries[25], x: 12 };
    live.update({ ...frame(0), slots: entries });
    const retained = live.captureShelfFrame();
    const cells = entries.map(c => ({ lane: c.lane, row: c.row + M.firstRow }));
    live.browseSlots(cells, spacing, -20, center, -1, floorY, keys.length, l => arrayLaneAppearance(l, 3), () => 0);
    assert.deepEqual(live.captureShelfFrame(), retained);
  } finally { live.dispose(); }
});

test('permuted row plates reuse only valid text, preserving draw order, typography and font refresh', () => {
  const fonts = Object.assign(new EventTarget(), { size: 1, status: 'loaded' });
  let paints = 0;
  const original = globalThis.document;
  globalThis.document = { fonts, createElement() {
    const canvas = { getContext: () => ({ clearRect() { canvas.text = null; },
      fillText(text) { canvas.text = text; canvas.font = this.font; paints++; } }) };
    return canvas;
  } };
  const r = rack();
  const labels = r.rowLabels, owners = labels.map(l => [l.mesh, l.material]);
  const textures = new Set(labels.map(l => l.texture));
  let disposed = 0;
  for (const texture of textures) texture.addEventListener('dispose', () => ++disposed);
  function step(center, expectedPaints) {
    const packet = frame(center), before = paints;
    r.update(packet);
    assert.equal(paints - before, expectedPaints, `focus ${center}`);
    const lanes = packet.slots.filter(s => s.visible && !s.row).sort((a, b) => Math.abs(a.x) - Math.abs(b.x));
    assert.deepEqual(new Set(labels.map(l => l.texture)), textures);
    labels.forEach((l, i) => {
      assert.equal(l.mesh, owners[i][0]); assert.equal(l.mesh.material, owners[i][1]);
      assert.equal(l.mesh.visible, !!lanes[i]);
      assert.equal(l.material.map, l.texture); assert.equal(l.texture.image, l.canvas);
      if (!lanes[i]) return;
      const { lane, x, alpha, tint } = lanes[i];
      assert.equal(l.canvas.text, `ROW ${String(lane + 1).padStart(2, '0')}`);
      assert.match(l.canvas.font, /600 68px 'Archive Mono'/);
      assert.equal(l.mesh.position.x, x + layout.width * .32);
      assert.equal(l.material.opacity, alpha * (1 - tint));
    });
  }
  try {
    r.prepareShelf(layout.width, layout.depth, S.rowSpacing);
    step(0, 0); step(.25, 1); step(.75, 0); step(1, 0); step(1.25, 1); step(1.75, 0); step(2, 0);
    const before = paints;
    fonts.dispatchEvent(new Event('loadingdone'));
    assert.equal(paints - before, 4);
    step(1.75, 1); // hidden plate has an old font revision
    fonts.status = 'loading';
    step(1.25, 2); // no borrowing old bitmaps while fonts load
    fonts.status = 'loaded'; fonts.dispatchEvent(new Event('loadingdone'));
    step(1.75, 0);
  } finally {
    r.dispose();
    if (original === undefined) delete globalThis.document; else globalThis.document = original;
  }
  assert.equal(disposed, textures.size);
  const after = paints; fonts.dispatchEvent(new Event('loadingdone')); assert.equal(paints, after);
});
