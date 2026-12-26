import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { formatValue } from '@kitlangton/rolling-number';
import { setupMusicTextMotion } from '../src/music-text-motion.ts';
import { setupMusicTitleLayout } from '../src/music-title.ts';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(id, ctx, next) {
  if (ctx.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(id)) id += '.ts';
  return next(id, ctx);
} });
const { setupMusicRuler } = await import('../src/music-ruler.ts');
hooks.deregister();

// Count synchronous probe and glyph reads, not elapsed time. The real title
// controller and reels run against deterministic multi-line text geometry.
function fixture(t) {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const frames = new Set(), mutations = new Map();
  const media = Object.assign(new EventTarget(), { matches: false });
  const state = { width: 420, advance: 0.5, probes: [], ranges: 0 };
  const fonts = Object.assign(new EventTarget(), { status: 'loaded', ready: new Promise(() => {}) });
  const sizeOf = el => parseFloat(el.parent?.style.fontSize ?? el.style.fontSize) || 44;
  const columns = size => Math.max(1, Math.floor(state.width / (size * state.advance)));
  class Element extends EventTarget {
    children = []; dataset = {}; textContent = ''; attrs = new Map();
    clientWidth = 420; clientHeight = 60;
    classList = { add() {}, toggle: (_, v) => { this.active = v; } };
    style = { setProperty(k, v) { this[k] = v; }, getPropertyValue: () => '', getPropertyPriority: () => '' };
    setAttribute(k, v) { this.attrs.set(k, v); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    removeAttribute(k) { this.attrs.delete(k); }
    get firstChild() { return this.children[0] ?? (this.textContent ? this : null); }
    contains(node) { return this === node || this.children.some(child => child.contains(node)); }
    animate() { assert.fail('static geometry should not start a native effect'); }
    append(...children) { children.forEach(c => { c.parent = this; this.children.push(c); }); }
    appendChild(child) { this.append(child); }
    replaceChildren(...children) { this.children.length = 0; this.append(...children); }
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    getContext() { return { measureText: () => ({ width: 9 }) }; }
    getBoundingClientRect() {
      if (this.className === 'rn-value') return { left: 0, width: this.textContent.length * 10, height: 20 };
      const size = sizeOf(this), candidate = this.className === 'music-title-candidate';
      if (candidate) {
        assert.notEqual(this.style.display, 'none');
        assert.equal(parseFloat(this.parent.style.width), state.width);
        state.probes.push(size);
      }
      const text = candidate ? this.firstChild.textContent : this.textContent;
      return { left: 0, width: state.width, height: Math.ceil(text.length / columns(size)) * size * 1.4 };
    }
  }
  const root = new Element(), title = new Element(), callout = new Element(), html = new Element();
  root.dataset = { design: 'rhine', albumPanel: 'true', layout: 'landscape' };
  html.dataset.theme = 'rhine';
  const nodes = { '#selection-title': title, '.album-callout': callout };
  root.querySelector = id => nodes[id] ??= new Element();
  const doc = Object.assign(new EventTarget(), { fonts, documentElement: html, timeline: { currentTime: now }, hidden: false,
    createElement: () => new Element(), createRange() { return {
      setStart(node, i) { this.size = sizeOf(node); this.i = i; }, setEnd() {},
      getBoundingClientRect() {
        state.ranges++;
        const cols = columns(this.size), width = this.size * state.advance;
        return { top: Math.floor(this.i / cols) * this.size * 1.4, left: (this.i % cols) * width, width };
      },
    }; } });
  const globals = { window: new EventTarget(), innerWidth: 1280, innerHeight: 960, document: doc,
    matchMedia: () => media, getComputedStyle: el => ({ fontSize: `${sizeOf(el)}px`, lineHeight: `${sizeOf(el) * 1.4}px`,
      fontWeight: el.weight || '700', fontStyle: 'normal', fontFamily: 'Test', letterSpacing: '0px',
      paddingLeft: '0px', paddingRight: '0px', getPropertyValue: () => '' }),
    ResizeObserver: class { observe() {} disconnect() {} },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(el, { attributeFilter }) { mutations.set(el, { notify: this.callback, attributeFilter }); }
      disconnect() { mutations.clear(); }
    },
    requestAnimationFrame(fn) { frames.add(fn); return fn; }, cancelAnimationFrame(fn) { frames.delete(fn); },
  };
  const restore = [];
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    globalThis[key] = value;
    restore.push(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  const controller = setupMusicTitleLayout(root);
  t.after(() => {
    controller.destroy();
    restore.forEach(fn => fn());
    assert.equal(frames.size + mutations.size, 0);
  });
  const select = (name, high = false) => {
    state.probes.length = state.ranges = 0;
    title.dataset.hiRes = String(high);
    controller.update(name, false);
    controller.flushPending();
    assert.equal(title.getAttribute('aria-label'), name);
    assert.equal(title.title, name);
    assert.equal(frames.size, 0, 'no work deferred past the selection');
    return { size: parseFloat(title.style['--album-title-size']), probes: state.probes.length, ranges: state.ranges };
  };
  const tick = (ms = 8) => {
    now += ms;
    for (const fn of [...frames]) { frames.delete(fn); fn(now); }
  };
  return { select, controller, root, title, callout, html, mutations, frames, state, fonts, tick, Element };
}

const tag = i => String(i).padStart(4, '0') + '星'.repeat(44);
const traverse = (select, count) => { for (let i = 1; i <= count; i++) select(tag(i)); };

test('a reversal past the glyph budget validates one size, re-reads all glyphs, then hides the idle probe', async t => {
  const { select, controller, callout, frames } = fixture(t);
  const cold = select(tag(0));
  assert.ok(cold.probes > 2 && cold.size < 44);
  traverse(select, 96); // 4608 glyphs: the original full layout must be gone.
  controller.prepare([{ title: tag(0), hiRes: false, dsd: false }]);
  await Promise.resolve();
  assert.equal(frames.size, 0, 'no idle search for a retained fit');
  const reverse = select(tag(0));
  assert.deepEqual(reverse, { ...cold, probes: 1 });
  assert.equal(reverse.ranges, 48);
  assert.deepEqual(select(tag(96)), { size: cold.size, probes: 0, ranges: 0 });
  assert.ok(callout.firstChild.children.every(el => el.style.display === 'none'));
  assert.equal(frames.size, 0);
  t.diagnostic(`candidate reads: cold ${cold.probes}, evicted ${reverse.probes}, full hit 0`);
});

test('invalidated fits use the exact original search, including clamped overflow and bounded eviction', t => {
  const { select, state } = fixture(t);
  const fitted = select(tag(0));
  traverse(select, 96);
  state.advance = 0.68;
  const changed = select(tag(0));
  assert.equal(state.probes[0], fitted.size);
  assert.equal(state.probes[1], 44);
  const clean = select(tag(101));
  assert.equal(changed.size, clean.size);
  assert.ok(changed.size < fitted.size);
  const huge = '超'.repeat(128);
  const clamped = select(huge);
  assert.equal(clamped.size, 20);
  assert.ok(clamped.ranges < huge.length);
  traverse(select, 96);
  assert.deepEqual(select(huge), { ...clamped, probes: 1 });
  traverse(select, 240);
  assert.deepEqual(select(huge), clamped, 'old fit is gone too');
});

test('live width, panel skin and font delivery take precedence over cached glyphs', t => {
  const { select, state, controller, title, mutations, html, fonts } = fixture(t);
  const regular = select(tag(0));
  state.width -= 72;
  const narrow = select(tag(0), true);
  assert.ok(narrow.size < regular.size && narrow.probes > 1);
  state.width += 72;
  assert.deepEqual(select(tag(0)), { size: regular.size, probes: 0, ranges: 0 });
  html.dataset.theme = 'lonetrail';
  state.advance = 0.58; // A changed child rule with unchanged h1 metrics.
  assert.ok(mutations.get(html).attributeFilter.includes('data-theme'));
  mutations.get(html).notify();
  controller.flushPending();
  assert.ok(parseFloat(title.style['--album-title-size']) < regular.size);
  state.advance = 0.5;
  fonts.dispatchEvent(new Event('loadingdone'));
  controller.flushPending();
  assert.equal(parseFloat(title.style['--album-title-size']), regular.size);
});

test('wrapped metadata retires ink but not validated runs; counters preserve Rolling Number output', t => {
  const { root, state, fonts, mutations } = fixture(t);
  const labels = setupMusicTextMotion(root);
  const artist = root.querySelector('#selection-artist');
  const show = (text, n = 1) => {
    state.ranges = 0;
    labels.update({ number: n, total: 15000, code: n, genresTotal: 20, genreIndex: 1, genre: 'A', genreName: 'A',
      genreNames: ['A'], format: 'FLAC', artist: text, meta: '2026' }, false);
    labels.flushPending();
    return state.ranges;
  };
  const short = 'Ensemble', wide = 'X'.repeat(64);
  try {
    show(short);
    assert.equal(show(wide), 0);
    assert.equal(artist.firstChild.children[1].children.length, 0);
    assert.equal(artist.children[1].textContent, wide);
    assert.equal(show(short), 0);
    assert.equal(artist.firstChild.children[1].children.length, short.length);
    show(wide);
    artist.firstChild.weight = '600';
    assert.equal(show(short), short.length, 'same width, new font requires all glyphs');
    assert.ok(mutations.get(root).attributeFilter.includes('data-family'));
    for (const invalidate of [() => fonts.dispatchEvent(new Event('loadingdone')), mutations.get(root).notify]) {
      show(wide);
      invalidate();
      labels.flushPending();
      assert.equal(show(short), short.length, 'a hidden run must not survive explicit invalidation');
    }
    for (const n of [0, 9, 99, 100, 1000, 1234567, 99]) {
      show(short, n);
      for (const [id, digits] of [['selection-number', 2], ['selection-code-number', 3]]) {
        const original = formatValue(n, { locales: 'en-US', format: { minimumIntegerDigits: digits, useGrouping: false } });
        assert.equal(root.querySelector('#' + id).firstChild.textContent, original);
      }
    }
  } finally { labels.destroy(); }
});

test('ruler publishes resting and reduced selections without empty frames, and still animates reversals', t => {
  const { Element, tick, frames } = fixture(t);
  const host = new Element(), ruler = setupMusicRuler(host);
  const group = { key: 'tracks', length: 32, at: i => ({ index: i, title: `Track ${i}` }) };
  const step = (row, direction, reduced = false) => ruler.update(group, row, reduced, { axis: 'row', direction }, row, true);
  try {
    step(0, 0); step(0, 0);
    assert.equal(frames.size, 0);
    const active = host.children.find(el => el.active);
    const start = active.style.transform;
    let writes = 0;
    active.style = new Proxy(active.style, { set(target, key, value) {
      if (key === 'transform') writes++;
      target[key] = value; return true;
    } });
    step(1, 1);
    assert.equal(frames.size, 1);
    tick(0.1);
    assert.equal(writes, 0, 'same three-decimal position is not republished');
    tick(); tick();
    assert.notEqual(active.style.transform, start);
    step(0, -1);
    assert.equal(active.getAttribute('aria-current'), 'true');
    for (let i = 0; i < 160 && frames.size; i++) tick();
    assert.equal(active.style.transform, start);
    assert.equal(frames.size, 0);
    step(31, -1, true);
    assert.equal(host.children.find(el => el.active).dataset.select, '31');
    assert.equal(frames.size, 0);
  } finally { ruler.destroy(); }
});
