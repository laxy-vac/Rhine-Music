import assert from 'node:assert/strict';
import test from 'node:test';
import { Mesh } from 'three';
import { CoverAtlas, coverRecordForEntry } from '../src/cover-atlas.ts';
import { CoverDecodeQueue } from '../src/cover-decode-queue.ts';

const record = (id, url = `/${id}`) => ({ id, title: `Album ${id}`, album: { id, coverUrl: url } });

// Exercise the production loader, leases and Three textures without a browser,
// network or audio library. Track paint inputs, not simulated GPU timings.
function fixture(t, count = 32) {
  const pending = new Map(), starts = [], uploads = [];
  class TestImage {
    naturalWidth = 1600;
    naturalHeight = 800;
    decode() {
      const deferred = Promise.withResolvers();
      starts.push(this.src);
      pending.set(this.src, deferred);
      return deferred.promise;
    }
  }
  function canvas() {
    const target = { draws: 0, getContext: () => context };
    const context = {
      setTransform() {}, fillRect() {}, beginPath() {}, arc() {}, stroke() {},
      clearRect() { target.art = undefined; target.text = []; },
      fillText(text) { target.text.push(text); },
      drawImage(source, ...rect) {
        target.art = source.src ?? source.art;
        target.rect = rect;
        target.draws++;
      },
    };
    return target;
  }
  const globals = { document: { baseURI: 'https://synthetic.invalid/', createElement: canvas }, Image: TestImage, HTMLImageElement: TestImage };
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const atlas = new CoverAtlas(count, 8192, 8);
  const renderer = { initTexture(texture) { uploads.push({ texture, version: texture.version }); } };
  const finish = async (url, fail = false) => {
    const deferred = pending.get(url);
    assert.ok(deferred, `expected pending ${url}`);
    pending.delete(url);
    if (fail) deferred.reject(new Error('synthetic decode failure'));
    else deferred.resolve();
    await new Promise(resolve => setImmediate(resolve));
  };
  t.after(() => {
    atlas.dispose();
    for (const name of Object.keys(globals)) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  });
  return { atlas, renderer, uploads, starts, finish };
}

test('deferred frames upload the latest decoded pixels per physical tile even after repeated same-slot replacements', async t => {
  const { atlas, renderer, finish } = fixture(t, 2);
  atlas.atlasVersion = atlas.atlas.version;
  const copies = [];
  renderer.copyTextureToTexture = (src, dst, _, at) => copies.push([src.image.art, at.x, at.y]);
  atlas.setSlot(0, record('a'));
  atlas.setSlot(1, record('b'));
  await finish('/a'); await finish('/b');
  atlas.setSlot(0, record('c'));
  atlas.setSlot(0, record('d'));
  await finish('/d'); await finish('/c');
  atlas.flushUploads(renderer);
  const x = slot => atlas.contentTiles.atlasSlotAt(slot) * 256;
  assert.deepEqual(copies.sort((a, b) => a[0].localeCompare(b[0])), [['/b', x(1), 0], ['/d', x(0), 0]]);
});

test('a queued neighbour cannot consume the selection slot; reversal promotes the latest coalesced URL', async t => {
  const { starts, finish } = fixture(t);
  const q = new CoverDecodeQueue();
  const request = (url, priority) => q.request(url, priority, (image, full) => ({ url: image.source.src, full }));
  for (let i = 0; i < 5; i++) request(`/tile${i}`, 'tile');
  const neighbour = request('/nearby', 'nearby');
  assert.equal(starts.length, 5);
  const selected = request('/nearby', 'selected');
  assert.equal(selected, neighbour);
  assert.equal(starts[5], '/nearby');
  const first = request('/a', 'selected');
  const second = request('/b', 'selected');
  const third = request('/c', 'selected');
  assert.equal(request('/b', 'selected'), second);
  await finish('/nearby');
  assert.equal(starts[6], '/b');
  await finish('/b');
  assert.deepEqual(await second, { url: '/b', full: true });
  assert.equal(starts[7], '/a', 'returning covers still drain in order');
  q.clear();
  assert.equal(await first, undefined);
  assert.equal(await third, undefined);
  assert.equal(q.size, 0);
});

test('reversals cancel unstarted predictions but preserve tile, independent warm-up and selected owners', async t => {
  const { atlas, starts, finish } = fixture(t);
  for (let i = 0; i < 5; i++) atlas.setSlot(i, record(`busy${i}`));
  const predict = id => atlas.predict(record(id), () => true);
  predict('abandoned');
  atlas.setSlot(5, record('shared'));
  predict('shared');
  assert.equal(atlas.pendingImages.has('/abandoned'), false);
  predict('independent');
  const independent = atlas.prepareSelection(record('independent'));
  predict('next');
  assert.equal(starts.length, 5);
  await finish('/busy0');
  assert.equal(starts.at(-1), '/independent');
  await finish('/independent'); await independent;
  assert.equal(starts.at(-1), '/next');
  const selected = atlas.select(record('next'));
  await finish('/next'); await selected;
  assert.equal(starts.filter(url => url === '/next').length, 1);
  assert.equal(atlas.selected.material.map.image.art, '/next');
  assert.equal(starts.at(-1), '/shared');
  await finish('/shared');
  assert.equal(atlas.contentTiles.keyAt(5), atlas.imageKey('/shared'));
  assert.equal(atlas.decodedImages.has('/shared'), false, 'downgraded tile needs no large copy');
  assert.equal(starts.includes('/abandoned'), false);
});

test('a revoked in-flight prediction can finish its tile without displacing a full-size cover', async t => {
  const { atlas, finish } = fixture(t);
  atlas.predict(record('old'), () => true);
  atlas.setSlot(0, record('old'));
  const selected = atlas.select(record('current'));
  await finish('/current'); await selected;
  await finish('/old');
  assert.equal(atlas.contentTiles.keyAt(0), atlas.imageKey('/old'));
  assert.equal(atlas.decodedImages.has('/old'), false);
  assert.equal(atlas.selected.material.map.image.art, '/current');
});

test('cold lifts share one neutral GPU print but keep distinct failure, tile and lease identities', async t => {
  const { atlas, finish } = fixture(t);
  atlas.setSlot(0, record('a'));
  const first = atlas.select(record('a'));
  const neutral = atlas.selected.material.map, version = neutral.version;
  const second = atlas.select(record('b'));
  assert.equal(atlas.selected.material.map, neutral);
  assert.equal(neutral.version, version);
  assert.deepEqual(neutral.image.text, []);
  assert.equal(neutral.image.width, 1024);
  await finish('/a'); await first;
  assert.equal(atlas.contentTiles.keyAt(0), atlas.imageKey('/a'));
  assert.equal(atlas.decodedImages.has('/a'), false);
  assert.equal(atlas.selected.material.map, neutral);
  await finish('/b', true); await second;
  assert.notEqual(atlas.selected.material.map, neutral);
  assert.equal(atlas.selected.material.map.image.text[0], 'Album b');
  const third = atlas.select(record('c'));
  assert.equal(atlas.selected.material.map, neutral);
  await finish('/c'); await third;
  assert.equal(atlas.selected.material.map.image.art, '/c');
  assert.equal(neutral.image.art, undefined);
  assert.equal(neutral.version, version);
});

test('obsolete queued selections neither starve a reversal nor cancel a returning cover', async t => {
  const { atlas, starts, finish } = fixture(t);
  for (let i = 0; i < 5; i++) atlas.setSlot(i, record(`busy${i}`));
  const current = atlas.select(record('first'));
  const pinned = atlas.select(record('pinned'));
  const mesh = new Mesh(); atlas.snapshot(mesh);
  const obsolete = atlas.select(record('obsolete'));
  atlas.setSlot(6, record('reversed'));
  const old = atlas.select(record('reversed'));
  const latest = atlas.select(record('last'));
  assert.equal(atlas.pendingImages.has('/obsolete'), false);
  assert(atlas.pendingImages.has('/pinned') && atlas.pendingImages.has('/reversed'));
  await finish('/first'); await Promise.all([current, obsolete]);
  assert.equal(starts.at(-1), '/last');
  await finish('/last'); await latest;
  assert.equal(starts.at(-1), '/pinned');
  await finish('/pinned'); await pinned;
  assert.equal(mesh.material.map.image.art, '/pinned');
  await finish('/busy1'); await finish('/reversed'); await old;
  assert.equal(atlas.decodedImages.has('/reversed'), false);
  assert.equal(atlas.contentTiles.keyAt(6), atlas.imageKey('/reversed'));
  assert.equal(atlas.selected.material.map.image.art, '/last');
  mesh.userData.releaseCoverTexture(); mesh.material.dispose();
});

test('shrinking the physical pool detaches retired waiters, not shared owners, and re-entry restores UVs', async t => {
  const { atlas, starts, finish } = fixture(t, 432);
  atlas.setSlot(0, record('shared'));
  for (let i = 1; i < 4; i++) atlas.setSlot(i, record(`busy${i}`));
  atlas.setSlot(180, record('old-active'));
  atlas.setSlot(270, record('shared'));
  atlas.setSlot(431, record('retired'));
  atlas.setSlot(12, record('visible'));
  atlas.trimSlots(432);
  atlas.trimSlots(180);
  atlas.trimSlots(180);
  for (const slot of [180, 270, 431]) {
    assert.equal(atlas.slotKeys[slot], undefined);
    assert.equal(atlas.contentTiles.atlasSlotAt(slot), undefined);
    assert.equal(atlas.waitingUrls[slot], undefined);
  }
  assert.deepEqual([...atlas.waitingSlots.get('/shared')], [0]);
  assert.equal(atlas.pendingImages.has('/retired'), false);
  atlas.dirtySlots.clear();
  await finish('/old-active');
  assert.equal(atlas.dirtySlots.size, 0, 'late retired tile cannot publish an upload');
  assert.equal(starts.at(-1), '/visible');
  await finish('/shared');
  const tile = atlas.contentTiles.atlasSlotAt(0);
  assert.equal(atlas.contentTiles.keyAt(0), atlas.imageKey('/shared'));
  atlas.setSlot(270, record('shared'));
  assert.equal(atlas.contentTiles.atlasSlotAt(270), tile);
  const uv = atlas.array.geometry.getAttribute('coverTile');
  assert.deepEqual([...uv.array.slice(270 * 4, 271 * 4)], [...uv.array.slice(0, 4)]);
  atlas.trimSlots(0);
  assert.equal(atlas.contentTiles.atlasSlotAt(0), undefined);
  assert.equal(atlas.contentTiles.atlasSlotAt(270), undefined);
  assert.equal(atlas.waitingSlots.size, 0);
  atlas.setSlot(431, record('shared'));
  assert.equal(atlas.contentTiles.atlasSlotAt(431), tile, 'unused pixels are still reusable');
  atlas.reset(); atlas.trimSlots(0);
  assert.equal(atlas.contentTiles.size, 0);
  atlas.dispose(); atlas.trimSlots(0);
});

test('a warmed cover is selected synchronously with no replacement, repaint or second upload', async t => {
  const { atlas, renderer, uploads, finish, starts } = fixture(t);
  const a = record('a'), b = record('b');
  const previous = atlas.select(a);
  await finish('/a'); await previous;
  const current = atlas.selected.material.map;
  const near = atlas.prepareSelection(b);
  atlas.prepareSelectionTexture(b, renderer);
  assert.equal(uploads.length, 0, 'no speculative placeholder');
  await finish('/b'); await near;
  atlas.prepareSelectionTexture(b, renderer);
  atlas.prepareSelectionTexture(record('shared', '/b'), renderer);
  assert.equal(atlas.selected.material.map, current);
  assert.equal(atlas.selectedRecord, a);
  assert.equal(uploads.length, 1);
  const { texture, version } = uploads[0];
  assert.equal(texture.image.width, 1024);
  assert.equal(texture.image.height, 1024);
  assert.deepEqual(texture.image.rect, [8, 260, 1008, 504]);
  assert.equal(texture.anisotropy, 8);
  assert.equal(texture.generateMipmaps, true);
  const selection = atlas.select(b);
  assert.equal(atlas.selected.material.map, texture);
  await selection;
  assert.equal(texture.image.draws, 1);
  assert.equal(texture.version, version);
  assert.deepEqual(starts, ['/a', '/b']);
});

test('a full lease pool never recycles returning art; clears preserve live leases and invalidate pending cache fills', async t => {
  const { atlas, renderer, uploads, finish } = fixture(t, 2);
  for (const id of ['a', 'b', 'c']) {
    const decoding = atlas.prepareSelection(record(id)); await finish(`/${id}`); await decoding;
  }
  await atlas.select(record('a'));
  const outgoing = new Mesh(); atlas.snapshot(outgoing);
  const pinned = outgoing.material.map;
  await atlas.select(record('b'));
  atlas.prepareSelectionTexture(record('c'), renderer);
  assert.equal(uploads.length, 0);
  assert.equal(pinned.image.art, '/a');
  assert.equal(atlas.selected.material.map.image.art, '/b');
  outgoing.userData.releaseCoverTexture(); outgoing.material.dispose();
  atlas.prepareSelectionTexture(record('c'), renderer);
  assert.equal(uploads[0].texture, pinned);
  assert.equal(pinned.image.art, '/c');
  const stale = atlas.prepareSelection(record('d'));
  atlas.clearPreparedSelections();
  await finish('/d'); await stale;
  atlas.prepareSelectionTexture(record('d'), renderer);
  assert.equal(uploads.length, 1);
  assert.equal(atlas.snapshotTextures.size, 1);
  assert.equal(atlas.selected.material.map.image.art, '/b');
});

test('late decoder cannot promote old artwork into the edited URL, including an active return', async t => {
  const { atlas, finish } = fixture(t);
  const a = record('a');
  atlas.setSlot(0, record('b')); await finish('/b'); // low-resolution tile only
  const old = atlas.select(a);
  a.album.coverUrl = '/b';
  const returning = new Mesh(); atlas.snapshot(returning);
  const latest = atlas.select(a);
  await finish('/a'); await old;
  assert.equal(returning.material.map.image.art, '/a');
  assert.equal(atlas.selected.material.map.image.art, '/b');
  assert.equal(atlas.selectedSnapshotLease.value.decodedImage, undefined);
  await finish('/b'); await latest;
  assert.equal(atlas.selected.material.map.image.art, '/b');
  assert.equal(returning.material.map.image.art, '/a');
  returning.userData.releaseCoverTexture(); returning.material.dispose();
});

test('TRACKS isolates distinct artwork, coalesces the same URL and keeps album fallback titles', async t => {
  const { atlas, finish, starts, uploads, renderer } = fixture(t);
  const album = record('collection', undefined); delete album.album.coverUrl;
  const entry = (id, url) => ({ albumId: album.id, record: { ...album, id, title: `Song ${id}` }, track: { coverUrl: url } });
  const a = entry('one', '/red'), b = entry('two', '/blue');
  const red = coverRecordForEntry(a, album), blue = coverRecordForEntry(b, album);
  assert.equal(red, coverRecordForEntry(a, album));
  assert.equal(coverRecordForEntry(entry('three'), album), album);
  assert.equal(coverRecordForEntry(a, undefined), undefined);
  assert.equal(album.album.coverUrl, undefined);
  atlas.setSlot(0, red); atlas.setSlot(1, blue); atlas.setSlot(2, coverRecordForEntry(entry('four', '/red'), album));
  const selected = atlas.select(red);
  await finish('/blue'); await finish('/red'); await selected;
  assert.deepEqual(starts, ['/red', '/blue']);
  assert.equal(atlas.contentTiles.atlasSlotAt(0), atlas.contentTiles.atlasSlotAt(2));
  assert.notEqual(atlas.contentTiles.atlasSlotAt(0), atlas.contentTiles.atlasSlotAt(1));
  assert.equal(atlas.selected.material.map.image.art, '/red');
  atlas.prepareSelectionTexture(album, renderer);
  await atlas.select(album);
  assert.equal(atlas.selected.material.map, uploads[0].texture);
  assert.equal(atlas.selected.material.map.image.text[0], 'Album collection');
  a.track.coverUrl = '/changed';
  assert.equal(coverRecordForEntry(a, album).album.coverUrl, '/changed');
  assert.equal(red.album.coverUrl, '/red');
});

test('failed and obsolete decodes do not publish textures; failed uploads release their lease', async t => {
  const { atlas, finish, uploads, renderer } = fixture(t);
  const r = record('fail');
  const failed = atlas.prepareSelection(r); await finish('/fail', true); await failed;
  atlas.prepareSelectionTexture(r, renderer);
  assert.equal(uploads.length, 0);
  await atlas.select(r);
  assert.equal(atlas.selected.material.map.image.text[0], r.title);
  const old = atlas.prepareSelection(record('old'));
  atlas.reset(); await finish('/old'); await old;
  assert.equal(atlas.decodedImages.size, 0);
  assert.equal(atlas.snapshotTextures.size, 0);
  assert.throws(() => atlas.prepareSelectionTexture({ title: 'No image' }, { initTexture() { throw new Error('upload'); } }), /upload/);
  atlas.clearPreparedSelections();
  assert.equal(atlas.snapshotTextures.size, 0);
});

test('a predicted lifted print uses eight correctly oriented regions, then reuses the full mipmapped texture', async t => {
  const { atlas, renderer, finish } = fixture(t);
  const stripes = [];
  let reserved, version;
  Object.assign(renderer, {
    getContext: () => ({ isContextLost: () => false }), properties: { has: t => t === reserved },
    initTexture(texture) { reserved = texture; version = texture.version; },
    copyTextureToTexture(src, dst, _, at) { stripes.push([src.image.art, ...src.image.rect, at.x, at.y, dst === reserved]); },
  });
  const active = atlas.selected.material.map, item = record('full');
  atlas.predict(item, () => true);
  atlas.advancePrediction(renderer); assert.equal(reserved, undefined);
  await finish('/full'); atlas.advancePrediction(renderer);
  assert.equal(reserved.source.dataReady, true);
  for (let i = 0; i < 6; ++i) atlas.advancePrediction(renderer);
  assert.equal(atlas.hasPrediction, false);
  assert.deepEqual(stripes, [0, 128, 256, 384, 512, 640, 768, 896]
    .map(y => ['/full', 0, y, 1024, 128, 0, 0, 1024, 128, 0, 896-y, true]));
  assert.equal(atlas.selected.material.map, active);
  await atlas.select(item);
  assert.equal(atlas.selected.material.map, reserved);
  assert.equal(reserved.version, version); assert.equal(reserved.generateMipmaps, true);
  assert.equal(reserved.image.width, 1024); assert.equal(reserved.image.height, 1024);
});

test('early select, failed transfer, context change, invalidation or reset cannot expose a partial cover', async t => {
  const { atlas, renderer, finish, uploads } = fixture(t);
  let lost = false, valid = true, failed = false, copies = 0;
  Object.assign(renderer, { getContext: () => ({ isContextLost: () => lost }), properties: { has: () => true },
    copyTextureToTexture() { if (failed) throw Error('unavailable'); copies++; } });
  for (const reason of ['early', 'error', 'lost', 'invalid', 'reset']) {
    const item = record(reason);
    valid = true; failed = lost = false;
    atlas.predict(item, () => valid); await finish(`/${reason}`);
    atlas.advancePrediction(renderer); atlas.advancePrediction(renderer);
    const { texture, version } = uploads.at(-1);
    if (reason === 'reset') { atlas.reset(); assert.equal(atlas.snapshotTextures.size, 0); break; }
    if (reason !== 'early') {
      failed = reason === 'error'; lost = reason === 'lost'; valid = reason !== 'invalid';
      atlas.advancePrediction(renderer);
    }
    await atlas.select(item);
    assert.equal(atlas.hasPrediction, false);
    assert.equal(atlas.selected.material.map, texture);
    assert(texture.source.dataReady && texture.version > version, 'force complete upload before use');
    assert.equal(texture.image.art, `/${reason}`);
  }
  assert.equal(copies, 10);
});

test('re-predict an interrupted CPU print without repainting, borrowing a live lease or exposing partial mipmaps', async t => {
  const { atlas, renderer, finish, starts, uploads } = fixture(t);
  const stripes = [];
  Object.assign(renderer, { getContext: () => ({ isContextLost: () => false }), properties: { has: () => true },
    copyTextureToTexture(src, dst, _, at) { stripes.push([src.image.art, at.y]); } });
  const item = record('c');
  atlas.predict(item, () => true); await finish('/c');
  atlas.advancePrediction(renderer); atlas.advancePrediction(renderer);
  const { texture, version } = uploads[0];
  await atlas.select({ title: 'Reversed' });
  assert(texture.version > version, 'partial data must still carry the full-upload fallback');
  atlas.predict(item, () => true);
  const entry = atlas.snapshotTextures.get(atlas.imageKey('/c'));
  const pin = atlas.snapshotTextures.retain(entry);
  atlas.advancePrediction(renderer);
  assert.equal(uploads.length, 1, 'a newly acquired lease prevents speculative overwrite');
  assert.equal(entry.references, 1);
  pin.release();
  atlas.predict(item, () => true);
  for (let i = 0; i < 5; i++) atlas.advancePrediction(renderer);
  assert.equal(atlas.hasPrediction, false);
  assert.deepEqual(starts, ['/c']);
  assert.equal(uploads.length, 2);
  assert.equal(uploads[1].texture, texture);
  assert.equal(texture.image.draws, 1);
  assert.deepEqual(stripes, [896, 768, 896, 768, 640, 512, 384, 256, 128, 0].map(y => ['/c', y]));
  await atlas.select(item);
  assert.equal(atlas.selected.material.map, texture);
  assert.equal(texture.version, uploads[1].version);
  const outgoing = new Mesh(); atlas.snapshot(outgoing);
  await atlas.select({ title: 'Next' });
  atlas.predict(item, () => true); atlas.advancePrediction(renderer);
  assert.equal(uploads.length, 2);
  assert.equal(outgoing.material.map, texture);
  outgoing.userData.releaseCoverTexture(); outgoing.material.dispose();
});
