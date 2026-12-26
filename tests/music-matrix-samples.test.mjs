import assert from 'node:assert/strict';
import test from 'node:test';
import { Matrix4 } from 'three';
import { MatrixSamples, setRowMatrix } from '../src/music-scene-samples.ts';
import { qualitySelectionWave, qualityWaveLimit } from '../src/quality-motion.ts';
import { columnStrength, damp, settlingWave, smooth } from '../src/motion.ts';
import { MUSIC_ARRAY_VIEW as M } from '../src/music-display-layout.ts';
import { MusicMatrixDrag } from '../src/music-matrix-drag.ts';
import { setMusicAlbums } from '../src/data.ts';
import { caseGeometry } from './music-layout-fixture.mjs';

const { LOOP_COLUMNS: cols, MUSIC_LOOP_ROWS: rows, visibleCell, sameCell, cellKey } = await import('../src/archive-loop.ts');
const { musicApplication: app } = await import('../src/music-application-state.ts');
const { musicSpatialCell } = await import('../src/music-spatial-layout.ts');
const { rebindMusicMatrix } = await import('../src/music-array-layout.ts');
const { musicMatrixHeight } = await import('../src/music-layout-transition.ts');

function direct(pulses, time, quality, row, lane) {
  let sum = 0;
  for (const pulse of pulses) {
    const distance = Math.hypot(row - pulse.row, (lane - pulse.lane) * 2.2);
    sum += qualitySelectionWave(quality, distance, time - pulse.time) * smooth(distance / 1.2);
  }
  return sum;
}

test('wide pulse radii preserve non-grid, mirrored and mixed-lane sums, even across quality changes', () => {
  const field = new MatrixSamples(cols, rows, 3 * rows);
  const ages = [3.2, 3.125, 1.398, .34, .1, .008, 0, -.01];
  const rowOffsets = [-200, -144.5, -144, -96, -48.5, -48, -24, -1.25, 0, .5, 19, 48, 48.5, 143.5, 144, 144.5, 200];
  for (const quality of ['full', 'basic', 'reduced', 'off', 'full']) {
    for (const count of [6, 1, 0, 8]) for (const spread of [0, 1, .25]) {
      const pulses = ages.slice(0, count).map((age, i) => ({ lane: 2 + i * spread, row: -30 + i, time: 10 - age }));
      const hovers = count ? new Map([['2:-30', .04], ['3:144', .15], ['-2:-30.25', .21], ['02:-30', 1]]) : new Map();
      field.begin(2.1, -29.55, -30, 2);
      field.prepareField(pulses, 10, quality, hovers);
      for (const dx of [4, -4, 1, -1, 0, -9, 9, .25, 10, 200]) for (const dy of rowOffsets) {
        const row = dy - 30, lane = dx + 2, index = field.index(row, lane);
        assert.equal(field.ripple(row, lane, index), direct(pulses, 10, quality, row, lane));
      }
      for (const [lane, row] of [[2, -30], [3, 144], [-2, -30.25], [3, -30]])
        assert.equal(field.hover(row, lane, field.index(row, lane)), hovers.get(`${lane}:${row}`) ?? 0);
    }
  }
});

test('8 ms selection train, reversals and remote returns reproduce the reference height, pitch and transform', async () => {
  const model = await caseGeometry('rhine');
  const field = new MatrixSamples(cols, rows, 3 * rows), current = new Matrix4(), expected = new Matrix4();
  const shoulder = { value: 15, velocity: 0 }, focus = { value: 2, velocity: 0 }, rail = { value: 15, velocity: 0 };
  const pulses = [], limit = qualityWaveLimit('full');
  let cursor = 15, next = 0, maxLag = 0;
  try {
    for (let tick = 0; tick < 286; tick++) {
      const time = tick / 120, direction = tick < 142 || (tick >= 155 && tick < 175) ? 1 : -1;
      while (next <= tick * 1000 / 120) { cursor += direction; next += 8; }
      const lane = tick < 155 ? 2 : 1;
      pulses.push({ lane, row: cursor, time: time - 1 / 120 });
      if (pulses.length > 6) pulses.shift();
      damp(shoulder, cursor, 5, 1 / 120); damp(rail, cursor, 3.7, 1 / 120); damp(focus, lane, 4, 1 / 120);
      const center = { lane: focus.value, row: rail.value };
      maxLag = Math.max(maxLag, Math.abs(cursor - center.row));
      const hover = new Map([[cellKey({ lane, row: cursor }), .17]]);
      field.begin(center.lane, center.row, shoulder.value, focus.value);
      field.prepareField(pulses, time, 'full', hover);
      const sample = (row, col, cached) => {
        const index = field.index(row, col);
        const pulse = cached ? field.ripple(row, col, index) : direct(pulses, time, 'full', row, col);
        const rest = cached && index >= 0 ? field.rest(index) : settlingWave(row - shoulder.value, 26.56) * columnStrength(col, focus.value);
        const lift = cached ? field.hover(row, col, index) : hover.get(`${col}:${row}`) ?? 0;
        return musicMatrixHeight(Math.max(-limit, Math.min(limit, pulse)) + rest + lift, model.layout.bounds);
      };
      for (let i = -1; i < cols * rows; i++) {
        const cell = i < 0 ? { lane, row: cursor } : visibleCell(i, center, rows);
        const x = (cell.lane - center.lane) * -M.columnSpacing, z = M.inspectionZ + (cell.row - center.row) * -M.rowSpacing;
        const at = (matrix, cached) => {
          const pitch = (sample(cell.row + .5, cell.lane, cached) - sample(cell.row - .5, cell.lane, cached)) * -.024;
          setRowMatrix(matrix, x, M.floorY + sample(cell.row, cell.lane, cached), z, pitch, 1);
        };
        at(current, true); at(expected, false);
        assert.ok(current.equals(expected), `transform frame ${tick} ${cellKey(cell)}`);
      }
    }
    assert.ok(maxLag > rows, 'the focus must leave the old radius table');
  } finally { model.dispose(); }
});

test('MATRIX wraps only the changed addresses, in pool order, across drag, coast and both axes', () => {
  const albums = [1, 2, 7, 19, 52, 135].map((size, i) => {
    const id = `album-${i}`, artist = `Artist ${i}`;
    const tracks = Array.from({ length: size }, (_, j) => ({ albumId: id, id: `${id}-${j}`, title: `Track ${j}`, artist, trackNumber: j + 1 }));
    return { id, artist, title: id, genreId: id, rawGenres: [], folder: '', tracks };
  });
  setMusicAlbums(albums);
  app.configureView({ layout: 'array', show: 'tracks', group: 'genre', sort: 'az' }, '');
  const full = center => Array.from({ length: cols * rows }, (_, i) => musicSpatialCell(visibleCell(i, center, rows), false));
  const start = { lane: 2, row: 12 }, cells = full(start);
  function check(center) {
    const next = full(center), changed = [], visited = [];
    for (let i = 0; i < cells.length; i++) if (!sameCell(cells[i], next[i])) changed.push(i);
    rebindMusicMatrix(cells, center, rows, (i, cell) => { visited.push(i); cells[i] = cell; });
    assert.deepEqual(visited, changed);
    assert.deepEqual(cells, next);
    return visited.length;
  }
  assert.equal(check(start), 0);
  assert.equal(check({ lane: 2, row: 13 }), cols);
  assert.equal(check({ lane: 2.5, row: 14 }), cols + rows - 1);
  for (const [lane, row] of [[2.49999999, 13.99999999], [-2.5, -48], [-2.50000001, -48.001], [2102, -9380], [-2160, 8392]])
    check({ lane, row });
  const drag = new MusicMatrixDrag();
  drag.begin(800, 500, start, { lane: { x: -470, y: -121 }, row: { x: -80, y: -33 } }, 0);
  for (let tick = 1; tick <= 72; tick++) {
    drag.move(800 + 600 * Math.sin(tick / 10), 500 + 70 * Math.cos(tick / 5), tick * 8);
    check(drag.step(.008));
  }
  assert.ok(drag.end(72 * 8));
  for (let i = 0; i < 270 && !drag.settled; i++) check(drag.step(1 / 60));
  assert.ok(drag.settled);
});
