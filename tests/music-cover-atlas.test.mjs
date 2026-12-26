import assert from 'node:assert/strict';
import test from 'node:test';
import { WebGLRenderer } from 'three';
import { CoverAtlas } from '../src/cover-atlas.ts';

// Use the installed Three renderer for allocation, binding, copy and mipmap
// decisions. The command sink below needs neither a browser nor a GPU.
function fixture(t, count = 2) {
  const commands = [], blits = [], regions = [], unpack = new Map();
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
      return unpack.get(id) ?? 0;
    },
    pixelStorei(id, value) { unpack.set(id, value); },
    texStorage2D(_, levels, format, width, height) { commands.push(['allocate', levels, width, height]); },
    texSubImage2D(...args) {
      const image = args.at(-1);
      const [w, h] = args.length === 9 ? [args[4], args[5]] : [image.width, image.height];
      commands.push(['upload', args[2], args[3], w, h]);
      if (h !== image.height) regions.push({ image, row: unpack.get(gl.UNPACK_SKIP_ROWS),
        flip: unpack.get(gl.UNPACK_FLIP_Y_WEBGL), y: args[3], w, h });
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
  return { atlas, renderer, commands, blits, regions, unpack, gl };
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

test('a complete shelf and both neighbours stay resident across turns with bounded print storage',async t=>{
  const {atlas,renderer,commands}=fixture(t,432);
  assert.equal(atlas.snapshotTextures.capacity,22);
  for(let i=0;i<64;i++)atlas.cacheImage(`sheet${i}`,{source:{},width:1024,height:1024});
  assert.equal(atlas.decodedImages.size,48);
  assert.equal(atlas.decodedImages.keys().next().value,'sheet16');
  atlas.setVisibility(true,true);atlas.flushUploads(renderer);
  const items=Array.from({length:22},(_,i)=>({title:`Item ${i}`}));
  for(const item of items){await atlas.select(item);atlas.flushUploads(renderer)}
  const entries=[...atlas.snapshotTextures.entries.values()];commands.length=0;
  for(const item of [...items].reverse().concat(items)){
    await atlas.select(item);atlas.flushUploads(renderer);renderer.initTexture(atlas.selected.material.map);
  }
  assert.equal(commands.length,0);assert.equal(entries.length,22);
  for(const e of entries)assert.equal(atlas.snapshotTextures.peek(e.key),e);
});

test('an interrupted idle copy is completed by its real pick and cannot evict an existing entry',async t=>{
  const {atlas,renderer,commands}=fixture(t,2);atlas.setVisibility(true,true);atlas.flushUploads(renderer);
  const item={album:{coverUrl:'/api/artwork/test?v=000000000000000000000000'}};
  const url=item.album.coverUrl;
  atlas.prints.remember(url,new Blob(['fixture'],{type:'image/jpeg'}),1024,1024);
  atlas.cacheImage(url,{source:{},width:1024,height:1024});
  await atlas.select({title:'Previous'});atlas.flushUploads(renderer);commands.length=0;
  atlas.parkNeighbor(item);atlas.startParkedNeighbor();assert.equal(commands.length,0);
  atlas.advancePrediction(renderer);atlas.advancePrediction(renderer);
  assert.equal(commands.filter(c=>c[0]==='upload').length,2);
  await atlas.select(item);assert(!atlas.hasParkedNeighbors);atlas.flushUploads(renderer);
  assert.deepEqual(commands.filter(c=>c[0]==='upload').map(c=>c[2]),[896,768,640,512,384,256,128,0]);
  const key='/api/artwork/other?v=000000000000000000000001';
  atlas.prints.remember(key,new Blob(['other'],{type:'image/jpeg'}),1024,1024);
  atlas.parkNeighbor({album:{coverUrl:key}});assert(!atlas.hasParkedNeighbors);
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

test('fast wheel selections finish only the missing rows in the first admitted frame, including recycled storage', async t => {
  const { atlas, renderer, commands, blits, regions } = fixture(t);
  atlas.setVisibility(true, true);
  atlas.flushUploads(renderer);
  for (const frames of [-1, 0, 1, 2, 3, 4]) {
    const item = { title: `Lift ${frames}` };
    if (frames >= 0) {
      atlas.predict(item, () => true);
      for (let i = 0; i <= frames; i++) atlas.advancePrediction(renderer);
    }
    commands.length = 0;
    await atlas.select(item);
    const texture = atlas.selected.material.map;
    assert.deepEqual(commands, [], 'selection cannot bypass the submission fence');
    regions.length = blits.length = 0;
    atlas.flushUploads(renderer);
    const remaining = [896, 768, 640, 512, 384, 256, 128, 0].slice(Math.max(0, frames) * 2);
    assert.deepEqual(blits, [], 'never copy the selected canvas through an intermediate surface');
    assert.deepEqual(regions, remaining.map(y => ({ image: texture.image, row: y, flip: true, y, w: 1024, h: 128 })));
    assert(regions.every(r => r.image === texture.image));
    assert.notEqual(atlas.selectedStripe, texture);
    assert.notEqual(atlas.selectedStripe.source, texture.source);
    assert.equal(atlas.selectedStripe.image, null);
    assert.equal(renderer.properties.has(atlas.selectedStripe), false);
    assert.deepEqual(commands.filter(([kind]) => kind === 'upload'),
      remaining.map(y => ['upload', 0, y, 1024, 128]));
    if (remaining.length) assert.deepEqual(commands.at(-1), ['mips']);
    assert.equal(texture.generateMipmaps, true);
    commands.length = 0;
    renderer.initTexture(texture);
    atlas.flushUploads(renderer);
    assert.deepEqual(commands, [], 'all rows must already be resident before drawing');
  }
});

test('unflipped wheel fills read the original rows after an interrupted prediction', async t => {
  const { atlas, renderer, regions, commands } = fixture(t);
  atlas.setVisibility(true, true);
  atlas.selected.material.map.flipY = false;
  atlas.flushUploads(renderer);
  const item = { title: 'Straight rows' };
  atlas.predict(item, () => true);
  atlas.advancePrediction(renderer);
  atlas.advancePrediction(renderer);
  await atlas.select(item);
  commands.length = 0;
  atlas.flushUploads(renderer);
  assert.deepEqual(regions.map(r => [r.row, r.flip, r.y]), [256, 384, 512, 640, 768, 896].map(y => [y, false, y]));
  // r183 refreshes the version with dataReady=false before copying. Only the
  // last region may generate another mip chain, after every row is present.
  assert.deepEqual(commands, [['mips'], ...[256, 384, 512, 640, 768, 896]
    .map(y => ['upload', 0, y, 1024, 128]), ['mips']]);
  assert.equal(atlas.selectedStripe.image, null);
});

test('a throwing DOM upload restores unpack offsets, drops the borrowed canvas and retries the entire print', async t => {
  const { atlas, renderer, commands, gl, unpack } = fixture(t);
  atlas.setVisibility(true, true);
  atlas.flushUploads(renderer);
  await atlas.select({ title: 'DOM upload failure' });
  const texture = atlas.selected.material.map;
  const transfer = gl.texSubImage2D;
  let skip;
  gl.texSubImage2D = () => { skip = unpack.get(gl.UNPACK_SKIP_ROWS); throw new Error('source unavailable'); };
  atlas.flushUploads(renderer);
  gl.texSubImage2D = transfer;
  assert.equal(skip, 896);
  for (const key of [gl.UNPACK_ROW_LENGTH, gl.UNPACK_IMAGE_HEIGHT, gl.UNPACK_SKIP_PIXELS, gl.UNPACK_SKIP_ROWS, gl.UNPACK_SKIP_IMAGES])
    assert.equal(unpack.get(key), 0);
  assert.equal(atlas.selectedStripe.image, null);
  assert.equal(texture.generateMipmaps, true);
  commands.length = 0;
  renderer.initTexture(texture);
  assert.deepEqual(commands, [['upload', 0, 0, 1024, 1024], ['mips']]);
});

test('context or sampler changes, cache clear, diagnostic fallback and copy errors all retain a full first draw', async t => {
  const { atlas, renderer, commands } = fixture(t);
  atlas.setVisibility(true, true);
  atlas.flushUploads(renderer);
  for (const reason of ['storage', 'sampler', 'clear', 'error', 'registered proxy', 'disabled']) {
    const item = { title: reason };
    atlas.predict(item, () => true);
    atlas.advancePrediction(renderer);
    atlas.advancePrediction(renderer);
    await atlas.select(item);
    const texture = atlas.selected.material.map;
    const copy = renderer.copyTextureToTexture.bind(renderer);
    if (reason === 'storage') renderer.properties.remove(texture);
    if (reason === 'sampler') { texture.anisotropy = 2; texture.needsUpdate = true; }
    if (reason === 'clear') atlas.clearPreparedSelections();
    if (reason === 'registered proxy') renderer.properties.get(atlas.selectedStripe);
    if (reason === 'disabled') atlas.streamSelected = false;
    let writes = 0;
    if (reason === 'error') renderer.copyTextureToTexture = (...args) => {
      if (writes++) throw Error('interrupted wheel transfer');
      copy(...args);
    };
    commands.length = 0;
    atlas.flushUploads(renderer);
    assert.equal(writes, reason === 'error' ? 2 : 0);
    assert.equal(texture.generateMipmaps, true);
    assert.equal(texture.source.dataReady, true);
    assert.equal(atlas.selectedStripe.image, null);
    if (reason === 'registered proxy') renderer.properties.remove(atlas.selectedStripe);
    renderer.initTexture(texture);
    assert.deepEqual(commands.slice(-2), [['upload', 0, 0, 1024, 1024], ['mips']], reason);
    renderer.copyTextureToTexture = copy;
  }
});

function preparedPrint(atlas, id) {
  const coverUrl = `/synthetic/${id}`;
  const sheet = { width: 1024, height: 1024 };
  atlas.prints.deliver(coverUrl, sheet);
  return { item: { title: id, album: { coverUrl } }, sheet };
}

test('shared MATRIX/ARRAY prints allocate all levels but generate mips only after the last stripe', async t => {
  const { atlas, renderer, commands, regions, blits } = fixture(t, 2);
  atlas.setVisibility(true, true);
  atlas.flushUploads(renderer);
  const ys = [896, 768, 640, 512, 384, 256, 128, 0];
  // Direct pick, interrupted prediction (including just allocation), fully
  // prepared pick. Reuse the same two physical texture allocations throughout.
  for (const frames of [-1, 0, 1, 2, 3, 4]) {
    commands.length = regions.length = blits.length = 0;
    const { item, sheet } = preparedPrint(atlas, `print-${frames}`);
    if (frames >= 0) {
      atlas.predict(item, () => true);
      await Promise.resolve();
      atlas.advancePrediction(renderer);
      assert.equal(commands.length, frames === 0 ? 1 : 0, 'only a fresh storage allocation');
      for (let n = 1; n <= frames; n++) {
        atlas.advancePrediction(renderer);
        assert.equal(regions.length, n * 2);
        assert.equal(atlas.selectedStripe.image, null);
      }
    }
    const beforePick = commands.length;
    await atlas.select(item);
    const texture = atlas.selected.material.map, original = texture.mipmaps;
    assert.equal(texture.image, sheet);
    assert.equal(commands.length, beforePick, 'wait for an admitted frame');
    atlas.flushUploads(renderer);
    renderer.initTexture(texture);
    assert.equal(texture.mipmaps, original);
    assert.deepEqual(original, []);
    assert.equal(texture.generateMipmaps, true);
    assert.equal(texture.source.dataReady, true);
    assert.equal(blits.length, 0, 'prediction and selection both read the original worker sheet');
    assert.deepEqual(regions.map(r => [r.row, r.y, r.flip, r.image === sheet]), ys.map(y => [y, y, true, true]));
    assert.deepEqual(commands, [
      ...(frames < 1 ? [['allocate', 11, 1024, 1024]] : []),
      ...ys.map(y => ['upload', 0, y, 1024, 128]), ['mips'],
    ]);
  }
});

test('a failed native print reservation or predictive copy forces a complete first bind and restores state', async t => {
  const { atlas, renderer, commands, gl, unpack } = fixture(t);
  atlas.setVisibility(true, true);
  atlas.flushUploads(renderer);
  const init = renderer.initTexture, transfer = gl.texSubImage2D;
  for (const failure of ['allocation', 'second copy', 'storage changed']) {
    const { item } = preparedPrint(atlas, failure);
    atlas.predict(item, () => true);
    await Promise.resolve();
    commands.length = 0;
    let texture, mipmaps;
    renderer.initTexture = map => {
      texture = map;
      mipmaps = map.mipmaps;
      init.call(renderer, map);
      if (failure === 'allocation') throw Error('allocation interrupted after Three bound the texture');
    };
    atlas.advancePrediction(renderer);
    renderer.initTexture = init;
    assert.equal(texture.generateMipmaps, true);
    assert.equal(texture.source.dataReady, true);
    assert.deepEqual(texture.mipmaps, []);
    assert.notEqual(texture.mipmaps, mipmaps, 'do not retain the temporary level-zero descriptor');
    if (failure === 'storage changed') renderer.properties.remove(texture);
    if (failure === 'second copy') {
      let copies = 0;
      gl.texSubImage2D = (...args) => {
        if (++copies === 2) throw Error('copy interrupted');
        transfer(...args);
      };
    }
    atlas.advancePrediction(renderer);
    gl.texSubImage2D = transfer;
    assert.equal(atlas.hasPrediction, false);
    assert.equal(atlas.selectedStripe.image, null);
    if (failure === 'second copy') {
      assert.deepEqual(commands.filter(c => c[0] === 'upload'), [['upload', 0, 896, 1024, 128]]);
      assert.equal(unpack.get(gl.UNPACK_SKIP_ROWS), 0);
    }
    assert(!commands.some(c => c[0] === 'mips'));
    await atlas.select(item);
    assert.equal(atlas.selected.material.map, texture);
    atlas.flushUploads(renderer);
    renderer.initTexture(texture);
    assert.deepEqual(commands.slice(-2), [['upload', 0, 0, 1024, 1024], ['mips']]);
  }
});
