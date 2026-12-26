import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { hasSpectrumDemand } from '../src/native-audio.ts';

// Keep the real controller, demand gate, Access path and both draw pipelines.
// Only Vite's asset imports, scheduling, the DOM and rasterization are stubs.
const hooks = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.endsWith('/signal-page.ts') && /^\.\/[\w-]+$/.test(name)) name += '.ts';
    return next(name, context);
  },
  load(url, context, next) {
    if (/\.(png|css)$/.test(url)) return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(url)}` };
    if (url.endsWith('/ring.json')) return { format: 'module', shortCircuit: true, source: `export default ${readFileSync(new URL(url), 'utf8')}` };
    return next(url, context);
  },
});
const { setupSignalPage } = await import('../src/signal-page.ts');
hooks.deregister();

class Surface extends EventTarget {
  dataset = {}; style = { removeProperty() {} }; classList = { toggle() {} };
  nodes = new Map(); attributes = new Map(); calls = [];
  clientWidth = 1200; clientHeight = 540;
  append(node) { this.root = node; }
  replaceChildren(node) { this.root = node; }
  remove() {}
  closest() { return this; }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  setAttribute(key, value) { this.attributes.set(key, value); }
  removeAttribute(key) { this.attributes.delete(key); }
  getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight }; }
  querySelectorAll() { return []; }
  querySelector(selector) {
    if (!this.nodes.has(selector)) this.nodes.set(selector, new Surface());
    return this.nodes.get(selector);
  }
  getContext() {
    const pen = { canvas: this, measureText(text) {
      const em = Number(this.font?.match(/([\d.]+)px/)?.[1] || 100);
      return { width: text.length * .64 * em };
    },
      createPattern: () => ({}), createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) };
    for (const method of 'save restore setTransform translate rotate scale beginPath stroke fill lineTo moveTo ellipse arc quadraticCurveTo fillRect clearRect strokeRect rect clip setLineDash fillText drawImage'.split(' ')) {
      pen[method] = (...args) => {
        for (const v of args) if (typeof v === 'number') assert.ok(Number.isFinite(v), `${method}: ${v}`);
        this.calls.push([method, ...args]);
      };
    }
    return pen;
  }
  of(method) { return this.calls.filter(call => call[0] === method).map(call => call.slice(1)); }
  labels() { return this.of('fillText').map(args => args[0]); }
}

const track = { id: 'a', title: 'First', artist: 'Test', format: 'FLAC', sampleRate: 48000 };
const paused = { currentTrack: track, currentIndex: 0, queue: [track, {title: 'Second'}], duration: 240, currentTime: 60, playing: false, transport: 'paused' };
const playing = { ...paused, playing: true, transport: 'playing' };

function player(t, family = 'lonetrail') {
  const app = new Surface(), frames = new Map(), images = [];
  app.dataset = { design: 'rhine', family, theme: 'day' };
  let themeChanged, serial = 0, ms = performance.now(), sample, reads = 0, reduced = false;
  const mocks = {
    document: Object.assign(new EventTarget(), { hidden: false, createElement: () => new Surface() }),
    window: new EventTarget(), devicePixelRatio: 1.5, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame: callback => { frames.set(++serial, callback); return serial; },
    cancelAnimationFrame: id => frames.delete(id), Path2D: class { moveTo() {} lineTo() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class { constructor(cb) { themeChanged = cb; } observe() {} disconnect() {} },
    Image: class extends Surface {
      get src() { return this.getAttribute('src'); }
      set src(value) { this.setAttribute('src', value); images.push(this); if (!value.endsWith('.webp')) this.ready(); }
      removeAttribute(key) { super.removeAttribute(key); if (key === 'src') this.naturalWidth = this.naturalHeight = 0; }
      ready() { this.complete = true; this.naturalWidth = 900; this.naturalHeight = 450; }
    },
  };
  Object.assign(globalThis, mocks);
  const page = setupSignalPage(app, { seek() {}, spectrum: () => { reads++; return sample; }, reduced: () => reduced });
  const canvas = app.root.querySelector('.signal-canvas');
  t.after(() => { page.destroy(); for (const key in mocks) delete globalThis[key]; });
  return {
    page, app, canvas, frames, images,
    get reads() { return reads; },
    get art() { return images.filter(im => im.src?.includes('trail-print/')); },
    get plate() { return canvas.of('drawImage')[0][0]; },
    open(mode, state = paused, coverUrl) {
      page.setMode(mode); page.update(state, {coverUrl}); page.setVisible(true); this.draw();
    },
    draw() {
      assert.equal(frames.size, 1, 'one frame owner');
      const [[id, draw]] = frames; frames.delete(id); canvas.calls.length = 0; draw(ms += 1000);
    },
    theme(next) { Object.assign(app.dataset, next); themeChanged(); },
    spectrum(value) { sample = value; },
    reduce() { reduced = true; },
  };
}

test('ASCENT: real quarter marks and playhead; absent/zero/paused data return to the same flat strip', t => {
  const f = player(t);
  f.open('2d');
  assert.ok(f.plate.labels().includes('ASCENT'));
  assert.deepEqual(f.canvas.labels().slice(0, 4), ['01:00', '02:00', '03:00', '04:00']);
  const [x, y] = f.canvas.of('translate')[0];
  assert.ok(Math.abs(x - 388.5) < 1e-6 && Math.abs(y - 347.22) < 1e-6);
  assert.equal(f.reads, 0); assert.equal(f.frames.size, 0);
  const idle = f.canvas.of('fillRect');
  f.page.update(playing); f.draw();
  assert.equal(hasSpectrumDemand(), true); assert.deepEqual(f.canvas.of('fillRect'), idle);
  f.spectrum({ available: true, bands: Array(32).fill(.75), updatedAt: 1 }); f.draw();
  assert.ok(f.canvas.of('fillRect').length > idle.length);
  f.spectrum({ available: true, bands: Array(32).fill(0), updatedAt: 2 }); f.draw();
  assert.deepEqual(f.canvas.of('fillRect'), idle);
  f.spectrum({ available: true, bands: [.7], updatedAt: 3 }); f.draw();
  f.page.update(paused); f.draw();
  assert.deepEqual(f.canvas.of('fillRect'), idle);
  assert.equal(hasSpectrumDemand(), false); assert.equal(f.frames.size, 0);
  f.page.update({ ...paused, currentTrack: null, duration: 0, currentTime: 0 }); f.draw();
  assert.ok(f.canvas.labels().every(value => value === '--:--'));
  assert.equal(f.canvas.of('translate').length, 0);
});

test('PARALLAX: lazy images, wire fallback, bounded backing, reduced motion and release', t => {
  const f = player(t);
  assert.equal(f.art.length, 0);
  f.open('3d');
  assert.equal(f.art.length, 4);
  assert.ok(f.canvas.of('ellipse').length >= 3);
  const plate = f.plate;
  assert.deepEqual([plate.width, plate.height], [1800, 810]);
  for (const image of f.art) { image.ready(); image.onload(); }
  f.draw();
  const count = plate.calls.length;
  assert.ok(plate.labels().includes('PARALLAX'));
  assert.equal(plate.of('drawImage').filter(([im]) => im.src?.endsWith('dome.webp')).length, 2, 'tower and platform have independent exposures');
  assert.equal(plate.of('clip').filter(([rule]) => rule === 'evenodd').length, 2, 'source-space cut-outs show sky through supports');
  assert.ok(f.canvas.of('drawImage').some(([im]) => im.src?.endsWith('orrery.webp')));
  f.reduce(); f.page.update({ ...paused, currentTime: 192 }); f.draw();
  assert.equal(plate.calls.length, count);
  assert.ok(f.canvas.of('rotate').some(([a]) => a === 0));
  f.theme({theme: 'night'}); f.draw();
  assert.ok(plate.calls.length > count);
  const old = f.art.slice();
  f.theme({family: 'rhine'}); f.draw();
  assert.ok(old.every(im => !im.onload));
  assert.ok(plate.of('drawImage').some(([im]) => im.src?.endsWith('ring-night.png')));
});

test('compact and portrait plates retain quarter times, next track and the entire projected carriage', t => {
  const f = player(t);
  const viewport = f.app.root.querySelector('.signal-viewport');
  for (const [w, h] of [[664, 262], [664, 669], [1528, 654]]) {
    viewport.clientWidth = w; viewport.clientHeight = h;
    f.open('2d');
    assert.deepEqual(f.canvas.labels(), ['01:00', '02:00', '03:00', '04:00']);
    f.open('classic');
    assert.deepEqual(f.canvas.labels().slice(0, 4), ['00:00', '01:00', '02:00', '03:00']);
    assert.ok(f.canvas.labels().includes('Second'));
    assert.equal(f.app.root.querySelector('.signal-large-time').textContent, '01:00');
    for (const [, x, y] of f.canvas.of('fillText')) assert.ok(x > 0 && x < w && y >= 10 && y < h - 10);
    f.open('3d');
    for (const im of f.art) if (!im.complete) { im.ready(); im.onload(); }
    for (let currentTime = 0; currentTime <= paused.duration; currentTime += 5) {
      f.page.update({...paused, currentTime}); f.draw();
      const [[cx, cy]] = f.canvas.of('translate'), [[scale]] = f.canvas.of('scale');
      const [[theta]] = f.canvas.of('rotate'), [[x, y, radius]] = f.canvas.of('arc');
      const px = cx + scale * (x * Math.cos(theta) - y * Math.sin(theta));
      const py = cy + scale * (x * Math.sin(theta) + y * Math.cos(theta));
      assert.ok(Math.min(px, w - px, py, h - py) > scale * radius, `${w} × ${h} at ${currentTime}s`);
    }
  }
});

test('CLASSIC: the whole sleeve, real time scale and metadata; previews never evict the live plate or sample audio', t => {
  const f = player(t);
  f.open('classic', paused, 'wide.png');
  const plate = f.plate;
  const cover = plate.of('drawImage').find(([im]) => im.src === 'wide.png');
  assert.equal(cover.length, 5); assert.equal(cover[3] / cover[4], 2);
  assert.deepEqual(f.canvas.labels().slice(0, 4), ['00:00', '01:00', '02:00', '03:00']);
  for (const text of ['FLAC', '48 kHz', 'Second']) assert.ok(f.canvas.labels().includes(text));
  const count = plate.calls.length;
  const previews = Object.fromEntries(['2d', '3d', 'classic'].map(mode => [mode, Object.assign(new Surface(), {clientWidth: 224, clientHeight: 140})]));
  f.page.paintPreviews(previews);
  assert.deepEqual(previews['2d'].labels(), ['ASCENT']);
  assert.deepEqual(previews['3d'].labels(), ['PARALLAX']);
  assert.equal(previews.classic.labels().join(''), 'STASIS');
  assert.equal(f.page.mode, 'classic'); assert.equal(f.reads, 0); assert.equal(f.frames.size, 0);
  f.page.update({...paused, currentTime: 113}, {coverUrl:'wide.png'}); f.draw();
  assert.equal(plate.calls.length, count);
  f.page.update(paused); f.draw();
  assert.ok(plate.labels().includes('暂无封面'));
});

test('long multilingual names keep full captions, a readable next-track prefix and unbroken graphemes', t => {
  const f = player(t);
  const currentTrack = {...track, title:'天线在月光下轻轻摇动 / The station across the last frozen river'};
  const name = '第一站 / ' + '👩‍🔬'.repeat(60);
  f.open('classic', {...paused, currentTrack, queue: [currentTrack, {title: name}]});
  const heading = f.app.root.querySelector('.signal-classic-caption h2');
  assert.equal(heading.title, currentTrack.title);
  assert.equal(heading.textContent, currentTrack.title);
  assert.equal(heading.dataset.trailCopy, 'long');
  assert.match(f.canvas.labels().at(-1), /^第一站 \/ (👩‍🔬)+…$/u);
  f.theme({family:'rhine'});
  assert.equal(heading.dataset.trailCopy, undefined);
});

test('Access keeps its ring and crop; trail SPECTRUM retains bin probe, hold and visibility gates', t => {
  const f = player(t, 'rhine');
  f.open('2d');
  assert.ok(f.canvas.of('stroke').some(([path]) => path instanceof Path2D));
  f.page.setMode('classic'); f.page.update(paused, {coverUrl:'wide.png'}); f.draw();
  assert.equal(f.canvas.of('drawImage')[0].length, 9);
  f.page.setVisible(false); f.theme({family:'lonetrail'});
  f.page.mountSurface(f.app, 'spectrum'); f.page.update(playing);
  f.spectrum({available:true, sampleRate:48000, fftSize:1024, binHz:46.875, binsDb:Array(513).fill(-60), bands:[.2], updatedAt:4});
  f.page.setVisible(true); f.draw();
  assert.equal(f.art.length, 0); assert.equal(hasSpectrumDemand(), true);
  f.canvas.dispatchEvent(Object.assign(new Event('pointermove'), {offsetX:600})); f.draw();
  assert.match(f.app.root.querySelector('.signal-probe').textContent, /-60\.00 dBFS · BIN/);
  const button = f.app.root.querySelector('.signal-freeze');
  button.dispatchEvent(new Event('click')); f.draw();
  assert.equal(hasSpectrumDemand(), false);
  assert.equal(f.app.root.querySelector('.signal-status').textContent, 'HOLD');
  button.dispatchEvent(new Event('click')); assert.equal(hasSpectrumDemand(), true);
  f.page.setVisible(false); assert.equal(hasSpectrumDemand(), false); assert.equal(f.frames.size, 0);
});
