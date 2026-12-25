import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { caseGeometry, flightFixture } from './music-layout-fixture.mjs';
import { musicLayoutRiseSchedule } from '../src/music-layout-rise.ts';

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
