import assert from 'node:assert/strict';
import test from 'node:test';

// Select the Chromium linear() path, then feed both native representations
// identical interruption times. No wall-clock timing or browser is required.
const css = globalThis.CSS;
globalThis.CSS = { supports: () => true };
const { TitleTrack, createTitleReels } = await import('../src/music-title-reels.ts');
const { createArchiveReels } = await import('../src/music-archive-reels.ts');
const { setupMusicTitleLayout } = await import('../src/music-title.ts');
if (css) globalThis.CSS = css; else delete globalThis.CSS;

function harness(t) {
  const active = new Set(), log = { reads: 0, writes: 0, frames: 0, motions: 0, typography: 0 };
  const cleanup = [];
  t.after(() => cleanup.forEach(dispose => dispose()));
  class Element {
    children = []; dataset = {}; classList = { add() {} }; textContent = '';
    style = new Proxy({ setProperty(k, v) { this[k] = v; } }, {
      set(o, k, v) {
        log.writes++;
        if (['font', 'fontSize', 'letterSpacing', 'lineHeight', 'height', 'visibility'].includes(k)) log.typography++;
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
        return { top: 0, left, width: 10 + (this.i === 0 ? doc.shift : -doc.shift) };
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

test('a cached number retains proportional decimal-place geometry, never a digit template', t => {
  const { Element, doc, log, cleanup } = harness(t);
  const host = new Element(), reel = createArchiveReels(host, true);
  cleanup.push(() => reel.clear());
  function show(text, shift, width = 20) {
    doc.shift = shift;
    reel.value.textContent = text;
    reel.read(text, { left: doc.left, width, height: 24 }, 1)(false);
    const [units, tens] = host.children[1].children;
    assert.equal(tens.firstChild.textContent + units.firstChild.textContent, text);
    assert.equal(tens.style.width, `${10 + shift}px`);
    assert.equal(units.style.transform, `translateX(${10 + shift}px)`);
  }
  show('18', -3); show('81', 3);
  doc.left = 127.5;
  show('18', -3);
  assert.equal(log.reads, 4);
  host.weight = 700; show('18', -2);
  show('18', -1, 21);
  doc.fonts.status = 'loading'; show('18', 1, 21);
  doc.fonts.status = 'loaded'; reel.invalidate(); show('18', 2, 21);
  assert.equal(log.reads, 12);
});

test('retarget storage cannot change an earlier sample or alias a running spring', t => {
  const { Element, tick } = harness(t);
  const track = new TitleTrack(new Element(), 'transform', ([x, y]) => `translate(${x}px, ${y}px)`);
  track.set([12, 9]); track.move([8, 81]); tick(20);
  const first = track.sample(), copy = structuredClone(first);
  const borrowed = track.retargetSample();
  borrowed.value[0] -= 8;
  const target = [20, 0], origin = [copy.value[0] - 8, copy.value[1]];
  // Keep the old analytic evaluation order, including target + (from - target)
  // at local zero, where cancellation can round away a few low bits.
  const expected = ms => {
    const t = ms / 460, decay = Math.exp(-10 * t), value = [], velocity = [];
    target.forEach((end, i) => {
      const delta = origin[i] - end, limit = Math.max(Math.abs(delta), 1) * 12 / .46;
      const advance = Math.max(-limit, Math.min(limit, copy.velocity[i])) * .46 + 10 * delta;
      value.push(end + (delta + advance * t) * decay);
      velocity.push((advance - 10 * (delta + advance * t)) * decay / .46);
    });
    return { value, velocity };
  };
  track.move(target, borrowed);
  const next = track.sample();
  assert.deepEqual(next, expected(0));
  assert.deepEqual(track.retargetSample(), next);
  tick(8);
  assert.notDeepEqual(track.retargetSample(), next);
  assert.deepEqual(track.retargetSample(), expected(8));
  assert.deepEqual(first, copy);
  track.finish();
  assert.deepEqual(track.sample(), { value: [20, 0], velocity: [0, 0] });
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

test('reentering a partially retired row keeps the same type, clipped line height and live wheels', t => {
  const { Element, tick, log, cleanup, active } = harness(t);
  const ink = new Element(), controller = createTitleReels(ink, new Element());
  cleanup.push(() => controller.destroy());
  const long = Array.from('海图与星标 — Horizon 01', glyph), short = long.slice(0, 5);
  controller.render(long, 60, false);
  for (let i = 0; i < 106; i++) {
    if (i === 6) log.typography = log.motions = 0;
    tick(20);
    controller.render(i % 2 ? long : short, 60, true);
    const end = ink.children.at(-1);
    assert.ok(!end.hidden && active.has(end.firstChild.animation));
    assert.equal(end.firstChild.firstChild.style.lineHeight, '60px');
    assert.equal(end.firstChild.firstChild.style.height, '60px');
  }
  t.diagnostic(JSON.stringify({ typography: log.typography, motions: log.motions }));
  assert.equal(log.typography, 0);
  assert.equal(log.motions, 100 * (long.length - short.length));
  controller.finish();
  assert.equal(ink.children.map(slot => slot.firstChild.firstChild.textContent).join(''), '海图与星标 — Horizon 01');
  controller.render(short, 60, false);
  assert.ok(ink.children.slice(short.length).every(slot => slot.hidden));
  controller.render(long, 60, true);
  assert.ok(ink.children.every(slot => !slot.hidden));
});

test('revisiting a shelf reuses exact layouts but a new width or font still remeasures', t => {
  const { Element, doc, log, cleanup, tick } = harness(t);
  const raf = new Set(), nodes = new Map();
  let width = 512, replacements = 0;
  class Span extends Element {
    constructor() {
      super();
      Object.defineProperty(this, 'textContent', {
        get: () => this.text?.nodeValue ?? '',
        set: value => {
          replacements++;
          this.text = value ? { nodeType: 3, nodeValue: value, get textContent() { return this.nodeValue; } } : undefined;
        },
      });
    }
    get firstChild() { return this.text ?? this.children[0]; }
    getBoundingClientRect() { return { width, height: 60, left: 0, top: 0 }; }
    getContext() { return {}; }
  }
  class Observer { observe() {} disconnect() {} }
  const globals = { ResizeObserver: Observer, MutationObserver: Observer, innerWidth: 3840, innerHeight: 2160,
    requestAnimationFrame(fn) { raf.add(fn); return fn; }, cancelAnimationFrame(fn) { raf.delete(fn); } };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    globalThis[key] = value;
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  doc.createElement = () => new Span();
  doc.fonts = Object.assign(new EventTarget(), { status: 'loaded', ready: new Promise(() => {}) });
  globalThis.getComputedStyle = () => ({ fontSize: '44px', fontStyle: 'normal', fontWeight: '700',
    fontFamily: 'MiSans', lineHeight: '60px', letterSpacing: '-0.6px' });
  const root = new Span();
  root.dataset = { design: 'rhine', albumPanel: 'true' };
  root.querySelector = selector => {
    if (!nodes.has(selector)) nodes.set(selector, new Span());
    return nodes.get(selector);
  };
  const controller = setupMusicTitleLayout(root);
  cleanup.push(() => controller.destroy());
  const label = n => `Album ${String(n).padStart(4, '0')}`;
  const show = n => {
    tick(112);
    controller.update(label(n), true);
    controller.flushPending();
    assert.equal(nodes.get('#selection-title')['aria-label'], label(n));
    assert.equal(raf.size, 0);
  };
  for (let i = 0; i < 300; i++) show(i % 100);
  t.diagnostic(JSON.stringify({ reads: log.reads, replacements, animations: log.motions }));
  assert.equal(log.reads, 1000);
  assert.equal(log.motions, 328);
  assert.ok(replacements < 100);
  const before = log.reads;
  width = 428; show(0);
  assert.equal(log.reads - before, 10);
  doc.fonts.dispatchEvent(new Event('loadingdone')); controller.flushPending();
  assert.equal(log.reads - before, 20);
  tick(460);
  const ink = nodes.get('#selection-title').children[1];
  assert.equal(ink.children.map(slot => slot.firstChild.firstChild.textContent).join(''), label(0));
});

test('cold title probes keep the original first fit, including non-monotone wraps and the exact minimum', t => {
  const { Element, doc } = harness(t);
  class Observer { observe() {} disconnect() {} }
  const raf = new Set();
  const globals = { ResizeObserver: Observer, MutationObserver: Observer, innerWidth: 2560, innerHeight: 1440,
    requestAnimationFrame(fn) { raf.add(fn); return fn; }, cancelAnimationFrame(fn) { raf.delete(fn); } };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    globalThis[key] = value;
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  doc.fonts = Object.assign(new EventTarget(), { status: 'loaded', ready: new Promise(() => {}) });
  let base, acceptable, failRoot, order, batches, staged;
  const sizeOf = node => parseFloat(node.parent?.style.fontSize) || base;
  class Span extends Element {
    constructor() {
      super();
      this.style = new Proxy(this.style, { set: (o, k, value) => {
        if (k === 'fontSize' && this.className === 'music-title-candidate') staged++;
        o[k] = value; return true;
      } });
    }
    getBoundingClientRect() {
      const rect = { width: 20, left: 0, top: 0 };
      if (this.className === 'music-title-candidate') {
        if (staged) batches.push(staged);
        staged = 0;
        const size = parseFloat(this.style.fontSize);
        order.push(size);
        rect.height = base * 3.4 + (failRoot && !acceptable.has(size) ? 1.125 : 1);
      } else {
        const size = sizeOf(this);
        rect.height = size * 2 + (!failRoot && !acceptable.has(size) ? 1.125 : 1);
      }
      return rect;
    }
    getContext() { return { measureText: () => ({ width: 10 }) }; }
  }
  doc.createElement = () => new Span();
  doc.createRange = () => ({
    setStart(node, i) { this.node = node; this.i = i; }, setEnd() {},
    getBoundingClientRect() { return { top: Math.floor(this.i / 2) * sizeOf(this.node), left: this.i % 2 * 10, width: 10 }; },
  });
  globalThis.getComputedStyle = node => ({ fontSize: `${sizeOf(node)}px`, lineHeight: `${sizeOf(node)}px`,
    fontStyle: 'normal', fontWeight: '700', fontFamily: 'Test', letterSpacing: '0px', marginTop: '3px' });
  const grid = (high, low, n) => Array.from({ length: n }, (_, k) => high - ((high - low) * (k + 1)) / n);
  const run = (coarseHit, fineHit, initial = 43.75, mobile = false) => {
    base = initial; globalThis.innerWidth = mobile ? 700 : 2560;
    order = []; batches = []; staged = 0; failRoot = fineHit % 2 === 0;
    const coarse = grid(base, Math.min(base, mobile ? 18 : 20), 8);
    const overflow = coarseHit > 8;
    const fine = coarseHit && !overflow ? grid(coarse[coarseHit - 2] ?? base, coarse[coarseHit - 1], 16) : [];
    // Isolated successes with failures in between: a binary search can miss the first.
    acceptable = new Set(overflow ? [] : !coarseHit ? [base] :
      [coarse[coarseHit - 1], coarse[coarseHit + 1], fine[fineHit - 1], fine[fineHit + 1]].filter(Number.isFinite));
    const expected = overflow ? coarse.at(-1) : !coarseHit ? base : fine.find(size => acceptable.has(size));
    const name = overflow ? '海风与星光' : '海风与星 (AB)';
    const root = new Span(), nodes = {};
    root.dataset = { design: 'rhine', albumPanel: 'true' };
    root.querySelector = key => nodes[key] ??= new Span();
    const layout = setupMusicTitleLayout(root);
    try {
      layout.update(name, false); layout.flushPending();
      const title = nodes['#selection-title'], [spacer, ink] = title.children;
      assert.equal(title['aria-label'], name);
      assert.equal(title.style['--album-title-size'], `${expected}px`);
      assert.equal(spacer.style.height, `${(overflow ? 2 : 3) * expected + (overflow ? 0 : 3)}px`);
      assert.equal(ink.children.map(slot => slot.firstChild.firstChild.textContent).join(''), overflow ? '海风与…' : '海风与星AB');
      assert.equal(ink.children[2].style.transform, `translate(0px, ${expected}px)`);
      if (!overflow) assert.equal(ink.children[4].style.transform, `translate(0px, ${expected * 2 + 3}px)`);
      assert.equal(raf.size, 0);
      const checked = base === coarse[7] ? [base] : [base, ...coarse.slice(0, coarseHit),
        ...fine.slice(0, Math.min(fineHit, 15))];
      assert.deepEqual(order, checked);
      assert.ok(batches.length <= 9 && Math.max(...batches) <= 4);
      assert.ok(nodes['.album-callout'].firstChild.children.length <= 7);
      return batches.reduce((sum, n) => sum + n, 0);
    } finally { layout.destroy(); }
  };
  const costs = [];
  for (let i = 1; i <= 8; i++) for (let j = 1; j <= 16; j++) costs.push(run(i, j));
  t.diagnostic(JSON.stringify({ first: costs[0], mean: costs.reduce((x, y) => x + y) / costs.length, max: Math.max(...costs) }));
  assert.equal(costs[0], 7);
  assert.equal(Math.max(...costs), 24);
  assert.equal(run(0, 0), 1);
  run(8, 16, 44, true);
  assert.equal(run(9, 0), 9);
  assert.equal(run(9, 0, 18, true), 1);
});

test('proportional title advances and interrupted horizontal reversals use the same spring path', t => {
  const { Element, tick, cleanup } = harness(t);
  const ink = new Element(), title = createTitleReels(ink, new Element());
  cleanup.push(() => title.destroy());
  const control = new Element();
  const reference = new TitleTrack(control, 'transform', ([x, y]) => `translate(${x}px, ${y}px)`);
  reference.set([10, 0]);
  function show(x, y, animate = true) {
    title.render([{ ...glyph('x', 0), width: x }, { ...glyph('y', 1), x, y }], 60, animate);
    tick(112);
  }
  show(10, 0, false);
  const host = ink.children[1];
  let frames = 0;
  for (const x of [17, 7, 19, 9, 11]) {
    reference.move([x, 0]);
    show(x, 0);
    const { keys, options } = host.animation;
    frames += keys.length;
    assert.equal(host.animation.startTime, control.animation.startTime);
    assert.equal(options.duration, 460);
    if (keys.length === control.animation.keys.length) assert.deepEqual(keys, control.animation.keys);
    else {
      const coord = key => {
        assert.match(key.transform, /^translate\([^,]+px, 0px\)$/);
        return Number.parseFloat(key.transform.slice(key.transform.indexOf('(') + 1));
      };
      const [a, b] = keys.map(coord);
      const points = options.easing.slice(7, -1).split(',').map(Number);
      assert.equal(points.length, 49);
      points.forEach((p, i) => assert.ok(Math.abs(a + (b - a) * p - coord(control.animation.keys[i])) < 1e-9));
    }
  }
  t.diagnostic(`horizontal position keys: ${frames}`);
  assert.equal(frames, 10);
  reference.move([20, 60]);
  show(20, 60);
  assert.equal(host.animation.keys.length, 49);
  assert.deepEqual(host.animation.keys, control.animation.keys);
  reference.cancel();
});
