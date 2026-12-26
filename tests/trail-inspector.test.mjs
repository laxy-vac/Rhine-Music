import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import ts from 'typescript';
import { defaultCaseSettings } from '../src/case-settings.ts';
import { setMusicAlbums } from '../src/data.ts';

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
const { createTrailInspector } = await import('../src/trail-inspector.ts');
const { getMusicEntryByKey } = await import('../src/music-catalog.ts');
const { qualityPresets } = await import('../src/render-quality.ts');
hooks.deregister();

const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(t) {
  // Keep the real GLTF parser, coatings, labels and projection. Only substitute
  // transport, canvas rasterization, PMREM rendering and final GPU submission.
  const jobs = [];
  t.mock.method(GLTFLoader.prototype, 'loadAsync', function (path) {
    assert.match(path, /^assets\/(music-cd|punk-reference-case|archive-cassette)\.glb\?v=\w+$/);
    const { promise, resolve, reject } = Promise.withResolvers();
    jobs.push({ path, reject, finish: async () => {
      const bytes = await readFile(new URL('../public/' + path.split('?')[0], import.meta.url));
      resolve(await this.parseAsync(Uint8Array.from(bytes).buffer, ''));
      await flush();
    } });
    return promise;
  });
  t.mock.method(THREE.PMREMGenerator.prototype, 'fromScene', () => new THREE.WebGLRenderTarget(1, 1));
  globalThis.document = { createElement: () => ({ getContext: () => ({
    save() {}, restore() {}, setTransform() {}, clip() {}, beginPath() {}, rect() {}, clearRect() {},
    fillRect() {}, drawImage() {}, fillText() {},
  }) }) };
  globalThis.Image = class {
    complete = true; naturalWidth = 310; naturalHeight = 145;
    set src(value) { queueMicrotask(() => this.onload()); }
  };
  t.after(() => { delete globalThis.document; delete globalThis.Image; });
  setMusicAlbums(['A', 'B'].map(id => ({ id, title: id, artist: 'Test', genreId: 'g', tracks: [], rawGenres: [], folder: '' })));
  const settings = defaultCaseSettings();
  const quality = { ...qualityPresets.high };
  const events = { errors: [], requests: 0, draws: 0, released: 0 };
  const inspector = createTrailInspector({ settings: () => settings, quality: () => quality,
    invalidate: () => events.requests++, error: err => events.errors.push(err) });
  t.after(() => inspector.dispose());
  const stage = {};
  const renderer = {
    capabilities: { maxTextureSize: 4096, getMaxAnisotropy: () => 8 },
    shadowMap: { type: THREE.BasicShadowMap, enabled: false, needsUpdate: false },
    xr: { enabled: false }, transmissionResolutionScale: 0.7, toneMappingExposure: 1.08,
    getRenderTarget: () => stage, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    render(scene, camera) {
      events.draws++;
      scene.updateMatrixWorld(true);
      Object.assign(stage, { scene, camera });
    },
  };
  const a = new THREE.Texture({ width: 512, height: 512 }), b = new THREE.Texture({ width: 300, height: 600 });
  for (const t of [a, b]) {
    t.colorSpace = THREE.SRGBColorSpace;
    t.addEventListener('dispose', () => events.released++);
  }
  const draw = (key = 'A', props = {}) => inspector.render(renderer, {
    width: 780, height: 500, night: false, reduced: false, time: 0, dt: 1 / 60, shift: 0, total: 2,
    slots: [{ key, ordinal: key === 'A' ? 1 : 2, offset: 0, texture: key === 'A' ? a : b }], ...props,
  });
  const find = name => stage.scene.getObjectByName(name);
  return { inspector, settings, quality, renderer, events, jobs, a, b, stage, draw, find };
}

test('pending proof tracks the latest item; failure is bounded, and late geometry never revives a closed detail', async t => {
  const { inspector, settings, events, jobs, a, b, draw, find } = fixture(t);
  settings.structure = 'minimal';
  assert.equal(draw(), false);
  assert.equal(find('Unframed album proof').material.map, a);
  draw('B');
  assert.equal(jobs.length, 1);
  assert.equal(find('Unframed album proof').material.map, b);
  jobs[0].reject(new Error('missing local specimen'));
  await flush();
  draw('B');
  assert.equal(events.errors.length, 1);
  assert.equal(jobs.length, 1);
  draw('A');
  await jobs[1].finish();
  draw('A');
  assert.ok(find('Case_minimal'));
  assert.equal(find('Opaque album insert'), undefined);
  assert.equal(find('Mounted album print').material.map, a);
  settings.structure = 'punk';
  draw('B');
  inspector.dispose();
  const redraws = events.requests;
  const dispose = THREE.BufferGeometry.prototype.dispose;
  let released = 0;
  t.mock.method(THREE.BufferGeometry.prototype, 'dispose', function () {
    if (this.userData.caseOwned) released++;
    dispose.call(this);
  });
  await jobs[2].finish();
  inspector.rotate(1, 1); inspector.reset(); inspector.dispose();
  assert.ok(released > 0);
  assert.equal(events.requests, redraws);
  assert.equal(events.released, 0);
  assert.equal(inspector.pick(.5, .5), null);
});

test('native album window, custom coatings, bounded rotation, live album switch and shared renderer restoration', async t => {
  const { inspector, settings, events, renderer, jobs, a, b, stage, draw, find } = fixture(t);
  draw();
  await jobs[0].finish();
  draw();
  const model = find('Case_rhine'), sheet = find('Mounted album print');
  const { cover, insertThickness } = model.userData.caseLayout;
  assert.deepEqual(sheet.position.toArray(), [cover.x, cover.y, cover.z]);
  assert.deepEqual(sheet.scale.toArray(), [cover.width, cover.height, 1]);
  assert.equal(sheet.material.map, a);
  assert.equal(find('Opaque album insert').geometry.parameters.depth, insertThickness);
  assert.ok(model.children.some(child => child.userData.caseAlbumPresent));
  assert.equal(find('Unframed album proof').visible, false);
  assert.equal(inspector.pick(.5, .5), 0);
  assert.equal(inspector.pick(.001, .001), null);
  const pivot = model.parent.parent;
  const before = pivot.quaternion.clone();
  inspector.rotate(.37, -.23);
  draw('A', { width: 304, height: 780, reduced: true });
  assert.ok(before.angleTo(pivot.quaternion) > 1);
  const v = new THREE.Vector3();
  model.traverseVisible(mesh => {
    if (!mesh.isMesh) return;
    const attr = mesh.geometry.attributes.position;
    for (let i = 0; i < attr.count; i++) {
      v.fromBufferAttribute(attr, i).applyMatrix4(mesh.matrixWorld).project(stage.camera);
      if (!(Math.max(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)) < 1)) assert.fail(`clipped ${mesh.name}`);
    }
  });
  inspector.reset(); draw();
  assert.equal(pivot.quaternion.angleTo(new THREE.Quaternion()), 0);
  settings.appearances.rhine.surfaces.cover.opacityOverride = 0.43;
  draw('B', { night: true });
  assert.ok(find('Case_rhine') === model);
  assert.equal(model.children.find(child => child.userData.casePart === 'cover').material.opacity, .43);
  assert.equal(sheet.material.map, b);
  assert.equal(sheet.scale.x / sheet.scale.y, .5);
  assert.equal(find('Selected Rhine album label').userData.archiveIndex, getMusicEntryByKey('B').recordIndex);
  assert.equal(renderer.transmissionResolutionScale, .7);
  assert.equal(renderer.toneMappingExposure, 1.08);
  renderer.render = () => { throw new Error('injected GPU submission failure'); };
  assert.throws(() => draw('B'), /submission failure/);
  assert.deepEqual(renderer.shadowMap, { type: THREE.BasicShadowMap, enabled: false, needsUpdate: false });
  assert.equal(renderer.transmissionResolutionScale, .7);
  assert.equal(renderer.toneMappingExposure, 1.08);
  inspector.dispose();
  assert.equal(events.released, 0);
  assert.equal(events.errors.length, 0);
});
