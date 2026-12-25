import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { caseGeometry, flightFixture } from './music-layout-fixture.mjs';
import { musicLayoutRiseSchedule } from '../src/music-layout-rise.ts';

// The fixture has already resolved the renderer's extensionless sibling imports.
const { musicGeometryPose } = await import('../src/music-layout-transition.ts');
const { musicLayoutAddresses } = await import('../src/music-layout-addresses.ts');
const { MusicLayoutPath, flightTrack, PARKED_HEIGHT } = await import('../src/music-layout-path.ts');
const { MusicSceneResources } = await import('../src/music-scene-resources.ts');

test('a reused slot array follows changes to physical rack dimensions and deployment', () => {
  const rack = new MusicSceneResources(20);
  try {
    rack.setStyle({ design: 'rhine', floor: 'plain' }, false,
      { bg: '#e8e5e1', surface: '#efede7', accent: '#b56834', line: '#afb4b9' });
    const slots = Array.from({length:20}, (_,row) => ({x:0,y:-4.4,z:-row,row,lane:0,visible:true}));
    const frame = {slots,shelf:true,width:4.45,depth:.4,rowSpacing:1,floorY:-4.4};
    rack.update(frame);
    const initial = rack.flightBounds.clone();
    rack.update({...frame,width:7});
    assert.ok(rack.flightBounds.max.x > initial.max.x + 1);
    rack.update({...frame,deployment:.24});
    assert.ok(rack.flightBounds.min.z > initial.min.z);
    rack.update(frame);
    assert.deepEqual(rack.flightBounds, initial);
  } finally { rack.dispose(); }
});

test('camera projection is captured once; reversing keeps the bound cells and exact pose', async t => {
  const model = await caseGeometry('rhine');
  const f = flightFixture(model, { sizes: [95, 22, 25], index: 15, fromShelf: false,
    width: 3840, height: 2160, pan: .72, yaw: .9, entryZ: -1 });
  try {
    const clone = t.mock.method(T.PerspectiveCamera.prototype, 'clone');
    const bound = () => f.flight.bindCells([], f.array.selected, -1, () => assert.fail('unexpected rebind'));
    const plan = bound();
    assert.ok(f.bodies.every((b, i) => b.cell === plan[i]));
    f.frame();
    for (let i = 0; i < 130; i++) f.frame(1 / 120);
    const snapshot = () => [f.camera.position.toArray(), f.camera.quaternion.toArray(), f.camera.fov, f.aim.toArray(),
      f.flight.frame.rackFlight, ...f.bodies.map(b => b.matrix.toArray())];
    const before = snapshot();
    // Scene supplies fresh camera inputs on every call. These must not alter
    // either locked endpoint, even when the requested layout has changed.
    f.array.camera.position.set(12, 53, -52);
    f.array.aim.set(-2, -1, 3);
    assert.ok(f.flight.retarget(false));
    f.frame(0);
    assert.equal(bound(), plan);
    assert.deepEqual(snapshot(), before);
    assert.equal(clone.mock.callCount(), 0);
  } finally { f.dispose(); model.dispose(); }
});

test('pruning the rise scan preserves the nearest-column norm including cyclic copies', () => {
  const ranges = [[4, 12, 31], [5, 12, 17], [6, 14, 19], [8, 12, 29]];
  const residents = ranges.flatMap(([lane, first, end]) => [{ lane, row: end }, { lane, row: first }]);
  const schedule = musicLayoutRiseSchedule(residents, { lane: 5, row: 15 });
  for (let lane = -9; lane <= 14; lane++) for (let row = -36; row <= 67; row++) {
    const edgeDistance = Math.min(...ranges.map(([l, lo, hi]) => Math.hypot(4 * (lane - l), Math.max(lo - row, 0, row - hi))));
    const alongDistance = Math.abs(row - 15) * .36;
    const start = .18 + .34 * (1 - Math.exp(-(edgeDistance + alongDistance) / 9));
    assert.deepEqual(schedule({ lane, row }), { edgeDistance, alongDistance, start, end: start + .44 });
  }
});

test('a bounded prime pass preserves every rendered occurrence through handoff, interruption and landing', async () => {
  const model = await caseGeometry('rhine');
  try {
    for (const fromShelf of [false, true]) {
      const f = flightFixture(model, { sizes: [95, 22, 25], index: 15, fromShelf, pan: .68, yaw: .9,
        windowOffset: -4, width: 3840, height: 2160, history: [[1, 18], [2, 9]] });
      try {
        const flight = f.begin(), target = fromShelf ? f.matrix : f.array;
        assert.equal(flight.targetLimit, 0);
        const plan = flight.bindCells(target.cells, target.selected, target.spacing.row, target.present, target.slots);
        const targets = plan.map(cell => fromShelf ? flight.routeFor(cell)?.hasMatrix : flight.routeFor(cell)?.hasArray);
        const limit = flight.targetLimit;
        assert.equal(limit, targets.lastIndexOf(true) + 1);
        if (fromShelf) assert.ok(targets.slice(0, limit).includes(false), 'continuation shelves leave holes in the prefix');
        else assert.ok(limit < plan.length, 'MATRIX-only copies must not need a target pose');
        for (let i = 0; i < limit; i++) flight.primeTarget(plan[i], target.pose(plan[i]));
        assert.equal(flight.targetsReady, false, 'the independent selected model is still required');
        flight.primeTarget(target.selected, target.pose(target.selected, true), true);
        assert.ok(flight.targetsReady);
        const camera = f.camera.clone(), aim = f.aim.clone(), matrix = new T.Matrix4();
        const ground = -4.6 + model.layout.bounds.min[1] - .51;
        for (let frame = 0; frame < 180; frame++) {
          if (frame === 32 || frame === 45) {
            const toShelf = frame === 32 ? fromShelf : !fromShelf;
            f.flight.retarget(toShelf); flight.retarget(toShelf);
            assert.equal(flight.bindCells([], target.selected, -1, () => assert.fail('unexpected rebind')), plan);
            assert.equal(flight.targetLimit, limit);
          }
          const dt = frame ? 1 / 30 : 0, expected = f.frame(dt);
          flight.advance(dt);
          for (let i = 0; i < f.bodies.length; i++) {
            const body = f.bodies[i];
            assert.equal(flight.appearance(plan[i], target.appearance(plan[i])).alpha, body.alpha);
            flight.apply(matrix, body.hero ? target.selected : plan[i], body.hero);
            assert.deepEqual(matrix.elements, body.matrix.elements);
          }
          flight.applyCamera(camera, aim, target.camera.position, target.aim, target.span);
          assert.deepEqual(camera.position, f.camera.position);
          assert.deepEqual(camera.quaternion.toArray(), f.camera.quaternion.toArray());
          assert.deepEqual(aim, f.aim);
          assert.equal(camera.fov, f.camera.fov);
          assert.deepEqual(flight.rackTransform(f.bounds, ground), expected.rig);
          assert.equal(flight.settled, f.flight.settled);
          if (flight.settled) break;
        }
        assert.ok(flight.settled);
        assert.deepEqual(flight.endpointSelection, target.selected);
        assert.deepEqual(plan.map(cell => flight.endpointCell(cell)), f.bodies.map(b => f.flight.endpointCell(b.cell)));
        flight.clear();
        assert.equal(flight.targetLimit, 0);
      } finally { f.dispose(); }
    }
  } finally { model.dispose(); }
});

test('pose scale guard preserves Three decomposition, custom transforms and collapsed slots', () => {
  const matrices = [new T.Matrix4().makeShear(.9, .2, .1, -.2, .9, .7),
    new T.Matrix4().makeRotationY(Math.PI / 2), new T.Matrix4().makeScale(0, 0, 0),
    new T.Matrix4().makeScale(1, 0, 1), new T.Matrix4().makeScale(-1, .9, 1.3)];
  for (const s of [1e-12, 1.01e-12, .0001, .99, 1, 1.6]) for (const pitch of [0, -.018, .19, .69, Math.PI]) {
    const matrix = new T.Matrix4().makeRotationX(pitch).scale(new T.Vector3(1, s, 1)).setPosition(3.13, -4, 6.15);
    matrices.push(matrix, new T.Matrix4().fromArray(matrix.elements.map(Math.fround)));
  }
  for (const m of matrices) {
    const e = m.elements, p = new T.Vector3().setFromMatrixPosition(m), q = new T.Quaternion();
    const s = new T.Vector3(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]));
    if (s.x * s.y * s.z > 1e-12) m.decompose(p, q, s);
    const actual = musicGeometryPose(m);
    assert.deepEqual(actual.position, p); assert.deepEqual(actual.scale, s);
    assert.deepEqual(actual.rotation.toArray(), q.toArray());
  }
});

test('late category queries retain the captured cyclic selection', () => {
  const slots = new Map(['A', 'B', 'C'].map((key, lane) => [key, { lane, row: 12, order: lane }]));
  const selected = { lane: 7, row: 37, foobarEntryKey: 'B' };
  const bridge = musicLayoutAddresses(slots, { lane: 1, row: 12, foobarEntryKey: 'B' }, selected, []);
  selected.lane = 100; selected.row = -78;
  const a = { lane: 0, row: 12, foobarEntryKey: 'A' };
  assert.deepEqual(bridge.toMatrix(a), { ...a, lane: 6, row: 37 });
  assert.deepEqual(bridge.toArray(bridge.toMatrix(a)), a);
  assert.deepEqual([...bridge.rowOffsets], [[0, 25], [1, 25], [2, 25]]);
});

test('shared wing exits agree with a complete frustum scan including ragged depth rows', () => {
  const p = new T.Vector3(0, -2, -2.17), box = new T.Box3(new T.Vector3(-2.2, .175, -.17), new T.Vector3(2.2, 3.6, .21));
  const camera = new T.PerspectiveCamera(9, 16 / 9, .1, 500);
  camera.position.set(76, 80, 91); camera.lookAt(p);
  const tracks = [];
  for (const lane of [-1, 1, -2, 2, -3, 3]) for (const row of Math.abs(lane) === 2 ? [-41, -5, 0, 9, 37] : [-41, 37]) {
    const cell = { lane, row };
    const position = p.clone().add(new T.Vector3(-5.2 * lane, 0, -.62 * row));
    tracks.push(flightTrack(cell, cell, undefined, { position, rotation: new T.Quaternion(), scale: new T.Vector3(1, 1, 1) }));
  }
  const path = new MusicLayoutPath(tracks, p, p, { lane: 0, row: 0 }, box);
  const pan = .71;
  path.setCamera(true, camera, pan);
  const { planes } = new T.Frustum().setFromProjectionMatrix(new T.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  for (const sign of [-1, 1]) {
    const wing = tracks.filter(t => Math.sign(t.ax) === sign);
    let required = 0;
    for (const t of wing) {
      let closest = Infinity;
      for (const plane of planes) {
        const speed = -sign * plane.normal.x;
        if (speed <= 1e-7) continue;
        let support = -Infinity;
        for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z])
          for (const dx of [0, pan]) support = Math.max(support, plane.distanceToPoint(new T.Vector3(p.x + t.ax + x + dx, PARKED_HEIGHT + y, p.z + t.az + z)));
        closest = Math.min(closest, (support + .35) / speed);
      }
      required = Math.max(required, closest);
    }
    assert.ok(required > 0);
    for (const t of wing) assert.ok(Math.abs(t.wing - sign * required) < 1e-10);
  }
});
