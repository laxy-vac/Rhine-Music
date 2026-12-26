import assert from 'node:assert/strict';
import test from 'node:test';
import { SRGBColorSpace } from 'three';
import { TrailPress } from '../src/trail-press.ts';

test('the press keeps one sRGB print stationary, repaints on delivery, and releases it on resize and teardown', async t => {
  const pending = Promise.withResolvers(), images = [], texts = [], strips = [];
  const ctx = new Proxy({
    createLinearGradient: () => ({addColorStop() {}}),
    createPattern: () => ({}),
    fillText(text) { texts.push(text); },
    drawImage(im, ...coords) { if (coords.length === 8) strips.push(coords); },
  }, {get: (obj, name) => obj[name] ?? (() => {})});
  const canvas = {width: 0, height: 0, getContext: kind => kind === '2d' ? ctx : null};
  ctx.canvas = canvas;
  const document = {fonts: {load: () => pending.promise}, createElement: kind => {
    assert.equal(kind, 'canvas'); return canvas;
  }};
  class Image {
    constructor() { images.push(this); }
    deliver() { this.complete = true; this.naturalWidth = 1600; this.naturalHeight = 900; this.onload(); }
    removeAttribute(name) { delete this[name]; }
  }
  for (const [name, value] of Object.entries({document, Image})) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true});
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  let wakes = 0, released = 0;
  const press = new TrailPress(() => wakes++);
  const uncover = () => press.get('vault', 1440, 720, false);
  const texture = uncover();
  texture.addEventListener('dispose', () => released++);
  assert.equal(texture.colorSpace, SRGBColorSpace);
  assert.equal(texture.generateMipmaps, false);
  assert.equal(images.length, 2);
  assert.ok(texts.includes('VAULT'));
  const revision = texture.version, words = texts.length;
  for (let i = 0; i < 120; i++) assert.equal(uncover(), texture);
  assert.equal(texture.version, revision); assert.equal(texts.length, words);
  images.forEach(im => im.deliver());
  pending.resolve([]); await pending.promise;
  assert.equal(wakes, 3); assert.equal(uncover(), texture);
  assert.equal(texture.version, revision + 1);
  assert.equal(press.get('fusion', 1440, 720, true), texture);
  assert.ok(texts.includes('FUSION'));
  const next = press.get('observatory', 900, 360, true);
  assert.notEqual(next, texture); assert.equal(released, 1);
  next.addEventListener('dispose', () => released++);
  const sky = images.at(-1);
  sky.deliver();
  press.get('observatory', 900, 360, true);
  assert.equal(strips.length, 3);
  assert.ok(Math.abs(strips[1][2] / strips[1][3] - strips[1][6] / strips[1][7]) < .003);
  let endpoint = 0;
  for (const [, , , , x, , width] of strips) {
    assert.ok(Math.abs(x - endpoint) < 1e-5);
    endpoint = x + width;
    assert.ok(Math.abs(endpoint * .6 - Math.round(endpoint * .6)) < 1e-5);
  }
  assert.equal(endpoint * .6, 900);
  const late = sky.onload;
  assert.equal(press.get('detail', 900, 360, true), next);
  press.dispose(); late();
  assert.equal(wakes, 4); assert.equal(released, 2);
  assert.ok(images.every(im => !im.onload && !im.src));
});
