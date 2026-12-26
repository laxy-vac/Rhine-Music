import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setMusicAlbums } from '../src/data.ts';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(id, ctx, next) {
  if (ctx.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(id)) id += '.ts';
  return next(id, ctx);
} });
const { musicApplication: app } = await import('../src/music-application-state.ts');
const catalog = await import('../src/music-catalog.ts');
const shelves = await import('../src/music-catalog-shelves.ts');
const { musicArraySelectionCell } = await import('../src/music-array-layout.ts');
const { rulerWindowStart } = await import('../src/music-ruler.ts');
hooks.deregister();

const album = id => ({ id, title: 'Shared title', artist: 'Example', genreId: 'g', rawGenres: [], folder: '',
  tracks: Array.from({length: 45}, (_, i) => ({ id: `t${i}`, albumId: id, title: `Track ${i}`, trackNumber: i+1, artist: 'Example' })) });

test('layout-only changes reuse the ordered catalog and preserve physical and logical positions', () => {
  setMusicAlbums([album('remote')]);
  app.configureView({ layout: 'array', show: 'tracks', group: 'genre', sort: 'az' });
  const version = catalog.getMusicCatalogVersion();
  const matrix = shelves.getMusicLayoutSlots('array');
  const key = [...matrix.keys()][23];
  const ruler = shelves.getMusicRulerItems(shelves.getMusicGroupPosition(key).group);
  assert.equal(ruler.length, 45);
  assert.equal(ruler.at(23).index, catalog.getMusicEntryByKey(key).index);
  assert.equal(ruler.at(-1), undefined);
  assert.equal(ruler.at(45), undefined);
  catalog.focusMusicEntry(key);
  app.setGridPage(2);
  app.configureView({layout: 'shelf'});
  assert.equal(app.gridPage, 2);
  const finite = shelves.getMusicLayoutSlots('shelf');
  assert.equal(catalog.getMusicCatalogVersion(), version);
  assert.equal(shelves.getMusicGroupPosition(key).slot, 23);
  const finiteRuler = shelves.getMusicRulerItems(shelves.getMusicGroupPosition(key).group);
  assert.equal(finiteRuler.key, ruler.key);
  assert.deepEqual(finiteRuler.at(23), ruler.at(23));
  assert.deepEqual(shelves.getMusicEntryLocation(key), {shelf: 1, slot: 3});
  assert.deepEqual(finite.get(key), {lane:1, row:15, order:23});
  assert.deepEqual(matrix.get(key), {lane:0, row:35, order:23});
  assert.equal(shelves.navigateMusicEntry(0, 'row', 1).key, [...matrix.keys()][24]);
  app.configureView({layout: 'grid', gridPageSize: 50});
  assert.equal(app.gridPage, 0);
  assert.equal(catalog.getMusicCatalogVersion(), version);
  app.configureView({layout: 'array'});
  assert.equal(shelves.getMusicLayoutSlots('array'), matrix);
  assert.equal(shelves.getMusicLayoutSlots('shelf'), finite);
  assert.equal(catalog.getMusicFocusedEntry(0).key, key);
  const ids = catalog.getMusicCatalogRecords(); ids.length = 0;
  assert.deepEqual(catalog.getMusicCatalogRecords(), [0]);
  app.configureView({}, 'Track 24');
  assert.notEqual(catalog.getMusicCatalogVersion(), version);
  assert.notEqual(shelves.getMusicRulerItems(catalog.getMusicCatalogGroups()[0]).key, ruler.key);
  assert(!shelves.getMusicLayoutSlots('shelf').has(key));
  assert.notEqual(shelves.getMusicLayoutSlots('array'), matrix);
  app.configureView({show:'albums'}, '');
  assert.equal(shelves.getMusicLayoutSlots('shelf').size, 1);
  setMusicAlbums([album('local')]);
  assert.deepEqual([...shelves.getMusicLayoutSlots('shelf').keys()], ['local']);
});

test('entering a large group resolves only the actual requested ruler marks', () => {
  app.configureView({layout:'array',show:'albums'}, '');
  setMusicAlbums([album('one'),album('two')]);
  const reads = [];
  const entryKeys = new Proxy(new Array(50000), {get(target,key) {
    if (key === 'length') return target.length;
    reads.push(key);
    return +key % 2 ? 'one' : 'two';
  }});
  const group = {key:'virtual',name:'Virtual',entryKeys};
  const items = shelves.getMusicRulerItems(group);
  assert.equal(items.length, 50000);
  assert.deepEqual(reads, []);
  assert.equal(items.at(49143).index, catalog.getMusicEntryByKey('one').index);
  assert.equal(items.at(49144).index, catalog.getMusicEntryByKey('two').index);
  assert.deepEqual(reads, ['49143','49144']);
  assert.equal(shelves.getMusicRulerItems(group), items);
  assert.equal(shelves.getMusicRulerItems().length, 0);
});

test('a logical register can wrap and change groups without replacing a finite rack preference', () => {
  app.configureView({layout:'shelf', show:'tracks', group:'genre', sort:'az'}, '');
  setMusicAlbums([album('one'), {...album('two'),genreId:'h'}]);
  const [records, other] = shelves.getMusicCatalogShelves('array');
  const entry = catalog.focusMusicEntry(records.entryKeys.at(-1));
  assert.equal(shelves.navigateMusicEntry(entry.recordIndex,'row',1),undefined);
  assert.equal(shelves.navigateMusicEntry(entry.recordIndex,'row',1,'array').key,records.entryKeys[0]);
  assert.equal(shelves.navigateMusicEntry(entry.recordIndex,'lane',1,'array').key,other.entryKeys[0]);
  assert.equal(shelves.getMusicRecordLocation(entry.recordIndex).slot,4);
  assert.equal(app.view.layout,'shelf');
  assert.equal(app.spatialLayout,'shelf');
});

test('the finite ARRAY ruler stops at both ends while MATRIX retains the physical occurrence', () => {
  for (const count of [1, 7, 12, 13, 20, 45, 50000]) {
    for (const row of [0, Math.floor(count / 2), count - 1]) {
      const start = rulerWindowStart(row, count, false);
      assert.ok(start >= 0 && start <= row && row < start + 12);
      assert.ok(start + Math.min(count, 12) <= count);
    }
    assert.equal(rulerWindowStart(count - 1, count, false), Math.max(0, count - 12));
  }
  assert.equal(rulerWindowStart(-1, 50000, true), -6);
  assert.equal(rulerWindowStart(50000, 50000, true), 49995);
  assert.equal(rulerWindowStart(3, 7, true), 0);
});

test('coalesced navigation keeps integer cycles and the row reached through intermediate lanes', () => {
  app.configureView({ layout: 'array', show: 'albums', group: 'genre', sort: 'az' }, '');
  const groups = sizes => setMusicAlbums(sizes.flatMap((n, lane) => Array.from({length:n}, (_, row) => {
    const title = `${lane}-${String(row).padStart(2,'0')}`;
    return { ...album(title), title, genreId: `g${lane}`, tracks: [] };
  })));
  function move(from, lane, row, axis, direction) {
    const key = shelves.getMusicCatalogShelves('array')[lane].entryKeys[row];
    const target = catalog.focusMusicEntry(key);
    return musicArraySelectionCell(target.recordIndex, from, { axis, direction });
  }
  const initial = {lane:0, row:12};
  groups([2, 3]);
  assert.equal(move(initial, 0, 1, 'row', 3).row, 15);
  assert.equal(move(initial, 0, 1, 'row', -5).row, 7);
  assert.equal(move(initial, 1, 0, 'lane', 5).lane, 5);
  groups([50, 50, 50]);
  const middle = move(initial, 1, 20, 'lane', 1);
  const last = move(middle, 2, 30, 'lane', 1);
  assert.equal(middle.row, 32);
  assert.equal(last.row, 42);
  const target = catalog.getMusicEntryByKey(last.foobarEntryKey);
  assert.deepEqual(musicArraySelectionCell(target.recordIndex, initial, {cell:last}), last);
});

test('lateral artwork lookahead follows remembered rows without moving the cursor or crossing finite ends', () => {
  const albums = Array.from({length:3},(_,i)=>({...album(`lane${i}`),genreId:`g${i}`}));
  setMusicAlbums(albums);
  for (const layout of ['array','shelf']) {
    app.configureView({layout,show:'tracks',group:'genre',sort:'az'},'');
    const lanes=shelves.getMusicCatalogShelves();assert.ok(lanes.length>=3);
    const first=lanes[0].entryKeys[3], second=lanes[1].entryKeys[6];
    const source=catalog.focusMusicEntry(first);
    shelves.getMusicEntryLocation(second);
    assert.equal(shelves.peekMusicLaneKey(0,1),second);
    assert.equal(shelves.peekMusicLaneKey(0,-1),layout==='array'?lanes.at(-1).entryKeys[0]:undefined);
    assert.equal(shelves.peekMusicLaneKey(lanes.length,1),layout==='array'?second:undefined);
    assert.equal(catalog.getMusicFocusedEntry(source.recordIndex).key,first);
    assert.equal(shelves.navigateMusicEntry(source.recordIndex,'lane',1).key,second);
    assert.equal(shelves.peekMusicLaneKey(1,-1),first);
  }
});
