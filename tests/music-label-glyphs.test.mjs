import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as T from 'three';
import ts from 'typescript';
import { defaultCaseSettings } from '../src/case-settings.ts';
import { MusicArrayAppearance } from '../src/music-array-appearance.ts';
import { MusicInstanceDrawList } from '../src/music-instance-draw-list.ts';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(name)) name += '.ts';
    if (name === './asset-url.ts') return { shortCircuit: true, url: 'data:text/javascript,export const assetUrl=path=>path' };
    return next(name, context);
  },
  load(url, context, next) {
    // The original atlas uploader uses parameter properties, not erasable TS.
    if (url !== src + 'music-paper-atlas-upload.ts') return next(url, context);
    const source = next(url, { ...context, format: 'module' }).source;
    return { format: 'module', source: ts.transpileModule(Buffer.from(source).toString(), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText };
  },
});
const { CaseAlbumInfo } = await import('../src/rhine-album-info.ts');
const { formatLabelNumber } = await import('../src/archive-label.ts');
const { packLabelNumber } = await import('../src/music-label-glyphs.ts');
hooks.deregister();

const layout = { sourceScale: 1, label: { x: 1, y: 2, z: .1, width: 1, height: .75 } };
const dsd = { id: 'test', album: { tracks: [{ lossless: true, sampleRate: 2822400, format: 'DSF' }] } };
const examples = [[0, '001'], [98, '099'], [99, '100'], [998, '999'], [999, '1000'], [9999, '10000'],
  [10000, '10001'], [999999, '1000000'], [16777216, '16777217'], [1234567890123455, '1234567890123456'],
  [Number.MAX_SAFE_INTEGER, '9007199254740992'], [undefined, '---'], [-1, '---'], [NaN, '---'], [1.5, '---']];
function unpack(code) {
  let text = '';
  for (let i = 0; i < code[3]; i++) text += '0123456789-'[(code[Math.floor(i / 6)] >>> (4 * (i % 6))) & 15];
  return text;
}

test('display numbers survive Float32 storage, including leading zeros and six-nibble boundaries', () => {
  const code = new T.Vector4();
  for (const [index, expected] of examples) {
    const text = formatLabelNumber(index);
    assert.equal(text, `NO.${expected}`);
    assert.equal(unpack(new Float32Array(packLabelNumber(text, code).toArray())), expected);
  }
});

// Observe canvas commands and supply deterministic synthetic glyph coverage;
// this exercises Three's real geometry, material hooks and resource lifetime, not pixels.
function canvasFixture(t, restricted = false) {
  const log = { paints: 0, canvases: [] };
  globalThis.document = { createElement(tag) {
    assert.equal(tag, 'canvas');
    const calls = [];
    const context = {
      save() {}, restore() {}, setTransform() {}, clip() {}, beginPath() {}, rect() {}, clearRect() {},
      fillRect(...args) { log.paints++; calls.push([this.fillStyle, ...args]); },
      drawImage(...args) { log.paints++; calls.push(['image', ...args.slice(1)]); },
      fillText(text, x, y) { log.paints++; calls.push([text, x, y, this.font]); },
      measureText(text) { return { width: text === 'NO.' ? 205 : text === '1' ? 55 : 80 }; },
      getImageData(x, y, width, height) {
        if (restricted) throw new Error('readback denied');
        const data = new Uint8ClampedArray(width * height * 4);
        for (const [text, x, y] of calls) data[4 * ((y - 1) * width + x) + 3] = text.charCodeAt(0);
        return { data };
      },
    };
    const canvas = { calls, getContext: () => context };
    log.canvases.push(canvas);
    return canvas;
  } };
  globalThis.Image = class {
    complete = true; naturalWidth = 310; naturalHeight = 145;
    set src(value) { queueMicrotask(() => this.onload()); }
  };
  t.after(() => { delete globalThis.document; delete globalThis.Image; });
  return log;
}
function shaderFor(mesh) {
  const shader = { ...T.ShaderLib.basic, uniforms: {} };
  mesh.material.onBeforeCompile(shader);
  return shader;
}
function snapshot(info) {
  const group = new T.Group(), label = info.selectedLabel.clone();
  group.add(label);
  info.snapshot(group);
  return label;
}

test('a moving pool, focus, idle preparation and metadata refresh do not repaint or resubmit textures', async t => {
  const log = canvasFixture(t), info = new CaseAlbumInfo(768, layout, 8192, 8);
  await info.ready;
  info.setVisibility(true);
  const rows = new MusicArrayAppearance(new T.Color());
  rows.prepare(info.arrayLabel, false, true);
  const pool = shaderFor(info.arrayLabel), focus = shaderFor(info.selectedLabel).uniforms;
  assert.match(pool.vertexShader, /attribute highp vec4 rhineNumber/);
  assert.match(pool.fragmentShader, /textureGrad\(uRhineDigits/);
  assert.match(pool.fragmentShader, /musicArrayBayer/);
  assert.match(pool.fragmentShader, /musicPackRowTint/);
  const paper = info.arrayLabel.material.map, digits = focus.uRhineDigits.value;
  assert.equal(info.selectedLabel.material.map, paper);
  assert.equal(pool.uniforms.uRhineDigits.value, digits);
  assert.equal(paper.colorSpace, T.SRGBColorSpace);
  assert.equal(digits.minFilter, T.LinearMipmapLinearFilter);
  assert.equal(digits.image.depth, 11);
  assert.equal(digits.format, T.RedFormat);
  assert.equal(focus.uRhineInk.value.getHex(), 0x171713);
  assert.ok(paper.image.calls.some(c => c[0] === '#e6e2d9'));
  assert.ok(paper.image.calls.some(c => c[0] === 'NO.' && c[3] === 'bold 130px MiSans, sans-serif'));
  assert.ok(paper.image.calls.some(c => c.join() === 'image,790,242,210,98'));
  assert.ok(log.canvases.every(canvas => canvas.width <= 1024));
  const before = [log.paints, paper.version, digits.version, log.canvases.length];
  const renderer = { initTexture() { assert.fail('unexpected upload'); } };
  const attribute = info.arrayLabel.geometry.getAttribute('rhineNumber');
  for (let i = 0; i < 768; i++) {
    const [index, text] = examples[i % examples.length];
    info.setSlot(i, dsd, index);
    info.select(dsd, index);
    info.prepareSelection(i, renderer);
    info.flushUploads(renderer);
    assert.equal(unpack(focus.rhineNumber.value.toArray()), text);
    assert.equal(unpack(attribute.array.subarray(i * 4, i * 4 + 4)), text);
  }
  const list = new MusicInstanceDrawList(), order = [767, 0, 431, 6, 729, 52];
  list.render([info.arrayLabel], order, () => {
    const packed = info.arrayLabel.geometry.getAttribute('rhineNumber');
    assert.notEqual(packed, attribute);
    order.forEach((slot, i) => assert.equal(unpack(packed.array.subarray(i * 4, i * 4 + 4)), examples[slot % examples.length][1]));
  });
  list.dispose();
  assert.equal(info.arrayLabel.geometry.getAttribute('rhineNumber'), attribute);
  const record = structuredClone(dsd);
  info.setSlot(0, record, 0);
  info.select(record, 0);
  assert.equal(info.selectedBadge.userData.badgeType, 3);
  record.album.tracks[0] = { lossless: true, format: 'FLAC', sampleRate: 96000, bitsPerSample: 24 };
  const version = attribute.version;
  info.refresh();
  assert.equal(info.arrayBadge.geometry.getAttribute('rhineBadgeType').getX(0), 1);
  assert.equal(info.selectedBadge.userData.badgeType, 1);
  assert.equal(attribute.version, version);
  info.clearPreparedSelections();
  assert.deepEqual([log.paints, paper.version, digits.version, log.canvases.length], before);
  paper.anisotropy = 2;
  info.flushUploads(renderer);
  assert.equal(digits.anisotropy, 2);
  info.dispose();
});

test('returning labels retain their number and generation across font load, selection, clear and disposal', async t => {
  canvasFixture(t);
  const info = new CaseAlbumInfo(0, layout);
  info.select(dsd, 98);
  const before = snapshot(info), live = shaderFor(info.selectedLabel).uniforms;
  const original = live.uRhineDigits.value;
  let releases = 0;
  for (const texture of [before.material.map, original]) texture.addEventListener('dispose', () => releases++);
  await info.ready;
  assert.notEqual(live.uRhineDigits.value, original);
  info.select(dsd, 999);
  const after = snapshot(info);
  for (const texture of [after.material.map, live.uRhineDigits.value]) texture.addEventListener('dispose', () => releases++);
  info.select(dsd, 123456);
  info.clearPreparedSelections();
  assert.equal(unpack(shaderFor(before).uniforms.rhineNumber.value.toArray()), '099');
  assert.equal(shaderFor(before).uniforms.uRhineDigits.value, original);
  assert.equal(unpack(shaderFor(after).uniforms.rhineNumber.value.toArray()), '1000');
  assert.equal(unpack(live.rhineNumber.value.toArray()), '123457');
  assert.equal(releases, 0);
  before.userData.releaseRhineInfoTexture();
  before.userData.releaseRhineInfoTexture();
  assert.equal(releases, 2);
  info.dispose();
  assert.equal(releases, 2);
  after.userData.releaseRhineInfoTexture();
  assert.equal(releases, 4);
  before.material.dispose(); after.material.dispose();
});

test('Punk contain, pivot, transform and visibility survive a geometry swap and the diagnostic map', async t => {
  canvasFixture(t);
  const info = new CaseAlbumInfo(2, layout, 4096, 4, 'punk');
  await info.ready;
  info.setVisibility(true);
  info.setSlot(1, dsd, 9999);
  info.select(dsd, 9999);
  info.setLayout({ ...layout, label: { ...layout.label, x: 2 } });
  const attr = info.arrayLabel.geometry.getAttribute('rhineNumber');
  assert.equal(unpack(attr.array.subarray(4)), '10000');
  const { uRhineFrame, uRhineRunWidth, rhineNumber } = shaderFor(info.selectedLabel).uniforms;
  assert.equal(uRhineFrame.value.y * 768, (768 - 440) / 2 + 230);
  assert.ok((uRhineFrame.value.x + uRhineRunWidth.value) * 1024 < 790);
  const model = new T.Group(), plate = new T.Mesh(new T.PlaneGeometry());
  plate.userData.casePart = 'label';
  model.add(plate);
  const appearance = defaultCaseSettings().appearances.punk;
  appearance.transforms = { label: { visible: false, offset: [1, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  info.applyAppearance(appearance, model);
  for (const mesh of [info.selectedLabel, info.arrayLabel]) {
    assert.equal(mesh.visible, false);
    assert.deepEqual(mesh.geometry.userData.casePartPivot, [0, 0, 0]);
    assert.ok(Math.abs(mesh.geometry.boundingBox.getCenter(new T.Vector3()).x - 3) < 1e-5);
  }
  assert.equal(info.selectedBadge.visible, false);
  info.labelResidencyEnabled = false;
  info.select(dsd, 0);
  assert.equal(rhineNumber.value.w, 0);
  assert.ok(info.selectedLabel.material.map.image.calls.some(c => c[0] === 'NO.001'));
  info.labelResidencyEnabled = true;
  info.select(dsd, 0);
  assert.equal(unpack(rhineNumber.value.toArray()), '001');
  assert.equal(info.selectedLabel.material.map, info.arrayLabel.material.map);
  info.dispose();
});

for (const limit of [512, 4096]) test(`original tile and leased selection fallback (${limit === 512 ? 'small GL limit' : 'readback denied'})`, async t => {
  canvasFixture(t, limit === 4096);
  const info = new CaseAlbumInfo(4, layout, limit);
  await info.ready;
  info.setSlot(3, dsd, 999);
  info.select(dsd, 999);
  assert.equal(info.arrayLabel.geometry.getAttribute('rhineTile').count, 4);
  assert.ok(info.arrayLabel.material.map.image.width <= limit);
  assert.ok(info.selectedLabel.material.map.image.calls.some(c => c[0] === 'NO.1000'));
  const old = snapshot(info);
  let released = false;
  old.material.map.addEventListener('dispose', () => { released = true; });
  info.select(dsd, 1000);
  info.clearPreparedSelections();
  assert.equal(released, false);
  old.userData.releaseRhineInfoTexture();
  info.clearPreparedSelections();
  assert.equal(released, true);
  old.material.dispose(); info.dispose();
});
