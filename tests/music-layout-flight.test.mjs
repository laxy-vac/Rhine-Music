import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as T from 'three';
import { caseGeometry, flightFixture } from './music-layout-fixture.mjs';
import { clearanceProbe } from './music-layout-clearance.mjs';

const models = {};
after(() => { for (const geometry of Object.values(models)) geometry.dispose(); });
const close = (a, b, eps = 1e-7) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < eps);
const address = b => `${b.route.arrayCell.lane}/${b.route.arrayCell.row}/${b.cell.foobarEntryKey}`;
const cameraState = f => [...f.camera.position.toArray(), ...f.camera.quaternion.toArray(), f.camera.fov, ...f.aim.toArray()];
const view = camera => new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
const fixtures = [
  ['continuation shelves', 'rhine', { sizes: [95, 22, 25], index: 15, width: 3840, height: 2160, history: [[1, 18], [2, 9]] }],
  ['first slot / wrapped columns', 'punk', { sizes: [20, 16, 20], index: 0, laneCycle: -4, rowCycle: 3, history: [[2, 19]] }],
  ['last slot / repeated single track', 'minimal', { sizes: [1], index: 0, show: 'tracks', width: 822, height: 1010, rowCycle: -21 }],
  ['category seam / last partial shelf', 'rhine', { sizes: [64, 1, 73, 20, 19], index: 63, rowCycle: -2, level: 'basic' }],
  ['TRACKS / shifted selection and hover', 'punk', { sizes: [19, 41, 87, 22], index: 38, show: 'tracks', pan: .86, history: [[2, 11]] }],
  ['deep cycle / multi-rail permutation', 'rhine', { sizes: [8, 19, 21, 37, 14], index: 7, laneCycle: 14, rowCycle: 40, width: 2560, height: 1080 }],
  ['long category over the pool edge', 'punk', { sizes: [20, 2048], index: 18, show: 'tracks', rowCycle: 8 }],
  ['early return / moving rails', 'rhine', { sizes: [56, 9, 32], index: 17, entryZ: -2.7, pan: -.54, history: [[1, 16]] }],
  ['turned case / return above neighbors', 'rhine', { sizes: [80], index: 30, yaw: 1.3 }],
];

function verifyStart(f, fromShelf) {
  const bySource = new Map(f.samples.map(s => [`${s.cell.lane}/${s.cell.row}/${s.cell.foobarEntryKey}`, s]));
  for (const body of f.bodies) {
    if (!(fromShelf ? body.route.hasArray : body.route.hasMatrix)) continue;
    const slot = { ...body.cell, ...body.route.arrayCell };
    const cell = fromShelf ? slot : f.flight.matrixCellForArray(slot);
    const id = `${cell.lane}/${cell.row}/${cell.foobarEntryKey}`, sample = bySource.get(id);
    assert.ok(sample && close(sample.matrix.elements, body.matrix.elements), `first frame must match source ${id}`);
    bySource.delete(id);
  }
  assert.equal(bySource.size, 0);
}

function verifyParked(f, geometry, isMatrix) {
  const frustum = view(f.camera), box = new T.Box3();
  for (const body of f.bodies) {
    if (isMatrix ? body.route.hasMatrix : body.route.hasArray) continue;
    box.copy(geometry.box).applyMatrix4(body.matrix);
    assert.equal(frustum.intersectsBox(box), false, `endpoint pop: ${body.id} @ ${box.min.toArray()}`);
  }
}

function verifyRoute(f, geometry, fromShelf, hz, turns, t) {
  const probe = clearanceProbe(f, geometry.box);
  const initial = f.frame();
  verifyStart(f, fromShelf);
  verifyParked(f, geometry, !fromShelf);
  assert.equal(new Set(f.bodies.map(address)).size, f.bodies.length);
  const hero = f.hero, path = f.bodies.map(b => b.matrix.clone());
  const focus = new T.Vector3(), floor = new T.Vector3();
  let frame = initial, frames = 0, minFloor = Infinity, minPair = Infinity, maxStep = 0, turn = 0;
  for (; frames < 12 * hz; frames++) {
    const { pairHit, rackHit, sweptHit, pair, floor: above } = probe(frame);
    minFloor = Math.min(minFloor, above); minPair = Math.min(minPair, pair);
    assert.ok(!pairHit, `case SAT q=${frame.q} ${pairHit?.map(b => b.id)} gap=${pair}`);
    assert.ok(!sweptHit, `swept q=${frame.q} ${sweptHit?.map(b => b.id)}`);
    assert.ok(!rackHit, `rack q=${frame.q} ${rackHit?.body.id} / ${rackHit?.part.name}`);
    assert.ok(above > .005, `floor q=${frame.q}, gap=${above}`);
    floor.copy(f.bounds.min).applyMatrix4(frame.rig.matrix);
    assert.ok(Math.abs(floor.y - frame.groundY) < 1e-5, 'rack must ride the ground');
    assert.ok(frame.rig.visible || frame.rig.outside, 'rack removed inside view');
    focus.copy(geometry.layout.center).applyMatrix4(hero.matrix).project(f.camera);
    assert.ok(Math.abs(focus.x) < 1 && Math.abs(focus.y) < 1 && Math.abs(focus.z) < 1, `focus q=${frame.q}`);
    assert.ok(Math.abs(frame.cameraAsinArgument) < 1);
    for (const [i, b] of f.bodies.entries()) {
      assert.ok(b.alpha > 0 && Math.abs(b.matrix.determinant() - 1) < 1e-6, `lost ${b.id}`);
      const e = b.matrix.elements, previous = path[i].elements;
      maxStep = Math.max(maxStep, Math.hypot(e[12] - previous[12], e[13] - previous[13], e[14] - previous[14]));
      path[i].copy(b.matrix);
    }
    if (turn < turns.length && (frame.desiredEnd ? frame.q >= turns[turn] : frame.q <= turns[turn])) {
      const camera = cameraState(f), rack = frame.rig.matrix.clone();
      assert.ok(f.flight.retarget(!!frame.desiredEnd));
      const reversed = f.frame(0);
      assert.equal(reversed.qVelocity, frame.qVelocity);
      assert.ok(close(cameraState(f), camera) && close(rack.elements, reversed.rig.matrix.elements));
      assert.ok(f.bodies.every((b, i) => close(b.matrix.elements, path[i].elements)), 'retarget teleported a case');
      turn++;
    }
    if (f.flight.settled) break;
    frame = f.frame(1 / hz);
  }
  assert.equal(turn, turns.length);
  assert.ok(f.flight.settled);
  assert.ok(Number.isFinite(maxStep) && maxStep < 180 / hz, `step=${maxStep}`);
  verifyParked(f, geometry, frame.q === 1);
  f.verifyEnd(frame);
  t.diagnostic(`${f.bodies.length} cases × ${frames + 1} frames @ ${hz} Hz, min box=${minPair.toFixed(5)}, floor=${minFloor.toFixed(5)}, rack > 0.005, max step=${maxStep.toFixed(4)}`);
}

for (const [name, model, options] of fixtures) for (const fromShelf of [true, false]) {
  test(`${fromShelf ? 'ARRAY → MATRIX' : 'MATRIX → ARRAY'}: ${name}`, async t => {
    const geometry = models[model] ??= await caseGeometry(model);
    const f = flightFixture(geometry, { ...options, fromShelf });
    const turns = options.entryZ ? [fromShelf ? .42 : .58] : options.pan ? (fromShelf ? [.001, .005, .49, .32] : [.999, .995, .51, .68])
      : options.laneCycle ? (fromShelf ? [.57, .32, .83] : [.43, .68, .17]) : [];
    try { verifyRoute(f, geometry, fromShelf, options.width === 3840 || options.pan ? 120 : 60, turns, t); }
    finally { f.dispose(); }
  });
}

for (const windowOffset of [-6, 6]) test(`MATRIX → ARRAY: still scrolling by ${windowOffset} rows at handoff`, async t => {
  const geometry = models.rhine ??= await caseGeometry('rhine');
  const f = flightFixture(geometry, { sizes: [100, 100, 100], index: 50, fromShelf: false,
    width: 3840, height: 2160, windowOffset });
  try { verifyRoute(f, geometry, false, 120, [.52, .69], t); }
  finally { f.dispose(); }
});

test('reversal before binding or while a captured rail is still scrolling', async t => {
  const geometry = models.rhine ??= await caseGeometry('rhine');
  const f = flightFixture(geometry, { sizes: [46, 25], index: 19, pan: .66, entryZ: -1.6 });
  try {
    const unbound = f.begin();
    assert.equal(unbound.bound, false);
    assert.ok(unbound.retarget(true) && unbound.settled);
    assert.deepEqual(unbound.endpointSelection, f.array.selected);
    verifyRoute(f, geometry, true, 120, [0], t);
  } finally { f.dispose(); }
});

test('independent opposite flights visit the same physical poses at equal q', async () => {
  const geometry = models.rhine ??= await caseGeometry('rhine');
  const options = { sizes: [42, 20, 17], index: 36, history: [[3, 19]], laneCycle: -2, rowCycle: 6 };
  const a = flightFixture(geometry, options), b = flightFixture(geometry, { ...options, fromShelf: false });
  const sample = (f, time) => {
    f.frame();
    for (; time > .05; time -= .05) f.frame(.05);
    return f.frame(time);
  };
  try {
    const centerTime = .1 + .5 / .44;
    const frameA = sample(a, centerTime), frameB = sample(b, centerTime);
    assert.ok(Math.abs(frameA.q - .5) < 1e-7 && Math.abs(frameB.q - frameA.q) < 1e-7);
    assert.ok(close(cameraState(a), cameraState(b)));
    assert.ok(close(frameA.rig.matrix.elements, frameB.rig.matrix.elements));
    const bySlot = new Map(a.bodies.map(body => [address(body), body]));
    assert.equal(bySlot.size, b.bodies.length);
    for (const body of b.bodies) {
      const other = bySlot.get(address(body));
      assert.ok(other && close(body.matrix.elements, other.matrix.elements), address(body));
    }
  } finally { a.dispose(); b.dispose(); }
});
