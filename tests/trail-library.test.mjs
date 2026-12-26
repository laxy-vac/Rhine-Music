import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { instrumentWindow, registerWindow, selectionTravel, trailView, trailViews } from '../src/trail-layout.ts';
import { selectPreferenceFields } from '../desktop/app-storage.cjs';
import { TrailArtwork, trailCover } from '../src/trail-artwork.ts';
import { createObservatory } from '../src/trail-observatory.ts';
import { Texture, TextureLoader, Vector3 } from 'three';
import { qualityMarkup, syncQualityUI } from '../src/quality-settings.ts';
import { qualityPresets } from '../src/render-quality.ts';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(id, ctx, next) {
  return next(ctx.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(id) ? id + '.ts' : id, ctx);
} });
const style = await import('../src/music-style.ts');
const { normalizeCaseProfiles } = await import('../src/case-settings.ts');
const { musicBrowseControlsMarkup } = await import('../src/music-view-controls.ts');
const { defaultMusicViewSettings } = await import('../src/music-view-settings.ts');
hooks.deregister();

test('desktop handoff retains both projection choices and catalog filters when the shared grid is active', () => {
  const prefs = { view:{ layout:'grid' }, style:{ design:'lonetrail' }, spatialLayout:'shelf',
    catalogFilters:{ genres:['ambient'], order:['genres'] }, futurePunkPresets:[], archivePunkPresets:[] };
  for (const trailView of trailViews) {
    const stored = selectPreferenceFields({ ...prefs, trailView, library:{ albums:[] }, lastSearch:'not a preference' });
    assert.deepEqual(selectPreferenceFields(structuredClone(stored)), { ...prefs, trailView });
  }
  assert.deepEqual(selectPreferenceFields({ spatialLayout:'grid', trailView:'archive', catalogFilters:[] }), {});
  assert.deepEqual(selectPreferenceFields({style:{design:'rhine'}}), {style:{design:'rhine'}});
});

test('independent profiles do not resurrect retired designs or replace the shared layout', () => {
  const old = { rhine: { style: { dayPalette: 'original' }, mode: 'day' } };
  assert.equal(style.isMusicDesign('archive'), false);
  assert.equal(style.isMusicDesign('lonetrail'), true);
  const legacy = style.normalizeMusicStyle({ design: 'archive', dayPalette: 'soft' }, old);
  assert.equal(legacy.design, 'rhine'); assert.equal(legacy.dayPalette, 'original');
  const defaults = style.normalizeDesignProfiles(legacy, 'day');
  assert.equal(defaults.lonetrail.mode, 'night');
  const current = style.normalizeMusicStyle({ design: 'lonetrail', floor: 'real', arrayScale: 10 });
  const dual = style.normalizeDesignProfiles(current, 'night', old);
  assert.deepEqual(dual.rhine.style, legacy);
  assert.equal(dual.lonetrail.style.arrayScale, 1);
  const target = { dataset:{ theme: 'night' }, ownerDocument: { documentElement: { dataset: {} } } };
  style.applyStylePalette(target, current);
  assert.deepEqual(target.ownerDocument.documentElement.dataset, { theme: 'lonetrail', mode: 'dark' });
  assert.equal(target.dataset.design, legacy.caseStyle);
  assert.equal(target.dataset.family, 'lonetrail');
  const cases = normalizeCaseProfiles({ rhine: { structure: 'minimal' } });
  assert.equal(cases.lonetrail.structure, 'minimal');
  assert.notEqual(cases.rhine.appearances, cases.lonetrail.appearances);
  assert.equal(cases.archive.structure, 'punk');
  assert.equal(style.musicStyleMarkup(current,'night',false).match(/data-style-design=/g).length, 2);
  assert.equal(trailView('archive'),'fusion');
  const html = musicBrowseControlsMarkup(defaultMusicViewSettings);
  assert.equal(html.match(/data-trail-layout/g).length, 1);
  assert.deepEqual([...html.matchAll(/<option value="([a-z]+)"/g)].map(m=>m[1]), ['index','vault','observatory','fusion','grid']);
});

test('the register and film gate agree at short, even, odd and large group boundaries', () => {
  for (const n of [1, 2, 3, 8, 10, 11, 12, 20, 21, 10007]) {
    const keys = Array.from({ length:n }, (_,i)=>`album/track-${i}`);
    for (const cursor of new Set([0, Math.floor(n/2), n-1])) {
      for (const loop of [true,false]) {
        const slots = instrumentWindow(keys, cursor, loop);
        assert.equal(slots.find(s=>!s.offset).key,keys[cursor]);
        assert.equal(new Set(slots.map(s=>s.key)).size,slots.length);
        assert.ok(slots.length <= 11);
        if (loop) assert.equal(slots.length,Math.min(11,n));
        for (const slot of slots) {
          assert.equal(slot.key,keys[slot.ordinal-1]);
          assert.equal(slot.ordinal-1,loop ? (cursor+slot.offset+n)%n : cursor+slot.offset);
        }
      }
      const { start, end } = registerWindow(n, cursor, 8);
      assert.ok(start<=cursor && cursor<end && end<=n && end-start<=8);
    }
  }
  assert.deepEqual(instrumentWindow([],0,true),[]);
  assert.equal(selectionTravel(40,0,41,true),1);
  assert.equal(selectionTravel(0,40,41,true),-1);
  assert.equal(selectionTravel(0,40,41,false),40);
});

test('instrument settings project only actual edge modes, retaining the original 3D preference', t => {
  const old = globalThis.document;
  t.after(() => { if (old) globalThis.document = old; else delete globalThis.document; });
  const quality = Object.freeze({...qualityPresets.ultra});
  const html = qualityMarkup(quality, 'lonetrail', 'array', true, 'rhine');
  assert.doesNotMatch(html, /data-quality="(terminalLight|wave|depthOfField)"|value="smaa"/);
  assert.match(html, /value="msaa" selected/);
  const edge = {dataset:{quality:'antialias'}}, preset = {};
  globalThis.document = { documentElement: {dataset: {theme:'lonetrail'}}, querySelector: () => preset,
    querySelectorAll: q => q === '[data-quality]' ? [edge] : [] };
  syncQualityUI(quality,true);
  assert.equal(preset.value,'ultra'); assert.equal(edge.value,'msaa');
  globalThis.document.documentElement.dataset.theme='access';
  syncQualityUI(quality,true);
  assert.equal(edge.value,'smaa');
});

test('track-specific originals, URL sharing, late completion and release', t => {
  const images=[];
  const previous=globalThis.Image;
  globalThis.Image=class {
    naturalWidth=400; naturalHeight=620;
    constructor() {images.push(this);}
    removeAttribute() {this.src=undefined;}
  };
  t.after(()=>{if (previous)globalThis.Image=previous;else delete globalThis.Image;});
  const a={album:{coverUrl:'a'},track:{coverUrl:'b'}};
  assert.equal(trailCover(a),'b');assert.equal(trailCover({album:a.album}),'a');
  let wakes=0, releases=0;
  const pool=new TrailArtwork(()=>wakes++,4);
  assert.equal(pool.read('a',false),null);
  const late=images[0].onload;
  pool.read('a',true);assert.equal(images.length,1);
  pool.retain(new Set(['b']));late();assert.equal(wakes,0);
  pool.read('b',true);images[1].onload();
  const texture=pool.read('b',false);
  assert.equal(texture.image,images[1]);assert.equal(texture.colorSpace,'srgb');
  assert.equal(texture.flipY,true);
  texture.addEventListener('dispose',()=>releases++);
  pool.retain(new Set(['b']));assert.equal(releases,0);
  pool.clear();pool.clear();assert.equal(releases,1);
});

test('an idle instrument retries once, cancels stale work and never starts parallel or polling retries', t => {
  const images = [], timers = new Map();
  const globals = { Image: class {
    naturalWidth = 448; naturalHeight = 448;
    constructor() { images.push(this); }
    removeAttribute() { this.src = undefined; }
  }, setTimeout: (fn, ms) => { assert.equal(ms, 2000); timers.set(fn, fn); return fn; }, clearTimeout: id => timers.delete(id) };
  for (const [key, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value, configurable:true, writable:true});
    t.after(() => { if (before) Object.defineProperty(globalThis,key,before); else delete globalThis[key]; });
  }
  let wakes = 0;
  const pool = new TrailArtwork(() => wakes++, 2);
  const tick = () => { for (const fn of [...timers.keys()]) { timers.delete(fn); fn(); } };
  pool.read('a', true); images[0].onerror(); pool.read('a',true);
  assert.equal(images.length, 1); assert.equal(timers.size, 1);
  tick(); pool.read('a',true); pool.read('a',true,false);
  assert.equal(images.length, 2);
  images[1].onload(); assert.equal(wakes, 1); assert.equal(timers.size, 0);
  assert.equal(pool.read('a',true).image, images[1]);
  pool.read('b',true); images[2].onerror(); tick(); images[3].onerror();
  tick(); assert.equal(timers.size, 0); assert.equal(images.length, 4);
  pool.read('c',false); images[4].onerror(); assert.equal(timers.size, 1);
  pool.clear(); tick(); assert.equal(timers.size,0); assert.equal(images.length,5);
});

test('observatory uses the displayed pose, remains reversible and never owns record textures', t => {
  const store=TextureLoader.prototype.load;
  TextureLoader.prototype.load=()=>new Texture({width:2172,height:724});
  t.after(()=>{TextureLoader.prototype.load=store;});
  const instrument=createObservatory(()=>{});
  const stock=new Texture({width:240,height:400});
  let released=0;stock.addEventListener('dispose',()=>released++);
  const renderer={render(scene,camera){camera.updateMatrixWorld();scene.updateMatrixWorld();}};
  const frame={width:900,height:418,time:1,dt:1/120,night:false,shift:0,total:23,reduced:false,
    slots:instrumentWindow(Array.from({length:23},(_,i)=>`${i}`),9,true).map(s=>({...s,texture:stock}))};
  assert.equal(instrument.render(renderer,frame),false);
  assert.equal(instrument.pick(.5,.5),0);
  assert.equal(instrument.render(renderer,{...frame,shift:1}),true);
  assert.equal(instrument.pick(.5,.5),-1);
  instrument.render(renderer,{...frame,shift:-1});
  assert.equal(instrument.pick(.5,.5),0);
  assert.equal(instrument.render(renderer,{...frame,width:440,night:true,shift:2,reduced:true}),false);
  assert.equal(instrument.pick(.5,.5),0);
  assert.equal(instrument.pick(1.1,.5),null);
  instrument.dispose();assert.equal(released,0);stock.dispose();
});

test('the graticule is behind the photographs and all resting mounts are separated in projection', t => {
  const original = TextureLoader.prototype.load;
  TextureLoader.prototype.load = () => new Texture({width:2172,height:1448});
  const instrument = createObservatory(() => {});
  t.after(() => {TextureLoader.prototype.load = original; instrument.dispose();});
  const slots = instrumentWindow(Array.from({length:24},(_,i)=>String(i)), 0, true).map(s=>({...s, texture:null}));
  const renderer = { render(scene, camera) {
    scene.updateMatrixWorld(); camera.updateMatrixWorld();
    let previous = -1, count = 0, furthest = -Infinity, reference = Infinity;
    const p = new Vector3();
    scene.traverseVisible(node => {
      if (!node.isLine && node.userData.offset === undefined) return;
      const vertices = node.geometry.attributes.position;
      let lo = Infinity, hi = -Infinity;
      for (let i=0; i<vertices.count; i++) {
        p.fromBufferAttribute(vertices,i).applyMatrix4(node.matrixWorld).project(camera);
        if (node.isLine) { reference = Math.min(reference,p.z); continue; }
        lo = Math.min(lo,p.x); hi = Math.max(hi,p.x); furthest = Math.max(furthest,p.z);
        assert.ok(p.z > -1 && p.z < 1 && Math.abs(p.x)<1 && Math.abs(p.y)<1);
      }
      if (node.isLine) return;
      assert.ok(lo > previous); previous = hi; count++;
      const center = p.set(0,0,0).applyMatrix4(node.matrixWorld).project(camera);
      assert.equal(instrument.pick(.5 + center.x / 2, .5 - center.y / 2),node.userData.offset);
    });
    assert.equal(count,9); assert.ok(reference>furthest && reference<1);
  }};
  for (const width of [235, 450, 690, 830, 1170, 1900]) {
    instrument.render(renderer, {width,height:450,night:width>690,slots,shift:0,reduced:false,time:0,dt:0});
  }
});
