import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { normalizeProcessing, processingDefault } from '../src/audio-processing-model.mjs';
import { bandDestination, dbY, dragNode, fieldPosition, hzX, limits, nudge, plotBounds, scrub, selectedBand } from '../src/eq-gestures.ts';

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

test('the parametric index shows values, symbols and routing without duplicating edit controls', () => {
  const settings = params(Array.from({ length: 6 }, (_, type) => ({
    ...base, type, frequency: [10, 20, 996.14, 996.14, 95999.99, 96000][type], channels: type % 3,
    gain: type === 5 ? -36 : 3.25, q: type === 4 ? 35.123456 : 0.001,
  })));
  const html = renderEqControls(settings, 4);
  const ledger = html.slice(html.indexOf('class="eq-bank eq-ledger"'), html.indexOf('id="eq-inspector"'));
  assert.doesNotMatch(ledger, /<input|<select/);
  assert.equal(new Set([...ledger.matchAll(/class="eq-filter-symbol"[^>]*><path d="([^"]+)"/g)].map(m => m[1])).size, 6);
  assert.deepEqual([...ledger.matchAll(/class="eq-channel">(\w+)</g)].map(m => m[1]), ['LR', 'L', 'R', 'LR', 'L', 'R']);
  assert.deepEqual([...ledger.matchAll(/class="eq-db">([^<]+)</g)].map(m => m[1]), ['—', '—', '+3.25', '+3.25', '+3.25', '-36.00']);
  assert.match(ledger, /<strong>95999\.99<\/strong>/);
  assert.match(ledger, /<span class="eq-q">35\.123456</);
  assert.equal((ledger.match(/tabindex="0"/g) || []).length, 1);
  assert.match(ledger, /data-eq-focus-band="4"[^>]*aria-pressed="true"[^>]*tabindex="0"/);
  for (const field of ['type', 'channels', 'frequency', 'gain', 'q', 'enabled']) {
    assert.ok(html.includes(`data-processing-field="eq.bands.4.${field}"`));
  }
  assert.match(renderEqControls(params(Array(128).fill(base))), /data-eq-action="add-band" disabled/);
  assert.doesNotMatch(renderEqControls(params(Array(127).fill(base))), /data-eq-action="add-band" disabled/);
  assert.match(renderEqControls({ ...settings, bitPerfect: true }), /data-eq-action="add-band" disabled/);
});

test('roving keyboard selection follows each bank orientation and cannot leave its range', () => {
  const row = (i, key) => bandDestination('parametric', i, 128, key);
  assert.equal(row(0, 'ArrowDown'), 1);
  assert.equal(row(1, 'ArrowUp'), 0);
  assert.equal(row(0, 'PageDown'), 10);
  assert.equal(row(9, 'PageUp'), 0);
  assert.equal(row(119, 'PageDown'), 127);
  assert.equal(row(125, 'End'), 127);
  assert.equal(row(127, 'Home'), 0);
  assert.equal(row(127, 'ArrowRight'), 127);
  assert.equal(row(0, 'Enter'), undefined);
  assert.equal(bandDestination('parametric', -1, 0, 'End'), undefined);
  assert.equal(bandDestination('graphic', 30, 32, 'ArrowRight'), 31);
  assert.equal(bandDestination('graphic', 31, 32, 'ArrowLeft'), 30);
  assert.equal(bandDestination('graphic', 0, 5, 'ArrowUp'), 1);
});

test('readout marks follow the logarithmic Hz/Q and linear dB edit domains', () => {
  for (const [field, { min, max }] of Object.entries(limits)) {
    assert.equal(fieldPosition(field, min), 0);
    assert.equal(fieldPosition(field, max), 1);
    const centre = field === 'gain' ? 0 : Math.sqrt(min * max);
    assert.ok(Math.abs(fieldPosition(field, centre) - .5) < 1e-12);
  }
  assert.equal(fieldPosition('q', 0), 0); // a bypassed, imported band may have Q = 0
});

test('graphic endpoints keep all independent faders and one editable gain', () => {
  for (const count of [5, 32]) {
    const bands = Array.from({ length: count }, (_, i) => ({ ...base, type: 2, frequency: 25.25 * (i + 1), q: 0, locked: i === 0 }));
    const html = renderEqControls(normalizeProcessing({ eq: { mode: 'graphic', bands } }, { clamp: false }), count - 1);
    assert.equal((html.match(/class="eq-graphic-gain"/g) || []).length, count);
    assert.equal((html.match(/data-eq-adjust="gain"/g) || []).length, 1);
    assert.match(html, /data-processing-field="eq.bands.0.gain"[^>]* disabled/);
    assert.match(html, /data-eq-derived="frequency"/);
    assert.match(html, /data-eq-derived="q"/);
    assert.doesNotMatch(html, /eq-ledger|eq-filter-symbol|data-eq-action="add-band"/);
  }
});
