import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import { MusicPresentedCases } from '../src/music-presented-cases.ts';

test('deferred simulations cannot move pick targets or transfer ownership of a displayed slot', () => {
  const box = new T.BoxGeometry(1, 1, .3);
  const source = new T.InstancedMesh(box, new T.MeshBasicMaterial(), 3);
  const targets = new MusicPresentedCases(box, 3);
  const camera = new T.PerspectiveCamera(55, 1, .1, 100);
  camera.position.z = 6;
  camera.updateMatrixWorld();
  const ray = new T.Raycaster(), origin = { lane: 0, row: 0 };
  const cells = [0, 1, 2].map(row => ({ row, lane: row === 0 ? 3 : 2, foobarEntryKey: `song-${row}` }));
  const hero = { lane: 2, row: 3, foobarEntryKey: 'song-3', foobarTrackId: 'track-3' };
  const matrix = new T.Matrix4().makeTranslation(2, 0, 0);
  source.setMatrixAt(0, new T.Matrix4().makeTranslation(0, 0, 1));
  source.setMatrixAt(1, new T.Matrix4());
  source.setMatrixAt(2, new T.Matrix4().makeTranslation(-2, 0, 0));
  const cursor = new T.Vector2(), heroCursor = new T.Vector2(new T.Vector3(2, 0, 0).project(camera).x, 0);
  const hit = (p = cursor) => targets.hit(ray, p, 14, origin);
  assert.equal(hit(), undefined);
  targets.capture(camera, source, cells, [2, 1, 0], matrix, hero, true, 14, origin);
  assert.equal(hit().foobarEntryKey, 'song-1'); // nearer but inactive lane excluded
  assert.equal(hit(heroCursor).foobarTrackId, 'track-3');
  // Simulate three callbacks skipped by the limiter / GPU backlog.
  cells[1].foobarEntryKey = 'other'; hero.foobarTrackId = 'other'; matrix.identity();
  source.setMatrixAt(1, new T.Matrix4().makeTranslation(-2, 0, 0));
  camera.position.x = 2; camera.fov = 15; camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  origin.row = 2000;
  assert.equal(hit().foobarEntryKey, 'song-1'); assert.equal(hit().row, -1999);
  assert.equal(hit(heroCursor).foobarTrackId, 'track-3');
  assert.equal(targets.hit(ray, cursor, 15, origin), undefined); // a new filter invalidates the old picks
  targets.capture(camera, source, cells, [0, 1, 2], matrix, hero, false, 15, origin);
  assert.equal(targets.hit(ray, cursor, 15, origin), undefined);
  assert.equal(targets.count, 4);
});
