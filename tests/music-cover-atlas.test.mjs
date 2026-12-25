import assert from 'node:assert/strict';
import test from 'node:test';
import { WebGLRenderer } from 'three';
import { CoverAtlas } from '../src/cover-atlas.ts';

// Use the installed Three renderer for allocation, binding, copy and mipmap
// decisions. The command sink below needs neither a browser nor a GPU.
function fixture(t, count = 2) {
  const commands = [], blits = [];
  const ctx = { setTransform() {}, clearRect() {}, fillRect() {}, drawImage(...args) { blits.push(args); },
    fillText() {}, beginPath() {}, arc() {}, stroke() {} };
  const canvas = { width: 1, height: 1, addEventListener() {}, removeEventListener() {} };
  const globals = { document: { createElement: () => ({ getContext: () => ctx }) }, self: { cancelAnimationFrame() {} } };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    globalThis[name] = value;
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else delete globalThis[name]; });
  }
  let token = 0;
  const noop = () => {};
  const gl = new Proxy({
    canvas, getContextAttributes: () => ({ alpha: false }), getExtension: () => null,
    getShaderPrecisionFormat: () => ({ precision: 23 }), isContextLost: () => false,
    createTexture: () => ({}), createFramebuffer: () => ({}),
    getParameter(id) {
      if (id === gl.VERSION) return 'WebGL 2.0';
      if (id === gl.VIEWPORT || id === gl.SCISSOR_BOX) return [0, 0, 1, 1];
      if (id === gl.MAX_TEXTURE_SIZE) return 8192;
      return 0;
    },
    texStorage2D(_, levels, format, width, height) { commands.push(['allocate', levels, width, height]); },
    texSubImage2D(...args) {
      const image = args.at(-1);
      commands.push(['upload', args[2], args[3], image.width, image.height]);
    },
    generateMipmap() { commands.push(['mips']); },
  }, {
    get(target, key) {
      if (key in target) return target[key];
      return target[key] = /^[A-Z]/.test(key) ? ++token : noop;
    },
  });
  const renderer = new WebGLRenderer({ canvas, context: gl });
  const atlas = new CoverAtlas(count, 8192, 8);
  t.after(() => { atlas.dispose(); renderer.dispose(); });
  commands.length = 0;
  return { atlas, renderer, commands, blits };
}

test('an ARRAY burst uploads every ready tile once without copying it back out of the CPU atlas', t => {
  const { atlas, renderer, commands, blits } = fixture(t, 729);
  atlas.flushUploads(renderer);
  assert.deepEqual(commands, [['allocate', 1, 6912, 6912], ['upload', 0, 0, 6912, 6912]]);
  const sources = new Set();
  for (let wave = 0; wave < 3; wave++) {
    commands.length = blits.length = 0;
    for (let i = 0; i < 17; i++) atlas.setSlot(i, { title: `Burst ${wave}:${i}` });
    assert.equal(commands.length, 0, 'do not bypass the frame submission fence');
    atlas.flushUploads(renderer);
    atlas.flushUploads(renderer);
    assert.equal(blits.length, 17, 'only the CPU restoration copies are necessary');
    assert.equal(new Set(blits.map(([source]) => source)).size, 17);
    for (const [source] of blits) sources.add(source);
    assert.equal(sources.size, 17, 'reuse the same staging storage across frames');
    assert.deepEqual(commands, Array.from({ length: 17 }, (_, i) => {
      const slot = wave * 17 + i;
      return ['upload', slot % 27 * 256, (26 - Math.floor(slot / 27)) * 256, 256, 256];
    }));
  }
});

test('oversized batches and cache clears upload all remaining tiles from the correct atlas offsets', t => {
  const { atlas, renderer, commands, blits } = fixture(t, 32);
  atlas.flushUploads(renderer);
  commands.length = 0;
  for (let i = 0; i < 32; i++) atlas.setSlot(i, { title: `Overflow ${i}` });
  atlas.flushUploads(renderer);
  assert.equal(atlas.stagedTiles.length, 24);
  assert.equal(commands.length, 32);
  assert.deepEqual(blits.filter(([src]) => src === atlas.atlasCanvas).map(args => args.slice(1)),
    Array.from({ length: 8 }, (_, i) => [(8 + i) * 256, 256, 256, 256, 0, 0, 256, 256]));
  commands.length = blits.length = 0;
  atlas.setSlot(0, { title: 'Rebound' });
  atlas.clearPreparedSelections();
  assert.equal(atlas.stagedTiles.length, 0);
  atlas.flushUploads(renderer);
  assert.deepEqual(commands, [['upload', 0, 256, 256, 256]]);
  assert.equal(blits.at(-1)[0], atlas.atlasCanvas);
  atlas.setSlot(0, { title: 'Obsolete' });
  atlas.reset();
  commands.length = 0;
  atlas.flushUploads(renderer);
  assert.deepEqual(commands, []);
});

test('four frames each upload two 128-row stripes, with one final mip rebuild, also on recycled storage', async t => {
  const { atlas, renderer, commands } = fixture(t);
  for (let i = 0; i < 5; i++) {
    const record = { title: `Synthetic ${i}` };
    atlas.predict(record, () => true);
    atlas.advancePrediction(renderer);
    const texture = atlas.prediction.lease.value.texture;
    const version = texture.version;
    if (i < 2) assert.deepEqual(commands[0], ['allocate', 11, 1024, 1024]);
    else assert(!commands.some(([kind]) => kind === 'allocate'));
    commands.length = 0;
    for (let j = 0; j < 4; j++) {
      atlas.advancePrediction(renderer);
      assert.equal(commands.filter(([kind]) => kind === 'upload').length, (j + 1) * 2);
      assert.equal(atlas.hasPrediction, j < 3);
      assert.equal(texture.version, version);
      assert.equal(texture.generateMipmaps, true);
    }
    await atlas.select(record);
    assert.equal(atlas.selected.material.map, texture);
    renderer.initTexture(texture);
    assert.deepEqual(commands, [
      ...[896, 768, 640, 512, 384, 256, 128, 0].map(y => ['upload', 0, y, 1024, 128]), ['mips'],
    ]);
    commands.length = 0;
  }
});

test('an interrupted stripe restores sampling and forces a complete upload before first use', async t => {
  const { atlas, renderer, commands } = fixture(t);
  const record = { title: 'Early' };
  atlas.predict(record, () => true);
  atlas.advancePrediction(renderer);
  const texture = atlas.prediction.lease.value.texture;
  const copy = renderer.copyTextureToTexture.bind(renderer);
  commands.length = 0;
  renderer.copyTextureToTexture = (...args) => {
    if (commands.length) throw new Error('interrupted second transfer');
    copy(...args);
  };
  atlas.advancePrediction(renderer);
  assert.deepEqual(commands, [['upload', 0, 896, 1024, 128]]);
  assert.equal(texture.generateMipmaps, true);
  assert.equal(atlas.hasPrediction, false);
  commands.length = 0;
  await atlas.select(record);
  renderer.initTexture(atlas.selected.material.map);
  assert.deepEqual(commands, [['upload', 0, 0, 1024, 1024], ['mips']]);
});

test('a changed texture version cannot be reallocated with only level zero', t => {
  const { atlas, renderer, commands } = fixture(t);
  atlas.predict({ title: 'Changed sampling' }, () => true);
  atlas.advancePrediction(renderer);
  const texture = atlas.prediction.lease.value.texture;
  texture.anisotropy = 1;
  texture.needsUpdate = true;
  commands.length = 0;
  atlas.advancePrediction(renderer);
  assert.deepEqual(commands[0], ['allocate', 11, 1024, 1024]);
  assert.equal(texture.generateMipmaps, true);
});
