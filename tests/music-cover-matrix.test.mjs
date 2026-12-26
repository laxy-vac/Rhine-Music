import assert from 'node:assert/strict';
import test from 'node:test';
import { CoverDecodeQueue } from '../src/cover-decode-queue.ts';

function fixture(t) {
  const starts = [], decodes = new Map();
  class Image {
    naturalWidth = 1024;
    naturalHeight = 1024;
    decode() {
      starts.push(this.src);
      const deferred = Promise.withResolvers();
      if (!decodes.has(this.src)) decodes.set(this.src, []);
      decodes.get(this.src).push(deferred);
      return deferred.promise;
    }
  }
  const globals = { document: { baseURI: 'https://fixture.invalid/' }, Image, HTMLImageElement: Image };
  const saved = Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis, globals);
  const q = new CoverDecodeQueue();
  const request = (name, priority) => q.request(name, priority, (image, full) => [image?.source.src, full]);
  const finish = async name => {
    const d = decodes.get(name)?.shift();
    assert.ok(d, `decoder not running: ${name}`);
    d.resolve();
    await new Promise(resolve => setImmediate(resolve));
  };
  t.after(async () => {
    q.clear();
    for (const list of decodes.values()) for (const d of list) d.resolve();
    await new Promise(resolve => setImmediate(resolve));
    for (const name of Object.keys(globals)) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  });
  return { q, request, starts, finish };
}

test('MATRIX lookahead leaves a neighbour and a selection slot, and precedes waiting tiles', async t => {
  const { request, starts, finish } = fixture(t);
  for (let i = 0; i < 3; i++) request(`tile${i}`, 'tile');
  request('ahead3', 'lookahead');
  request('later', 'tile');
  request('ahead4', 'lookahead');
  assert.deepEqual(starts, ['tile0', 'tile1', 'tile2', 'ahead3']);
  request('next', 'prediction');
  request('now', 'selected');
  assert.deepEqual(starts.slice(4), ['next', 'now']);
  for (const name of ['next', 'now', 'tile1']) await finish(name);
  assert.equal(starts.at(-1), 'ahead4');
  assert(!starts.includes('later'));
});

test('revocation cancels only unstarted, unowned work and restores five ordinary tile decoders', async t => {
  const { q, request, starts, finish } = fixture(t);
  for (let i = 0; i < 4; i++) request(`tile${i}`, 'tile');
  const stale = request('stale', 'lookahead');
  const wanted = request('needed', 'lookahead');
  assert.equal(wanted, request('needed', 'tile'));
  q.cancelLookahead('stale', false);
  assert.equal(await stale, undefined);
  assert.equal(starts.length, 4);
  q.cancelLookahead('needed', true);
  assert.equal(starts[4], 'needed');
  await finish('needed');
  assert.deepEqual(await wanted, ['needed', false]);
  assert(!starts.includes('stale'));
});

test('a promoted lookahead keeps its single full decode through reversal, both queued and active', async t => {
  const { q, request, starts, finish } = fixture(t);
  const active = request('active', 'tile');
  assert.equal(active, request('active', 'lookahead'));
  for (let i = 0; i < 4; i++) request(`tile${i}`, 'tile');
  assert.equal(starts.length, 4);
  const next = request('next', 'lookahead');
  assert.equal(next, request('next', 'prediction'));
  q.cancelLookahead('next', false);
  assert.equal(starts[4], 'next');
  assert.equal(active, request('active', 'selected'));
  q.cancelLookahead('active', false);
  const picked = request('picked', 'lookahead');
  assert.equal(picked, request('picked', 'selected'));
  q.cancelLookahead('picked', true);
  assert.equal(starts[5], 'picked');
  for (const [name, result] of [['active', active], ['picked', picked], ['next', next]]) {
    await finish(name);
    assert.deepEqual(await result, [name, true]);
    assert.equal(starts.filter(item => item === name).length, 1);
  }
});

test('active stale lookahead drops only its full copy; reset cannot steal the new same-URL job', async t => {
  const { q, request, finish, starts } = fixture(t);
  const old = request('old', 'lookahead');
  q.cancelLookahead('old', false);
  await finish('old');
  assert.deepEqual(await old, ['old', false]);
  const stale = request('same', 'lookahead');
  q.clear();
  const replacement = request('same', 'lookahead');
  assert.equal(await stale, undefined);
  await finish('same');
  assert(q.has('same'));
  assert.equal(replacement, request('same', 'nearby'));
  q.cancelLookahead('same', false);
  await finish('same');
  assert.deepEqual(await replacement, ['same', true]);
  assert.equal(q.size, 0);
  for (let i = 0; i < 5; i++) request(`tile${i}`, 'tile');
  assert.equal(starts.at(-1), 'tile4');
});
