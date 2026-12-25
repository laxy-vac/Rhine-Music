import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { MUSIC_SHELF_VIEW } from '../src/music-display-layout.ts';

// Use the renderer's real label, format predicates and geometry. Resolve the
// Vite asset prefix and the fallback uploader's TS parameter properties in Node.
const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(name)) name += '.ts';
    if (name === './asset-url.ts') return { shortCircuit: true, url: 'data:text/javascript,export const assetUrl=path=>path' };
    return next(name, context);
  },
  load(url, context, next) {
    if (url !== src + 'music-paper-atlas-upload.ts') return next(url, context);
    const source = next(url, { ...context, format: 'module' }).source;
    return { format: 'module', source: ts.transpileModule(Buffer.from(source).toString(), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText };
  },
});
const { CaseAlbumInfo } = await import('../src/rhine-album-info.ts');
const { LOOP_COLUMNS } = await import('../src/archive-loop.ts');
hooks.deregister();

async function labels(t) {
  const ctx = {
    save() {}, restore() {}, beginPath() {}, rect() {}, clip() {}, clearRect() {}, setTransform() {},
    fillRect() {}, drawImage() {}, fillText() {}, measureText: () => ({ width: 80 }),
    getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
  };
  globalThis.document = { createElement: () => ({ getContext: () => ({ ...ctx }) }) };
  globalThis.Image = class {
    naturalWidth = 1; naturalHeight = 1;
    set src(value) { queueMicrotask(() => this.onload()); }
  };
  const info = new CaseAlbumInfo(LOOP_COLUMNS * MUSIC_SHELF_VIEW.slots,
    { sourceScale: 1, label: { x: 0, y: 0, z: .1, width: 1, height: .5 } });
  t.after(() => { info.dispose(); delete globalThis.document; delete globalThis.Image; });
  await info.ready;
  info.setVisibility(true);
  return info;
}

const dsd = () => ({ lossless: true, format: 'DSF', sampleRate: 2822400 });
const pcm = () => ({ lossless: true, format: 'FLAC', sampleRate: 96000, bitsPerSample: 24 });
const cd = () => ({ lossless: true, format: 'FLAC', sampleRate: 44100, bitsPerSample: 16 });

test('TRACKS rebinds 20-item continuation shelves without rescanning source formats', async t => {
  const info = await labels(t), reads = [0, 0, 0];
  const records = [dsd, pcm, cd].map((make, index) => ({ id: `album-${index}`, album: {
    tracks: Array.from({ length: 512 }, () => ({ ...make(), get lossless() { reads[index]++; return true; } })),
  } }));
  const kinds = info.arrayBadge.geometry.getAttribute('rhineBadgeType');
  function bind(lane) {
    for (let slot = 0; slot < kinds.count; slot++) {
      const index = (lane * MUSIC_SHELF_VIEW.slots + slot) % records.length;
      info.setSlot(slot, records[index], index);
      assert.equal(kinds.getX(slot), [3, 1, 0][index]);
      assert.equal(info.arrayLabel.userData.numberText[slot], `NO.00${index + 1}`);
    }
  }
  bind(0);
  const first = [...reads];
  assert.ok(first.every(n => n > 0 && n <= 512 * 3));
  for (const lane of [1, 2, 3, 2, 1, 0]) bind(lane);
  assert.deepEqual(reads, first, 'including the negative result for CD');
  info.clearPreparedSelections();
  bind(1);
  assert.ok(reads.every((n, i) => n > first[i]));
});

test('refresh invalidates positive and negative badges, even for in-place changes outside the pool', async t => {
  const info = await labels(t), tracks = [dsd(), dsd()], record = { id: 'a', album: { tracks } };
  const badge = info.arrayBadge.geometry.getAttribute('rhineBadgeType');
  info.setSlot(0, record, 0);
  info.setSlot(1, record, 0);
  info.select(record, 0);
  assert.equal(badge.getX(0), 3);
  const number = info.arrayLabel.geometry.getAttribute('rhineNumber'), version = number.version;
  tracks[1].lossless = false;
  info.refresh();
  assert.deepEqual([badge.getX(0), badge.getX(1), info.selectedBadge.visible], [0, 0, false]);
  tracks.splice(0, 2, pcm());
  info.refresh();
  assert.deepEqual([badge.getX(0), badge.getX(1), info.selectedBadge.userData.badgeType], [1, 1, 1]);
  assert.equal(number.version, version);
  const replacement = { id: 'a', album: { tracks: [cd()] } };
  info.setSlot(0, replacement, 0);
  info.setSlot(1, replacement, 0);
  info.select(replacement, 0);
  assert.equal(badge.getX(1), 0);
  tracks[0] = dsd();
  info.refresh();
  info.setSlot(0, record, 0);
  assert.equal(badge.getX(0), 3, 'off-window edits are visible on the next bind');
  replacement.album.tracks[0] = pcm();
  info.select(replacement, 0);
  assert.equal(info.selectedBadge.userData.badgeType, 1, 'standalone selection sees edits without refresh');
});
