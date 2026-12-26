import assert from 'node:assert/strict';
import test from 'node:test';
import { setupMusicTextMotion } from '../src/music-text-motion.ts';
import { setupMusicTitleLayout } from '../src/music-title.ts';
import { TitleTrack } from '../src/music-title-reels.ts';

// Drive the production controllers with deterministic boxes and interruptible
// WAAPI clocks. A barrier counts a geometry read after a write, not elapsed
// layout time, paint, or a claim about Chromium's actual frame rate.
function fixture(t) {
  const frames = new Set(), animations = new Set(), observers = [];
  const log = { barriers: 0, reads: 0, writes: 0, dirty: false };
  function write() { log.dirty = true; log.writes++; }
  function read() { log.reads++; if (log.dirty) log.barriers++; log.dirty = false; }
  const styles = {
    setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; if (k === 'min-width') delete this.minWidth; },
    getPropertyValue(k) { return this[k] ?? ''; }, getPropertyPriority() { return ''; },
  };
  const tracked = () => new Proxy({}, { set(obj, k, v) { write(); obj[k] = v; return true; } });
  const media = Object.assign(new EventTarget(), { matches: false });
  const doc = Object.assign(new EventTarget(), {
    timeline: { currentTime: 100 }, fonts: Object.assign(new EventTarget(), { ready: new Promise(() => {}) }),
    unit: 10, createElement: () => new Element(),
    createRange: () => ({
      setStart(node, n) { this.node = node; this.start = n; }, setEnd(_node, n) { this.end = n; },
      getBoundingClientRect() {
        read();
        const line = this.node.titlePart ? Math.floor(this.start * doc.unit / title.clientWidth) : 0;
        return { left: this.start * doc.unit - line * title.clientWidth,
          top: line * 32, width: (this.end - this.start) * doc.unit };
      },
    }),
  });
  class Element {
    className = ''; children = []; dataset = tracked(); style = Object.assign(tracked(), styles);
    classList = { add: c => { this.className += ` ${c}`; } };
    clientWidth = 500; clientHeight = 60; ownerDocument = doc;
    getContext() { return { measureText: () => ({ width: doc.unit }) }; }
    setAttribute(name, value) { write(); this[name] = value; }
    get firstChild() { return this.raw ? this : this.children[0]; }
    get textContent() { return this.raw || this.children.map(c => c.textContent).join(''); }
    set textContent(value) { this.replaceChildren(); this.raw = value; }
    contains(node) { return this === node || this.children.some(c => c.contains(node)); }
    replaceChildren(...nodes) { this.children = []; this.raw = ''; this.append(...nodes); }
    append(...nodes) { write(); for (const n of nodes) { n.parent = this; this.children.push(n); } }
    remove() { write(); this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    get titlePart() { return /^music-title-(main|translation)$/.test(this.className); }
    getBoundingClientRect() {
      read();
      if (this === title) return { width: title.clientWidth };
      const width = this.textContent.length * doc.unit;
      // Title candidates are block children, not max-content inline values.
      if (this.titlePart || this.className === 'music-title-candidate')
        return { left: 0, top: 0, width: title.clientWidth, height: 32 * Math.ceil(width / title.clientWidth) };
      return { left: 0, top: 0, width, height: 20 };
    }
    animate(keyframes, options) {
      const animation = { keyframes, options, currentTime: 0, cancel() { animations.delete(this); } };
      this.animation = animation;
      animations.add(animation);
      return animation;
    }
  }
  class Observer {
    targets = new Set();
    constructor(cb) { this.cb = cb; observers.push(this); }
    observe(node) { this.targets.add(node); }
    disconnect() { this.targets.clear(); }
  }
  const globals = {
    document: doc, window: Object.assign(new EventTarget(), { setTimeout }), matchMedia: () => media,
    innerWidth: 3840, innerHeight: 2160, ResizeObserver: Observer, MutationObserver: Observer,
    requestAnimationFrame(cb) { frames.add(cb); return cb; }, cancelAnimationFrame(cb) { frames.delete(cb); },
    getComputedStyle(el) {
      read();
      return { direction: 'ltr', width: `${el.textContent.length * doc.unit}px`,
        fontStyle: 'normal', fontWeight: 600, fontFamily: 'Test', fontSize: '32px',
        letterSpacing: '0px', lineHeight: '32px', paddingLeft: '0px', paddingRight: '0px' };
    },
  };
  const originals = Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  Object.assign(globalThis, globals);
  const root = new Element(), nodes = {};
  root.dataset.albumPanel = 'true'; root.dataset.design = 'rhine';
  root.querySelector = key => nodes[key] ??= new Element();
  const title = root.querySelector('#selection-title');
  const titles = setupMusicTitleLayout(root), labels = setupMusicTextMotion(root);
  const initial = { number: 9, total: 20, code: 999, genreIndex: 1, genresTotal: 2,
    genre: 'Jazz', genreName: 'Jazz', genreNames: ['Jazz'], artist: '甲 X', format: 'FLAC', meta: '2025  /  01:20' };
  function update(patch = {}, name = 'Rhine', direction = 1, animated = true, axis = 'row') {
    labels.update({ ...initial, ...patch }, animated, { axis, direction });
    titles.update(name, animated);
    labels.flushPending(); titles.flushPending();
  }
  const notifyResize = (node, width) => {
    node.clientWidth = width;
    for (const observer of observers) if (observer.targets.has(node))
      observer.cb([{ target: node, contentRect: { width, height: node.clientHeight } }]);
  };
  const resize = (node, width) => {
    notifyResize(node, width);
    labels.flushPending();
  };
  t.after(() => {
    labels.destroy(); titles.destroy();
    for (const [k, original] of originals)
      if (original) Object.defineProperty(globalThis, k, original); else delete globalThis[k];
  });
  return { doc, media, frames, animations, log, root, title, titles, labels, update, resize, notifyResize, node: id => nodes['#' + id] };
}

test('one staged read pass, real 460 ms tracks, interrupted carries and no work for identical targets', t => {
  const { log, labels, node, title, titles, update, animations, frames } = fixture(t);
  update({}, 'Rhine', 1, false);
  const prior = log.barriers;
  const next = { number: 10, code: 1000, meta: '2026  /  03:45', artist: '乙 Y' };
  update(next, 'River');
  assert.equal(log.barriers - prior, 1);
  assert.equal(frames.size, 0);
  const [value, ink] = node('selection-number').children;
  assert.equal(value.textContent, '10');
  assert.equal(ink['aria-hidden'], 'true');
  assert.equal(node('selection-code-number').firstChild.textContent, '1000');
  const units = ink.firstChild.firstChild;
  assert.equal(units.textContent, '9\n0');
  assert.equal(units.animation.keyframes.at(-1).transform, 'translateY(-100%)');
  const titleWheel = title.children[1].children[1].firstChild;
  assert.ok(title.children[1].children.some(slot => animations.has(slot.firstChild.animation)));
  assert.ok(animations.size >= 6);
  for (const a of animations) { assert.equal(a.options.duration, 460); a.currentTime = 90; }
  const previous = units.animation, snapshot = { ...log };
  update(next, 'River');
  assert.deepEqual(log, snapshot);
  assert.equal(units.animation, previous);
  update({}, 'Rhine', -1);
  assert.ok(!animations.has(previous));
  const from = Number(units.animation.keyframes[0].transform.match(/-?[\d.]+/)[0]);
  assert.ok(from > -100 && from < 0);
  assert.equal(units.animation.keyframes.at(-1).transform, 'translateY(0%)');
  labels.finish(); titles.finish();
  assert.equal(animations.size, 0);
  assert.equal(units.textContent, '9');
  assert.equal(ink.children[1].textContent, '0');
  assert.equal(node('selection-code-number').children[1].children.length, 3);
  assert.equal(titleWheel.textContent, 'h');
  update({ number: 1 }, 'Rhine', 1);
  assert.equal(units.textContent, '9\n0\n1');
});

test('badge changes pre-stage probe widths, but a new scrollbar or hidden panel cannot reuse stale geometry', t => {
  const { title, root, update, resize, log, titles } = fixture(t);
  const probe = root.querySelector('.album-callout').firstChild;
  const show = (i, width) => {
    title.dataset.hiRes = String(i % 3 !== 0);
    title.dataset.dsd = String(i % 3 === 2);
    title.clientWidth = width;
    update({ number: i + 1 }, `晨曲 No. ${i}`);
    assert.equal(title['aria-label'], `晨曲 No. ${i}`);
    assert.equal(probe.style.width, `${width}px`);
  };
  const widths = [520, 448, 362];
  for (let i = 0; i < 3; i++) show(i, widths[i]);
  const initial = log.barriers;
  let echoedReads = 0;
  for (let i = 3; i < 93; i++) {
    const width = widths[i % 3];
    show(i, width);
    const before = log.reads;
    resize(title, width);
    echoedReads += log.reads - before;
  }
  t.diagnostic(JSON.stringify({ barriers: log.barriers - initial, echoedReads }));
  assert.equal(log.barriers - initial, 90);
  assert.equal(echoedReads, 0);
  show(93, 513);
  resize(title, 506);
  assert.equal(probe.style.width, '506px');
  title.clientWidth = 0;
  titles.update('隐藏期间的新标题', true); titles.flushPending();
  resize(title, 506);
  titles.finish();
  assert.equal(title.children[1].children.filter(c => !c.hidden).map(c => c.textContent).join(''), '隐藏期间的新标题');
});

test('a scrollbar resize cannot collapse an already wrapped artist in the observer callback', t => {
  const { node, labels, update, notifyResize, log, frames } = fixture(t);
  const artist = node('selection-artist');
  const artistName = 'Meridian Quartet · '.repeat(4);
  update({ artist: artistName });
  const [reel, plain] = artist.children;
  assert.equal(plain.style.display, 'inline');
  const { writes, reads } = log;
  notifyResize(artist, 496);
  notifyResize(artist, 800);
  assert.equal(log.writes, writes);
  assert.equal(log.reads, reads);
  assert.equal(plain.textContent, artistName);
  assert.equal(plain.style.display, 'inline');
  assert.equal(frames.size, 1);
  labels.flushPending();
  assert.equal(plain.style.display, 'none');
  assert.equal(reel.firstChild.textContent, artistName);
  assert.equal(frames.size, 0);
});

test('mixed graphemes, line wrapping, font invalidation, hidden hosts and empty-filter restoration', t => {
  const { doc, node, labels, update, resize, media, animations } = fixture(t);
  const artist = node('selection-artist'), meta = node('selection-meta');
  const mixed = '中e\u0301👩‍🔬';
  const patch = { artist: mixed, meta: '长曲名'.repeat(30) };
  update(patch);
  assert.equal(artist.dataset.cjk, 'true');
  assert.equal(artist.firstChild.children[1].children.length, 3);
  assert.equal(meta.children[1].textContent, patch.meta);
  assert.equal(meta.children[1].style.display, 'inline');
  resize(artist, 0);
  assert.equal(artist.children[1].textContent, mixed);
  resize(artist, 100);
  assert.equal(artist.firstChild.children[0].textContent, mixed);
  assert.equal(artist.children[1].style.display, 'none');
  doc.unit = 20;
  doc.fonts.dispatchEvent(new Event('loadingdone')); labels.flushPending();
  assert.equal(artist.firstChild.style.display, 'none');
  const genre = node('genre-name');
  labels.finish(); genre.textContent = '无匹配结果'; node('selection-number').textContent = '00';
  update(patch, 'Rhine', 1, false);
  assert.equal(genre['aria-label'], 'Jazz');
  assert.equal(genre.firstChild.firstChild.textContent, 'Jazz');
  assert.equal(node('selection-number').children[1].children.length, 2);
  update({ ...patch, number: 10, format: 'CD' });
  assert.ok(node('selection-format').style.minWidth);
  assert.equal(node('selection-format').firstChild.firstChild.textContent, 'CD');
  media.matches = true; media.dispatchEvent(new Event('change'));
  assert.equal(animations.size, 0);
  assert.equal(node('selection-number').children[1].firstChild.textContent, '0');
  doc.hidden = true; media.matches = false;
  update({ ...patch, number: 11 });
  assert.equal(animations.size, 0);
});

test('8/20 ms shelf revisits reuse measured runs and transient samples, not a prediction of the next width', async t => {
  const { doc, update, animations, frames, node, labels, titles, title, log } = fixture(t);
  let ranges = 0, boxes = 0, samples = 0, holds = 0;
  const create = doc.createRange, sample = TitleTrack.prototype.sample;
  const outputs = new Set(), velocity = new Set();
  doc.createRange = () => {
    ranges++;
    const range = create(), read = range.getBoundingClientRect;
    range.getBoundingClientRect = () => { boxes++; return read.call(range); };
    return range;
  };
  t.mock.method(TitleTrack.prototype, 'sample', function (...args) {
    const out = sample.apply(this, args);
    outputs.add(out); velocity.add(out.velocity); samples++;
    return out;
  });
  const format = node('selection-format'), getStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = el => el === format ? { ...getStyle(el), width: '120px' } : getStyle(el);
  format.style = new Proxy(format.style, { set(style, key, value) {
    if (key === 'minWidth') holds++;
    style[key] = value;
    return true;
  } });
  const laps = [];
  for (const [ms, dir] of [[8, 1], [8, -1], [20, 1]]) {
    const before = boxes;
    for (let i = 0; i < 128; ++i) {
      const n = dir > 0 ? i : 127 - i;
      doc.timeline.currentTime += ms;
      for (const a of [...animations]) {
        a.currentTime += ms;
        if (a.currentTime >= 460) a.onfinish?.();
      }
      const ticking = [...frames];
      update({ number: n + 1, total: 128, code: 301 + n, genreIndex: 1 + Math.floor(n / 20), genresTotal: 7,
        format: n % 2 ? 'DSD' : 'FLAC', artist: n % 2 ? '林海' : 'Sea Ensemble',
        meta: `${1990 + n % 30}  /  ${3 + n % 14} 首曲目  /  ${n}:05` }, `巡行 / ${n}`, dir, true);
      for (const run of ticking) if (frames.delete(run)) run(doc.timeline.currentTime);
      await Promise.resolve();
      assert.equal(node('selection-code-number').firstChild.textContent, String(301 + n));
      assert.equal(node('selection-number').firstChild.textContent, String(n + 1).padStart(2, '0'));
      assert.equal(title['aria-label'], `巡行 / ${n}`);
    }
    laps.push(boxes - before);
  }
  t.diagnostic(JSON.stringify({ ranges, laps, samples, buffers: outputs.size, velocities: velocity.size,
    holds, barriers: log.barriers }));
  assert.ok(ranges > 0 && ranges <= 11);
  assert.ok(laps[0] > 4000);
  assert.deepEqual(laps.slice(1), [0, 0]);
  assert.ok(samples > 9000 && outputs.size < 300 && velocity.size === outputs.size);
  assert.equal(holds, 1);
  assert.equal(format.style.minWidth, '120px');
  labels.finish(); titles.finish();
  assert.equal(animations.size + frames.size, 0);
  assert.equal(format.style.minWidth, undefined);
  assert.equal(node('selection-number').children[1].children.map(c => c.textContent).reverse().join(''), '128');
  assert.equal(format.firstChild.children[1].textContent, 'DSD');
});

test('lane wraps follow navigation rather than magnitude and stale completions cannot replace the new target', t => {
  const { doc, node, root, update, animations } = fixture(t);
  root.dataset.design = 'archive';
  const last = { genreIndex: 9, genresTotal: 9, code: 109, total: 18 };
  const first = { genreIndex: 1, genresTotal: 9, code: 1, total: 5 };
  update(last, 'Rhine', 1, false, 'lane');
  update(first, 'Rhine', 1, true, 'lane');
  const shelf = node('genre-index').children[1].firstChild.firstChild;
  assert.equal(node('selection-code-number').firstChild.textContent, '0001');
  assert.equal(shelf.textContent, '9\n0\n1');
  assert.equal(node('selection-total').children[1].firstChild.textContent, '8\n9\n0\n1\n2\n3\n4\n5');
  const stale = shelf.animation.onfinish;
  for (const a of animations) a.currentTime = 110;
  update(last, 'Rhine', -1, true, 'lane');
  stale();
  assert.equal(shelf.animation.keyframes.at(-1).transform, 'translateY(0%)');
  assert.ok(animations.has(shelf.animation));
  for (const a of [...animations]) a.onfinish?.();
  assert.equal(shelf.textContent, '9');
  assert.equal(animations.size, 0);
  doc.hidden = true; doc.dispatchEvent(new Event('visibilitychange'));
  update(first, 'Rhine', 1, true, 'lane');
  assert.equal(shelf.textContent, '1');
  doc.hidden = false; doc.dispatchEvent(new Event('visibilitychange'));
  update(last, 'Rhine', -1, true, 'lane');
  assert.equal(shelf.animation.keyframes[0].transform, 'translateY(-200%)');
  assert.ok(animations.has(shelf.animation));
});

test('native title clamping keeps the full accessible tag; Punk scramble resolves the translation', t => {
  const { title, update, frames, root, resize } = fixture(t);
  title.clientWidth = 80;
  const long = '长曲名'.repeat(100);
  update({}, long, 1, false);
  const ink = title.children[1];
  assert.equal(title['aria-label'], long);
  assert.ok(ink.textContent.endsWith('…'));
  assert.ok(ink.children.length <= 16);
  resize(title, 500);
  root.dataset.design = 'archive';
  update({}, '清晨 (Morning)');
  assert.equal(title['aria-label'], '清晨 (Morning)');
  assert.equal(frames.size, 1);
  for (const fn of [...frames]) { frames.delete(fn); fn(performance.now() + 500); }
  const visible = ink.children.filter(c => !c.hidden);
  assert.equal(visible.map(c => c.textContent).join(''), '清晨Morning');
  assert.equal(visible.filter(c => c.className.endsWith('translation')).length, 7);
});

test('linear() compacts the same 48 spring segments; moving retargets retain nonzero velocity', async t => {
  const { node } = fixture(t);
  const previous = globalThis.CSS;
  globalThis.CSS = { supports: () => true };
  t.after(() => { if (previous) globalThis.CSS = previous; else delete globalThis.CSS; });
  const { TitleTrack } = await import('../src/music-title-reels.ts?linear');
  const element = node('selection-title');
  const track = new TitleTrack(element, 'transform', ([x]) => `translateX(${x}px)`);
  track.set([0]); track.move([10]);
  const { keyframes, options } = element.animation;
  assert.equal(keyframes.length, 2);
  const points = options.easing.slice(7, -1).split(',').map(Number);
  assert.equal(points.length, 49);
  assert.equal(points[24], 1 - 6 * Math.exp(-5));
  element.animation.currentTime = 230;
  track.move([20]);
  assert.equal(element.animation.keyframes.length, 49);
  assert.ok(track.sample().velocity[0] > 0);
  track.cancel();
});
