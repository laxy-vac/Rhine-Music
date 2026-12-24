import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { normalizeProcessing, processingDefault } from '../src/audio-processing-model.mjs';
import { dbY, dragNode, hzX, nudge, plotBounds, scrub, selectedBand } from '../src/eq-gestures.ts';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.startsWith(src) && /^\.\/[\w-]+$/.test(name)) name += '.ts';
    return next(name, context);
  },
});
const { renderEqControls } = await import('../src/eq-controls.ts');
hooks.deregister();

const base = { ...processingDefault.eq.bands[5], frequency: 996.14, gain: 3.25, type: 3, q: 0.707 };
const params = bands => normalizeProcessing({ eq: { mode: 'parametric', bands } }, { clamp: false });

test('the bank shares one inspector without changing the preset shape or order', () => {
  for (const count of [1, 10, 128]) {
    const settings = params(Array.from({ length: count }, (_, i) => ({ ...base, frequency: 20000 - i * 10 })));
    const before = structuredClone(settings);
    const html = renderEqControls(settings, count - 1);
    assert.equal((html.match(/id="eq-inspector"/g) || []).length, 1);
    assert.equal((html.match(/data-eq-node=/g) || []).length, count);
    assert.equal((html.match(/data-eq-focus-band=/g) || []).length, count);
    assert.equal((html.match(/data-eq-adjust=/g) || []).length, 3);
    assert.ok(html.includes(`data-processing-field="eq.bands.${count - 1}.frequency"`));
    assert.doesNotMatch(html, /eq-parameter-dial|eq-strip-scroll/);
    assert.deepEqual(settings, before);
  }
});

test('empty and shortened banks select only valid indices, including duplicate frequencies', () => {
  assert.equal(selectedBand([]), -1);
  assert.equal(selectedBand([base, base], 1), 1);
  assert.equal(selectedBand([base], 127), 0);
  assert.equal(selectedBand(processingDefault.eq.bands), 5);
  const empty = renderEqControls(params([]));
  assert.doesNotMatch(empty, /id="eq-inspector"|data-eq-node=/);
  assert.match(empty, /data-eq-action="add-band"/);
});

test('screen-space offsets map back to the same logarithmic frequency and gain with preamp', () => {
  for (const [width, height, preamp] of [[350, 136, -14], [1140, 252, 6], [1670, 330, 30]]) {
    const p = plotBounds(width, height, [base], preamp);
    const dx = hzX(p, 1800) - hzX(p, base.frequency);
    const dy = dbY(p, preamp - 5.5) - dbY(p, preamp + base.gain);
    assert.deepEqual(dragNode(p, base, 'parametric', dx, dy), { frequency: 1800, gain: -5.5 });
    assert.deepEqual(dragNode(p, base, 'graphic', dx, dy), { gain: -5.5 });
    assert.deepEqual(dragNode(p, base, 'parametric', 0, dy), { gain: -5.5 });
    assert.deepEqual(dragNode(p, base, 'parametric', dx, 0), { frequency: 1800 });
    assert.deepEqual(dragNode(p, base, 'parametric', 0, 0), {});
  }
});

test('locked and cutoff bands cannot acquire unintended gain; limits remain model-valid', () => {
  const p = plotBounds(1000, 220, [base], 0);
  assert.deepEqual(dragNode(p, { ...base, locked: true }, 'parametric', 100, 100), {});
  for (const type of [0, 1]) assert.deepEqual(dragNode(p, { ...base, type }, 'parametric', -9000, 100), { frequency: 20 });
  for (const direction of [-1, 1]) {
    const moved = dragNode(p, base, 'parametric', direction * 10000, direction * 10000);
    assert.equal(moved.gain, -direction * 36);
    assert.doesNotThrow(() => params([{ ...base, ...moved }]));
  }
});

test('scrubbing and fine adjustments preserve the full editor domain', () => {
  assert.equal(nudge('frequency', 1000, 48), 2000);
  assert.equal(nudge('gain', 0, 0.1), 0.01);
  assert.equal(scrub('q', 0.707, -240), 0.001);
  assert.equal(scrub('frequency', 100, 240), 96000);
  assert.equal(scrub('frequency', 100, -240), 10);
  assert.equal(scrub('gain', -2, 35), 1.5);
  const p = plotBounds(800, 240, [{ ...base, frequency: 10 }, { ...base, frequency: 96000 }], 0);
  assert.equal(hzX(p, 10), p.left);
  assert.equal(hzX(p, 96000), p.right);
});

test('graphic mode retains direct faders; LSP never renders the standard preview', () => {
  const graphic = renderEqControls(processingDefault);
  assert.equal((graphic.match(/class="eq-graphic-gain"/g) || []).length, 10);
  assert.doesNotMatch(graphic, /data-eq-adjust="(?:frequency|q)"|data-eq-action="remove-band"/);
  const lsp = renderEqControls(normalizeProcessing({ eq: { engine: 'lsp' } }));
  assert.match(lsp, /lsp-native-editor/);
  assert.doesNotMatch(lsp, /eq-response-chart|eq-inspector|data-eq-adjust/);
});
