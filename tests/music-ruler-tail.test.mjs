import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(id, context, next) {
  if (context.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(id)) id += '.ts';
  return next(id, context);
} });
const { setupMusicRuler } = await import('../src/music-ruler.ts');
hooks.deregister();

function fixture(t) {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const frames = new Set();
  const media = Object.assign(new EventTarget(), { matches: false });
  class Node extends EventTarget {
    attrs = new Map();
    style = {};
    steps = [];
    dataset = new Proxy({}, { set: (o, key, value) => {
      if (key === 'rulerStep') this.steps.push(value);
      o[key] = value; return true;
    } });
    classList = { add() {}, toggle: (_, active) => { this.active = active; } };
    setAttribute(key, value) { this.attrs.set(key, value); }
    getAttribute(key) { return this.attrs.get(key) ?? null; }
    removeAttribute(key) { this.attrs.delete(key); }
    replaceChildren(...children) { this.children = children; }
    appendChild(child) { this.mark = child; }
    focus() {
      assert.equal(this.disabled, false);
      document.activeElement?.dispatchEvent(new Event('blur'));
      document.activeElement = this;
      this.dispatchEvent(new Event('focus'));
    }
  }
  const globals = {
    window: new EventTarget(), document: { createElement: () => new Node() },
    matchMedia: () => media, getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame(fn) { frames.add(fn); return fn; }, cancelAnimationFrame(fn) { frames.delete(fn); },
  };
  let ruler;
  t.after(() => { ruler?.destroy(); assert.equal(frames.size, 0); });
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    globalThis[name] = value;
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  const host = new Node();
  ruler = setupMusicRuler(host);
  const advance = () => {
    now += 8;
    assert.ok(frames.size <= 1);
    for (const fn of [...frames]) { frames.delete(fn); fn(now); }
  };
  return { ruler, host, buttons: host.children, advance, media, frames };
}

function group(key, length) {
  return { key, length, reads: 0, at(row) {
    this.reads++;
    return { index: 1000 * key + row, title: `Track ${key}/${row}` };
  } };
}

test('a wider instrument pitch and a return to the original theme preserve focus and every target', t => {
  const { ruler, host, buttons } = fixture(t);
  ruler.update(group(1, 20), 1005, true, undefined, 5);
  const target = buttons.find(button => button.active);
  target.focus();
  const labels = buttons.map(b => b.dataset.select);
  const refresh = (width, gap) => {
    globalThis.getComputedStyle = () => ({ getPropertyValue: name => ({'--tick-width': width, '--tick-gap': gap})[name] ?? '' });
    ruler.refreshMetrics();
    assert.equal(host.style.width, `${(12 * width + 11 * gap).toFixed(3)}px`);
    assert.equal(target.style.transform, `translate3d(${(5 * (width + gap)).toFixed(3)}px, 0, 0)`);
    assert.equal(document.activeElement, target);
    assert.equal(buttons.filter(b => !b.disabled).length, 12);
    assert.deepEqual(buttons.map(b => b.dataset.select), labels);
  };
  refresh(19, 1); refresh(3, 8);
});

test('compact observatory targets wrap, preserve a real focused record, and restore the ordinary ruler', t => {
  const { ruler, host, buttons, advance } = fixture(t);
  const files = group(1, 7);
  const visible = () => buttons.filter(b => !b.disabled).sort((a,b) => Number(a.dataset.rulerStep)-Number(b.dataset.rulerStep));
  const ids = () => visible().map(b => Number(b.dataset.select));
  const size = (count, width = 20) => {
    globalThis.getComputedStyle = () => ({ getPropertyValue: name => ({'--tick-width':width,'--tick-gap':1,'--tick-count':count})[name] ?? '' });
    ruler.refreshMetrics();
  };
  ruler.update(files, 1006, true, undefined, 6, true);
  const focused=visible()[5];focused.focus();
  size(3);
  assert.equal(host.style.width, '62.000px');
  assert.deepEqual(ids(), [1005,1006,1000]);
  assert.equal(document.activeElement,focused);
  assert.equal(document.activeElement.dataset.select, '1005');
  ruler.update(files, 1000, true, {axis:'row',direction:1}, 0, true);
  assert.deepEqual(ids(), [1006,1000,1001]);
  assert.equal(document.activeElement.dataset.select, '1000');
  size(5,19);assert.deepEqual(ids(), [1005,1006,1000,1001,1002]);
  size(undefined,23);
  assert.deepEqual(ids(), [1000,1001,1002,1003,1004,1005,1006]);
  assert.equal(host.dataset.overflow,'false');
  assert.equal(document.activeElement.dataset.select, '1000');
  assert.equal(document.activeElement.active,true);
  const long = group(2, 40);
  ruler.update(long, 2039, false, {axis:'lane',direction:1}, 39, false);
  advance(); size(3);
  assert.deepEqual(ids(), [2037,2038,2039]);
  assert.equal(document.activeElement.dataset.select, '2039');
  size(undefined); assert.equal(visible().length,12);
  assert.equal(visible().at(-1).dataset.select,'2039');
});

test('a resize before RAF cannot undo an already exposed ruler window for a frame', t => {
  const { ruler, buttons, frames } = fixture(t);
  ruler.update(group(1,20),1000,false,undefined,0,true);
  const active=buttons.find(b=>b.active);
  active.focus();
  globalThis.getComputedStyle = () => ({ getPropertyValue: name => ({'--tick-width':20,'--tick-gap':1,'--tick-count':3})[name] ?? '' });
  window.dispatchEvent(new Event('resize'));
  assert.equal(document.activeElement,active);
  // The browser stamps this frame before firing its resize callback. Its
  // timestamp can precede performance.now() from inside that callback.
  assert.equal(frames.size,1);
  for(const fn of [...frames]) {frames.delete(fn);fn(performance.now()-5);}
  assert.equal(buttons.filter(b=>!b.disabled).length,3);
  assert.equal(active.disabled,false);
  assert.equal(document.activeElement,active);
});

test('synchronous large jumps publish only the final hit targets, including the reverse jump', t => {
  const { ruler, buttons, frames } = fixture(t), files = group(1, 200);
  for (const row of [14, 54, 114, 54, 14]) {
    for (const b of buttons) b.steps.length = 0;
    files.reads = 0;
    ruler.update(files, 1000 + row, true, undefined, row);
    assert.equal(files.reads, buttons.length);
    for (const b of buttons) {
      const actual = row + Number(b.dataset.rulerStep);
      assert.equal(b.dataset.select, String(1000 + actual));
      assert.equal(b.title, `Track 1/${actual}`);
      assert.equal(b.active, actual === row);
      assert.ok(b.steps.length <= 1, 'a recycled button must not publish a transient displacement');
    }
  }
  ruler.destroy();
  assert.equal(frames.size, 0);
});

test('a regroup during reversal retains displayed ticks, then rebinds focus and clears departed items', t => {
  const { ruler, buttons, advance, media, frames } = fixture(t);
  const files = group(1, 128);
  for (const row of [18, 19, 20, 21, 20, 19]) {
    ruler.update(files, 1000 + row, false, undefined, row);
    advance(); advance();
  }
  const before = buttons.filter(b => !b.disabled).map(b => [b, b.style.transform]);
  assert.ok(before.length >= 11);
  before.at(-1)[0].focus();
  ruler.update(group(2, 70), 2040, false, { axis: 'lane', direction: 1 }, 40, true);
  for (const [button, position] of before) {
    assert.equal(button.style.transform, position);
    assert.equal(Number(button.dataset.select), 2040 + Number(button.dataset.rulerStep));
  }
  advance();
  ruler.update(group(3, 3), 3001, false, undefined, 1);
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  advance();
  assert.equal(frames.size, 0);
  assert.equal(document.activeElement.dataset.select, '3001');
  assert.deepEqual(buttons.filter(b => !b.disabled).map(b => b.dataset.select).sort(), ['3000', '3001', '3002']);
  ruler.update(group(4, 0), -1, true);
  for (const b of buttons) {
    assert.ok(b.disabled && !b.active);
    assert.equal(b.dataset.select, undefined);
    assert.equal(b.dataset.rulerStep, undefined);
    assert.equal(b.getAttribute('aria-label'), null);
  }
});
