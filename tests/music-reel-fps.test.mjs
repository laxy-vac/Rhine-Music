import assert from 'node:assert/strict';
import test from 'node:test';

// Select the Chromium linear() path, then feed both native representations
// identical interruption times. No wall-clock timing or browser is required.
const css = globalThis.CSS;
globalThis.CSS = { supports: () => true };
const { TitleTrack, createTitleReels } = await import('../src/music-title-reels.ts');
const { createArchiveReels } = await import('../src/music-archive-reels.ts');
if (css) globalThis.CSS = css; else delete globalThis.CSS;

function harness(t) {
  const active = new Set(), log = { reads: 0, writes: 0, frames: 0, motions: 0 };
  const cleanup = [];
  t.after(() => cleanup.forEach(dispose => dispose()));
  class Element {
    children = []; dataset = {}; classList = { add() {} }; textContent = '';
    style = new Proxy({ setProperty(k, v) { this[k] = v; } }, {
      set(o, k, v) {
        log.writes++;
        if (k === 'font') delete o.lineHeight;
        o[k] = v;
        return true;
      },
    });
    get firstChild() { return this.children[0] ?? (this.textContent ? this : null); }
    get ownerDocument() { return doc; }
    setAttribute(k, v) { this[k] = v; }
    append(...nodes) { for (const node of nodes) { this.children.push(node); node.parent = this; } }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    animate(keys, options) {
      log.motions++; log.frames += keys.length;
      this.animation = { keys, options, currentTime: 0, cancel() { active.delete(this); } };
      active.add(this.animation);
      return this.animation;
    }
  }
  const doc = {
    fonts: { status: 'loaded' }, timeline: { currentTime: 100 }, left: 0, shift: 0,
    createElement: () => new Element(),
    createRange: () => ({
      setStart(_, i) { this.i = i; }, setEnd() {},
      getBoundingClientRect() {
        log.reads++;
        const left = doc.left + this.i * 10 + (this.i === 1 ? doc.shift : 0);
        return { left, width: 10 + (this.i === 0 ? doc.shift : -doc.shift) };
      },
    }),
  };
  const globals = { document: doc, window: new EventTarget(), matchMedia: () => new EventTarget(),
    getComputedStyle: node => ({ direction: 'ltr', fontWeight: node.weight }) };
  for (const [name, value] of Object.entries(globals)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    globalThis[name] = value;
    t.after(() => descriptor ? Object.defineProperty(globalThis, name, descriptor) : delete globalThis[name]);
  }
  const tick = ms => {
    doc.timeline.currentTime += ms;
    for (const animation of active) {
      animation.currentTime += ms;
      if (animation.currentTime >= animation.options.duration) animation.onfinish();
    }
  };
  return { Element, active, doc, tick, log, cleanup };
}

test('interrupted single-axis translations preserve all 49 samples, speed and the common clock', t => {
  const { Element, tick } = harness(t);
  const a = new Element(), b = new Element();
  const simple = TitleTrack.translation(a, x => `translateY(${-x * 100}%)`);
  const full = new TitleTrack(b, 'transform', ([x]) => `translateY(${-x * 100}%)`);
  const value = key => Number(key.transform.slice(11, -2));
  simple.set([0]); full.set([0]);
  for (const end of [1, 2, -1, 6, 0, -8]) {
    simple.move([end]); full.move([end]);
    const { keys, options } = a.animation;
    assert.equal(a.animation.startTime, b.animation.startTime);
    assert.equal(options.duration, 460);
    assert.equal(keys.length, 2);
    const points = options.easing.slice(7, -1).split(',').map(Number);
    assert.equal(points.length, 49);
    if (b.animation.keys.length === 49) {
      const [x, y] = keys.map(value);
      points.forEach((p, i) => assert.ok(Math.abs(x + p * (y - x) - value(b.animation.keys[i])) < 1e-9));
    }
    tick(112);
    assert.deepEqual(simple.sample(), full.sample());
    assert.notEqual(simple.sample().velocity[0], 0);
  }
  // A moving spring aimed at its exact current position still needs 49 keys.
  simple.move(simple.sample().value);
  assert.equal(a.animation.keys.length, 49);
  simple.cancel(); full.cancel();
});

const glyph = (text, n) => ({ text, key: `m${n}`, kind: 'main', x: n * 10, y: 0,
  width: 10, height: 60, font: 'normal 700 44px MiSans', letterSpacing: '-0.6px' });

test('100 selections at 112 ms retain rolling targets and bound native geometry/WAAPI work', t => {
  const { Element, tick, active, log, cleanup } = harness(t);
  const ink = new Element(), title = createTitleReels(ink, new Element());
  const hosts = Array.from({ length: 4 }, () => new Element());
  const reels = hosts.map((host, j) => createArchiveReels(host, j < 2));
  cleanup.push(() => { title.destroy(); reels.forEach(reel => reel.clear()); });
  for (let i = 0; i <= 100; i++) {
    if (i === 1) for (const key of Object.keys(log)) log[key] = 0;
    tick(112);
    const n = i % 100;
    const fields = [String(n + 1).padStart(2, '0'), String(n + 1).padStart(3, '0'),
      `Fixture ${String(n % 11).padStart(2, '0')}`, `${1980 + n % 42}  /  1 首曲目  /  3:00`];
    fields.forEach((text, j) => {
      const reel = reels[j];
      reel.value.textContent = text;
      reel.read(text, { left: 0, width: text.length * 10, height: 20 }, j < 2 ? 1 : 0)(i !== 0);
    });
    title.render(Array.from(`Album ${String(n).padStart(4, '0')}`, glyph), 60, i !== 0);
    if (i) assert.ok(active.size > 0);
  }
  t.diagnostic(JSON.stringify(log));
  assert.ok(log.motions >= 5 * 100);
  assert.equal(log.frames, 2 * log.motions);
  assert.ok(log.reads < 1600 && log.writes < 900);
  tick(460);
  assert.equal(active.size, 0);
  assert.equal(ink.children.map(slot => slot.firstChild.firstChild.textContent).join(''), 'Album 0000');
  const visible = hosts.map((host, j) => {
    const slots = host.children[1].children.map(slot => slot.firstChild.textContent);
    return (j < 2 ? slots.reverse() : slots).join('');
  });
  assert.deepEqual(visible, ['01', '001', 'Fixture 00', '1980  /  1 首曲目  /  3:00']);
});

test('reuse respects origin, same-width font changes, loading, explicit refresh and eviction', t => {
  const { Element, doc, log } = harness(t);
  const host = new Element(), reel = createArchiveReels(host, false);
  const show = (text = 'AB') => {
    reel.value.textContent = text;
    reel.read(text, { left: doc.left, width: text.length * 10, height: 20 }, 0)(false);
    return host.children[1].children[1].style.transform;
  };
  assert.equal(show(), 'translateX(10px)');
  doc.left = 26;
  assert.equal(show(), 'translateX(10px)');
  assert.equal(log.reads, 2);
  doc.shift = 2; host.weight = '700';
  assert.equal(show(), 'translateX(12px)');
  doc.shift = 3; doc.fonts.status = 'loading';
  assert.equal(show(), 'translateX(13px)');
  doc.shift = -2; doc.fonts.status = 'loaded'; reel.invalidate();
  assert.equal(show(), 'translateX(8px)');
  for (let i = 0; i < 65; i++) show(`AB${i}`);
  const before = log.reads;
  show(); assert.equal(log.reads - before, 2);
  reel.clear();
});

test('reused title faces restore line height after font changes and shrink to the final glyph', t => {
  const { Element, tick, cleanup } = harness(t);
  const ink = new Element(), title = createTitleReels(ink, new Element());
  cleanup.push(() => title.destroy());
  title.render([glyph('a', 0)], 60, false);
  const next = { ...glyph('甲', 0), font: 'normal 600 38px MiSans', width: 38, letterSpacing: '0px' };
  title.render([next], 60, true);
  const host = ink.firstChild, wheel = host.firstChild;
  assert.equal(wheel.children[1].style.transform, 'translateY(60px)');
  tick(460);
  assert.equal(wheel.firstChild.style.font, next.font);
  assert.equal(wheel.firstChild.style.lineHeight, '60px');
  assert.equal(wheel.firstChild.style.letterSpacing, '0px');
  title.render([glyph('b', 0)], 60, true);
  assert.equal(host.style.width, '38.3px');
  tick(460);
  assert.equal(host.style.width, '10.3px');
  assert.equal(wheel.firstChild.textContent, 'b');
});
