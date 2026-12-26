import assert from 'node:assert/strict';
import test from 'node:test';
import { damp } from '../src/motion.ts';
import { MusicArrayCaseMotion, arrayNeighborLift, arrayHoverLift, ARRAY_SELECTED_BELL_LIFT } from '../src/music-array-motion.ts';
import { MUSIC_ARRAY_VIEW as M, MUSIC_SHELF_VIEW as S } from '../src/music-display-layout.ts';
import { setMusicAlbums } from '../src/data.ts';
import './music-layout-fixture.mjs'; // load the same catalog and renderer imports without a window

const { musicApplication: app } = await import('../src/music-application-state.ts');
const { getMusicCatalogShelves } = await import('../src/music-catalog-shelves.ts');
const { musicSpatialCell, musicShelfPoolCell } = await import('../src/music-spatial-layout.ts');
const { LOOP_COLUMNS } = await import('../src/archive-loop.ts');

// Retain the old order and separate key/address maps as an independent oracle.
function expected(states, pool, selected, returns, level, hover, dt, reduced) {
  const entries = [...pool, selected, ...returns.map(o => o.cell)].filter(c => c.foobarEntryKey);
  const hovered = entries.find(c => c.lane === selected.lane && c.foobarEntryKey === hover);
  const seen = new Set(), values = new Map();
  for (const { foobarEntryKey: key, lane, row } of entries) {
    if (seen.has(key)) continue;
    seen.add(key);
    const active = lane === selected.lane;
    const rise = key === selected.foobarEntryKey ? ARRAY_SELECTED_BELL_LIFT : arrayNeighborLift(row - selected.row, level);
    const target = active ? rise + (hovered ? arrayHoverLift(row - hovered.row) : 0) : 0;
    const state = states.get(key) ?? { value: target, velocity: 0 };
    if (reduced) { state.value = target; state.velocity = 0; }
    else damp(state, target, active ? 13 : 7, dt);
    states.set(key, state);
    values.set(`${lane}:${row}`, Math.max(0, state.value));
  }
  for (const key of states.keys()) if (!seen.has(key)) states.delete(key);
  return (lane, row) => {
    const lo = Math.floor(row), hi = Math.ceil(row);
    const a = values.get(`${lane}:${lo}`) ?? 0, b = values.get(`${lane}:${hi}`) ?? 0;
    return lo === hi ? a : a * (hi - row) + b * (row - lo);
  };
}

test('ARRAY reads the live catalog pool, selection and returns in order across reversals, filters and rebinds', () => {
  const albums = Array.from({ length: 244 }, (_, i) => {
    const id = `album-${i}`, artist = `Artist ${i % 4}`;
    const tracks = [0, 1].map(n => ({ albumId: id, id: `${id}-${n}`, title: `Track ${i}-${n}`, artist, trackNumber: n + 1 }));
    return { id, title: `Album ${i}`, artist, genreId: `genre-${i % 2}`, folder: '', tracks, rawGenres: [] };
  });
  setMusicAlbums(albums);
  app.configureView({ layout: 'shelf', group: 'genre', sort: 'az', show: 'albums' }, '');
  const motion = new MusicArrayCaseMotion(), states = new Map(), returns = [], pool = [];
  let last;
  for (let f = 0; f < 220; f++) {
    if (f === 70) app.configureCatalogFilters({ artists: ['Artist 1'] });
    if (f === 105) { app.configureCatalogFilters({}); app.configureView({ show: 'tracks', group: 'artist' }); }
    if (f === 157) {
      app.configureView({ layout: 'array' }); motion.clear(); states.clear(); returns.length = 0; last = null;
      assert.equal(motion.sample(0, M.firstRow), 0);
      app.configureView({ layout: 'shelf' });
    }
    const shelves = getMusicCatalogShelves('shelf');
    if (f === 70) assert.ok(shelves.length > 0 && shelves.length < 5);
    const ordinal = Math.abs((f % 81) - 40) * 3;
    const lane = Math.min(shelves.length - 1, Math.floor(ordinal / S.slots));
    const row = M.firstRow + Math.min(shelves[lane].entryKeys.length - 1, ordinal % S.slots);
    const selected = musicSpatialCell({ lane, row }, true);
    // Keep the array identity while replacing its contents, as the display pool does.
    for (let i = 0; i < LOOP_COLUMNS * S.slots; i++) {
      pool[i] = musicSpatialCell(musicShelfPoolCell(i, Math.max(0, lane - f % 4), S.slots), true);
    }
    if (last) returns.push({ cell: last });
    if (returns.length > 37) returns.shift();
    last = selected;
    const level = ['full', 'reduced', 'basic', 'off'][f % 4];
    const hover = f % 3 ? returns.at(-1)?.cell.foobarEntryKey : selected.foobarEntryKey;
    const dt = (f % 6) / 180, reduced = f % 47 === 0;
    const sample = expected(states, pool, selected, returns, level, hover, dt, reduced);
    motion.stepScene(pool, selected, returns, level, hover, dt, reduced);
    for (let l = -1; l < 16; l++) for (let r = M.firstRow - 1; r <= M.firstRow + S.slots; r += .5)
      assert.equal(motion.sample(l, r), sample(l, r), `frame ${f}, ${l}:${r}`);
  }
});

test('address swaps and a retiring owner cannot detach a replacement or step a repeated key twice', () => {
  const motion = new MusicArrayCaseMotion(), states = new Map();
  const at = (foobarEntryKey, row) => ({ lane: 0, row, foobarEntryKey });
  const empty = at(undefined, 17), offscreen = at('outside', 46);
  const frames = [
    [at('a', 12), at('b', 13), empty], [at('b', 12), at('a', 13)],
    [at('a', 12), at('b', 12)], [at('a', 12)], [at('c', 12)], [],
  ];
  for (const cells of frames) {
    const selected = cells[0] ?? offscreen;
    const returns = [{ cell: at('outside', 46) }, { cell: at('outside', 47) }];
    const args = [cells, selected, returns, 'full', 'outside', 1 / 120, false];
    const sample = expected(states, ...args);
    motion.stepScene(...args);
    motion.stepScene([], empty, [], 'off', undefined, NaN, true);
    for (const row of [12, 12.25, 13, 17, 45.5, 46, 47]) assert.equal(motion.sample(0, row), sample(0, row));
  }
  motion.stepScene([], empty, [], 'off', undefined, 1, false);
  assert.equal(motion.sample(0, 46), 0);
});
