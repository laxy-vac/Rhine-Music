import assert from 'node:assert/strict';
import test from 'node:test';

const previousCSS = globalThis.CSS;
globalThis.CSS = { supports: () => true };
const { TitleTrack, createTitleReels } = await import('../src/music-title-reels.ts');
const { createArchiveReels, archiveReelFrame } = await import('../src/music-archive-reels.ts');
if (previousCSS) globalThis.CSS = previousCSS; else delete globalThis.CSS;

// Run the original native effects alongside the shared clock. The reference
// interpolates the actual CSS keyframes and easing given to element.animate,
// independently of the driver's analytic sample() used for interruptions.
const numbers = s => s.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi).map(Number);
function painted(node, property) {
  const effect = node.effects.get(property);
  if (!effect) return numbers(node.style[property]);
  const { keys, points, currentTime, duration } = effect;
  const step = currentTime / duration * 48, i = Math.min(47, Math.floor(step));
  let t = step - i;
  if (points) t = points[i] + t * (points[i + 1] - points[i]);
  const start = keys[points ? 0 : i], end = keys[points ? 1 : i + 1];
  return start.map((x, k) => x + t * (end[k] - x));
}

function fixture(t) {
  const frames = new Set(), native = new Set(), cleanup = [];
  const stats = { animations: 0, keys: 0, cancels: 0, draws: 0, maxError: 0 };
  const media = Object.assign(new EventTarget(), { matches: false });
  const doc = { timeline: { currentTime: 100 }, hidden: false, createElement: () => new Node(),
    createRange() {
      return { setStart(_, i) { this.i = i; }, setEnd() {},
        getBoundingClientRect() { return { left: this.i * 9, width: 9 }; } };
    } };
  class Node {
    ownerDocument = doc; children = []; effects = new Map(); textContent = ''; dataset = {};
    style = { setProperty(key, value) { this[key] = value; } };
    classList = { add() {} };
    setAttribute(k, v) { this[k] = v; }
    get firstChild() { return this.children[0] ?? (this.textContent ? this : null); }
    append(...children) { children.forEach(c => { c.parent = this; this.children.push(c); }); }
    replaceChildren(...children) { this.children.length = 0; this.append(...children); }
    remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    animate(frames, { duration, easing }) {
      const key = Object.keys(frames[0])[0], node = this;
      const effect = { duration, keys: frames.map(f => numbers(f[key])),
        points: easing === 'linear' ? null : easing.slice(7, -1).split(',').map(Number),
        get currentTime() { return doc.timeline.currentTime - this.startTime; },
        cancel() { native.delete(this); node.effects.delete(key); stats.cancels++; },
      };
      assert.equal(effect.points?.length ?? frames.length, 49);
      assert.equal(duration, 460);
      stats.animations++; stats.keys += frames.length;
      node.effects.set(key, effect); native.add(effect);
      return effect;
    }
  }
  t.after(() => { cleanup.forEach(fn => fn()); assert.equal(frames.size + native.size, 0); });
  const globals = { document: doc, window: new EventTarget(), matchMedia: () => media,
    getComputedStyle: () => ({ direction: 'ltr' }),
    requestAnimationFrame(fn) { frames.add(fn); return fn; }, cancelAnimationFrame(fn) { frames.delete(fn); } };
  doc.fonts = { status: 'loaded' };
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    globalThis[name] = value;
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
  const tick = async ms => {
    await Promise.resolve(); // clock registration follows the scene's own RAF
    assert.ok(frames.size <= 1);
    doc.timeline.currentTime += ms;
    for (const effect of [...native]) if (effect.currentTime >= effect.duration) effect.onfinish?.();
    for (const fn of [...frames]) { frames.delete(fn); fn(doc.timeline.currentTime); }
  };
  const compare = (ref, live) => {
    assert.equal(live.effects.size, 0);
    for (const key of ['className', 'textContent', 'hidden']) assert.equal(live[key], ref[key]);
    for (const key of ['font', 'fontSize', 'lineHeight', 'letterSpacing', 'visibility', 'width'])
      assert.equal(live.style[key], ref.style[key]);
    for (const key of ['transform', 'clip-path', 'height']) {
      if (!ref.style[key]) continue;
      stats.draws++;
      const expected = painted(ref, key), got = painted(live, key);
      assert.equal(got.length, expected.length);
      for (let i = 0; i < got.length; ++i) {
        const error = Math.abs(got[i] - expected[i]);
        stats.maxError = Math.max(stats.maxError, error);
        if (!(error < 1e-8)) assert.fail(`${ref.className} ${key}: ${got} vs ${expected}`);
      }
    }
    assert.equal(live.children.length, ref.children.length);
    ref.children.forEach((child, i) => compare(child, live.children[i]));
  };
  return { Node, doc, native, frames, cleanup, stats, media, tick, compare };
}

function glyphs(n) {
  const rows = [
    ['0001 Formation No. 3', 'Original Soundtrack · Vol. 2'],
    ['0002 十月的远行 / A Quiet September'],
    ['0003 Midnight Transit ―', 'Coastal Survey（现场录音）'],
    ['0004 夕方の空と雲'],
    ['0005 Museum of Rain', 'Studio Edition'],
    ['0006 星图与港口：返航记录 · 影像集'],
  ][n];
  const height = [54, 48, 60, 55, 42, 58][n], result = [];
  let y = 0;
  for (const [line, text] of rows.entries()) {
    const kind = line && n === 0 ? 'translation' : 'main';
    const h = kind === 'translation' ? 28 : height;
    let x = 0;
    for (const [i, char] of [...text].entries()) {
      const width = /[\u3000-\uffef]/u.test(char) ? h / 1.4 : (0.3 + i % 5 * 0.03) * h;
      result.push({ key: `${kind}:${kind === 'main' ? line : 0}:${i}`, kind, text: char, x, y, width, height: h,
        font: `normal ${kind === 'main' ? 700 : 600} ${h / 1.4}px MiSans`, letterSpacing: '-0.6px' });
      x += width;
    }
    y += h;
  }
  return [result, y];
}

test('mixed title and metadata use one clock and match every native face, clip, height and position through reversals', async t => {
  const { Node, frames, cleanup, stats, native, tick, compare } = fixture(t);
  const batch = archiveReelFrame(new Node());
  function surface(shared) {
    const holder = new Node(), ink = new Node(), spacer = new Node(), artist = new Node(), count = new Node();
    holder.append(ink, spacer, artist, count);
    const title = createTitleReels(ink, spacer), reels = [createArchiveReels(artist, false), createArchiveReels(count, true)];
    cleanup.push(() => { title.destroy(); reels.forEach(r => r.clear()); });
    return { holder, update(n, direction) {
      const texts = [['Hillcrest Ensemble', '舟也', '林远、尹叶、赵河', 'Mara Keller', 'Y. Sato', '星野沙罗'][n], String(n + 98)];
      const calls = reels.map((r, i) => {
        r.value.textContent = texts[i];
        const commit = r.read(texts[i], { left: 0, height: 20, width: texts[i].length * 9 }, i ? direction : 0);
        return () => commit(!!direction);
      });
      calls.push(() => title.render(...glyphs(n), !!direction));
      if (!shared) { calls.forEach(fn => fn()); return; }
      calls.forEach(fn => batch.schedule(() => fn));
      batch.flush();
    } };
  }
  const ref = surface(false), live = surface(true);
  let last = 0, sharedEffects = 0;
  for (const n of [0, 1, 2, 3, 4, 5, 4, 3, 2, 1, 0, 5, 1, 5, 2, 4, 1]) {
    const dir = Math.sign(n - last); last = n;
    ref.update(n, dir);
    const before = stats.animations;
    live.update(n, dir);
    sharedEffects += stats.animations - before;
    compare(ref.holder, live.holder);
    await tick(8);
    compare(ref.holder, live.holder);
    if (n % 2) { await tick(12); compare(ref.holder, live.holder); }
  }
  assert.equal(sharedEffects, 0);
  assert.ok(stats.animations > 750 && stats.keys > 10000);
  assert.equal(frames.size, 1);
  for (let i = 0; i < 60; i++) { await tick(8); compare(ref.holder, live.holder); }
  assert.equal(frames.size + native.size, 0);
  assert.equal(stats.animations, stats.cancels);
  t.diagnostic(JSON.stringify({ ...stats, sharedEffects }));
});

test('shared interrupt velocity, current-time sampling before RAF, exact 460ms completion and small native restart', async t => {
  const { Node, doc, tick, frames, native, compare } = fixture(t);
  const node = new Node(), expected = new Node();
  const track = el => TitleTrack.translation(el, x => `translateY(${x}px)`);
  const a = track(node), b = track(expected);
  const rest = Array.from({ length: 24 }, () => track(new Node()));
  const finished = [];
  for (const tr of [a, b, ...rest]) tr.set([0]);
  TitleTrack.commit([() => rest.forEach(tr => tr.move([1])), () => a.move([25], undefined, () => finished.push(25))]);
  b.move([25]);
  await tick(8.25);
  doc.timeline.currentTime += 6.75;
  assert.deepEqual(a.sample(), b.sample());
  assert.ok(a.sample().velocity[0] > 0);
  TitleTrack.commit([() => a.move([-17], undefined, () => finished.push(-17))]);
  b.move([-17]);
  for (const ms of [1, 7.5, 10, 21, 0.5, 419.9]) {
    await tick(ms);
    assert.deepEqual(a.sample(), b.sample());
    compare(expected, node);
  }
  assert.deepEqual(finished, []);
  await tick(0.1);
  assert.deepEqual(finished, [-17]);
  assert.equal(frames.size + native.size, 0);
  TitleTrack.commit([() => a.move([30])]);
  assert.equal(native.size, 1);
  a.cancel();
});

test('a small native roll can be interrupted by a dense batch without losing velocity or firing a stale finish', async t => {
  const { Node, tick, frames, native, compare } = fixture(t);
  const live = new Node(), ref = new Node(), completed = [];
  const create = node => TitleTrack.translation(node, x => `translateY(${x}px)`);
  const a = create(live), b = create(ref);
  const others = Array.from({ length: 24 }, () => create(new Node()));
  for (const track of [a, b, ...others]) track.set([0]);
  TitleTrack.commit([() => a.move([80], undefined, () => completed.push(80))]);
  b.move([80]);
  await tick(39);
  assert.equal(native.size, 2);
  assert.ok(a.sample().velocity[0] > 0);
  TitleTrack.commit([() => a.move([-30], undefined, () => completed.push(-30)),
    () => others.forEach(tr => tr.move([10]))]);
  b.move([-30]);
  assert.equal(native.size, 1);
  for (const ms of [0, 11, 31, 381]) {
    await tick(ms);
    compare(ref, live);
    assert.deepEqual(a.sample(), b.sample());
    assert.deepEqual(completed, []);
  }
  await tick(37);
  assert.deepEqual(completed, [-30]);
  assert.equal(frames.size + native.size, 0);
});

test('reduced motion, hidden render, explicit finish and destruction drain a shared run', async t => {
  const { Node, doc, frames, media, cleanup, tick } = fixture(t);
  const ink = new Node(), spacer = new Node(), title = createTitleReels(ink, spacer);
  cleanup.push(() => title.destroy());
  const show = n => TitleTrack.commit([() => title.render(...glyphs(n), true)]);
  title.render(...glyphs(0), false);
  show(2); await tick(20);
  assert.equal(frames.size, 1);
  media.matches = true; media.dispatchEvent(new Event('change'));
  assert.equal(frames.size, 0);
  assert.equal(spacer.style.height, '120px');
  media.matches = false; show(0); await tick(8);
  assert.equal(frames.size, 1);
  doc.hidden = true; show(3);
  assert.equal(frames.size, 0);
  assert.equal(spacer.style.height, '55px');
  assert.equal(title.moving, false);
  doc.hidden = false; show(0); await tick(8);
  assert.equal(frames.size, 1);
  title.finish();
  assert.equal(spacer.style.height, '82px');
  assert.equal(frames.size, 0);
  show(4); title.destroy(); await tick(20);
  assert.equal(ink.children.length, 0);
  assert.equal(frames.size, 0);
});
