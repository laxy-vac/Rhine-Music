import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(id, ctx, next) {
  if (ctx.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(id)) id += '.ts';
  return next(id, ctx);
} });
const { setupMusicRuler } = await import('../src/music-ruler.ts');
hooks.deregister();

// Run the controller's real springs, pool recycling and focus handoff. Count
// DOM setters, not painted frames; the simulated clock never consults a GPU.
function fixture(t) {
  const frames = new Set(), counts = {};
  const hit = name => counts[name] = (counts[name] || 0) + 1;
  const reset = () => { for (const k in counts) delete counts[k]; };
  let now = 500;
  t.mock.method(performance, 'now', () => now);
  class Node extends EventTarget {
    attrs = new Map();
    classList = { add() {}, toggle: (_, active) => { this.active = active; } };
    dataset = new Proxy({}, { set(o, k, v) { hit(k); o[k] = v; return true; } });
    style = new Proxy({}, { set(o, k, v) { if (k === 'width') hit(k); o[k] = v; return true; } });
    set title(text) { hit('title'); this.attrs.set('title', text); }
    get title() { return this.attrs.get('title') ?? ''; }
    setAttribute(k, v) { hit(k); this.attrs.set(k, v); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    removeAttribute(k) { this.attrs.delete(k); }
    replaceChildren(...children) { this.children = children; }
    appendChild(child) { this.mark = child; }
    focus() {
      assert.ok(!this.disabled);
      document.activeElement?.dispatchEvent(new Event('blur'));
      document.activeElement = this;
      this.dispatchEvent(new Event('focus'));
    }
  }
  const globals = {
    document: { createElement: () => new Node() }, window: new EventTarget(),
    getComputedStyle: () => ({ getPropertyValue: () => '' }), matchMedia: () => new EventTarget(),
    requestAnimationFrame(cb) { frames.add(cb); return cb; }, cancelAnimationFrame(cb) { frames.delete(cb); },
  };
  let ruler;
  t.after(() => { ruler?.destroy(); assert.equal(frames.size, 0); });
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    globalThis[key] = value;
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  const host = new Node();
  ruler = setupMusicRuler(host);
  const advance = (n = 1) => {
    for (let i = 0; i < n; i++) {
      now += 8;
      for (const run of [...frames]) { frames.delete(run); run(now); }
    }
  };
  return { ruler, host, advance, frames, reset, counts };
}

function group(length, key = 'tracks') {
  const tracks = Array.from({ length }, (_, n) => ({ index: 7 + 3 * n, title: `Track ${n}`, recordIndex: 0 }));
  return { length, key, at: i => tracks[i] };
}

function verify(host, items, row, loop) {
  let current = 0;
  for (const b of host.children) {
    const visible = b.dataset.visible === 'true';
    assert.equal(!b.disabled, visible);
    assert.equal(b.tabIndex, visible ? 0 : -1);
    assert.equal(b.getAttribute('aria-hidden'), String(!visible));
    const step = Number(b.dataset.rulerStep);
    if (!Number.isFinite(step)) {
      assert.equal(b.dataset.select, undefined);
      assert.equal(b.getAttribute('aria-label'), null);
      assert.equal(b.title, '');
      assert.ok(!visible && !b.active);
      continue;
    }
    const index = row + step, item = items.at(loop ? (index % items.length + items.length) % items.length : index);
    assert.equal(b.dataset.select, String(item.index));
    assert.equal(b.title, item.title);
    assert.equal(b.getAttribute('aria-label'), `${host.getAttribute('aria-label')} ${item.title}`);
    assert.equal(b.getAttribute('aria-current'), String(step === 0));
    assert.equal(b.getAttribute('aria-pressed'), String(step === 0));
    assert.equal(b.active, step === 0);
    current += Number(b.active);
  }
  assert.equal(current, Number(items.length > 0));
}

test('100 ruler selections keep all physical steps current without rewriting every track identity', t => {
  const { host, ruler, advance, reset, counts } = fixture(t);
  const items = group(100);
  const update = row => ruler.update(items, items.at(row).index, false, { axis: 'row', direction: 1 }, row, true);
  update(0); reset();
  for (let i = 1; i <= 100; i++) {
    update(i % 100); advance(14);
    verify(host, items, i % 100, true);
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.title >= 98 && counts.title <= 100);
  assert.equal(counts.select, counts.title);
  assert.equal(counts['aria-label'], counts.title);
  assert.equal(counts.rulerStep, 1600 + counts.title);
  assert.equal(counts.width ?? 0, 0);
  assert.equal(counts['aria-current'], 200);
  assert.equal(counts['aria-pressed'], 200);
});

test('same-album tracks, loop reversal, focus recovery, live title and accessible prefix', t => {
  const { host, ruler, advance, frames } = fixture(t);
  const items = group(13);
  const update = (row, direction) => ruler.update(items, items.at(row).index, false, { axis: 'row', direction }, row, true);
  update(12, 1);
  const focused = host.children.find(b => b.dataset.rulerStep === '-5');
  focused.focus();
  update(0, 1); advance(4); verify(host, items, 0, true);
  update(12, -1); advance(3); verify(host, items, 12, true);
  update(0, 1); advance(180); verify(host, items, 0, true);
  assert.ok(focused.disabled);
  assert.equal(document.activeElement, host.children.find(b => b.active));
  assert.equal(frames.size, 0);
  items.at(0).title = '同册 / 曲一';
  host.setAttribute('aria-label', '选择曲目');
  update(0, 0); verify(host, items, 0, true);
  const short = group(3, 'finite');
  ruler.update(short, short.at(1).index, true, undefined, 1, false);
  verify(host, short, 1, false);
  const empty = group(0, 'empty');
  ruler.update(empty, -1, true);
  verify(host, empty, 0, false);
});
