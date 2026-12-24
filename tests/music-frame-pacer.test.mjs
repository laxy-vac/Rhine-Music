import assert from 'node:assert/strict';
import test from 'node:test';
import { MusicFramePacer } from '../src/music-frame-pacer.ts';
import { qualityMarkup } from '../src/quality-settings.ts';
import { matchingPreset, normalizeQuality, qualityPresets, withQualityField } from '../src/render-quality.ts';

const caps = [0, 30, 60, 90, 120];

test('old or invalid limits stay uncapped; a saved cap changes no quality or motion field', () => {
  for (const maxFps of [undefined, null, true, -1, 45, '60', Infinity, NaN]) {
    assert.equal(normalizeQuality({ maxFps }).maxFps, 0);
  }
  for (const [name, preset] of Object.entries(qualityPresets)) {
    const { maxFps, ...legacy } = preset;
    assert.equal(maxFps, 0);
    assert.deepEqual(normalizeQuality(legacy), preset);
    for (const fps of caps) {
      const chosen = withQualityField(preset, 'maxFps', String(fps));
      const restored = normalizeQuality(JSON.parse(JSON.stringify(chosen)));
      assert.deepEqual(restored, { ...preset, maxFps: fps });
      assert.equal(matchingPreset(restored, true), name);
      assert.equal(withQualityField(restored, 'wave', 'off').maxFps, fps);
    }
  }
});

test('the shared music settings expose every cap and select the saved option in every layout', () => {
  for (const layout of ['shelf', 'array', 'grid']) {
    for (const maxFps of caps) {
      const html = qualityMarkup(normalizeQuality({ maxFps }), 'rhine', layout, true);
      const options = html.match(/<select data-quality="maxFps" aria-label="[^"]+">(.*?)<\/select>/)[1];
      const choices = Array.from(options.matchAll(/<option value="(\d+)" (selected)?>/g));
      assert.deepEqual(choices.map(match => Number(match[1])), caps);
      assert.deepEqual(choices.filter(match => match[2]).map(match => Number(match[1])), [maxFps]);
    }
  }
  assert.doesNotMatch(qualityMarkup(qualityPresets.original), /data-quality="maxFps"/);
});

test('refresh rates and limits compose without drift or dropping to an integer divisor', () => {
  for (const hz of [60, 75, 90, 120, 144, 165, 240]) {
    for (const cap of caps) {
      const pacer = new MusicFramePacer();
      const fps = Math.min(hz, cap || hz);
      const cadence = hz / fps;
      let count = 0, previous;
      for (let i = 0; i < hz * 10; ++i) {
        const ms = 123.456 + i * 1000 / hz;
        if (!pacer.canSubmit(ms, cap)) continue;
        if (previous !== undefined) {
          const gap = i - previous;
          assert.ok(gap === Math.floor(cadence) || gap === Math.ceil(cadence), `${hz} Hz / ${cap}: gap ${gap}`);
        }
        previous = i;
        pacer.submitted(ms);
        ++count;
      }
      assert.equal(count, fps * 10, `${hz} Hz / ${cap}`);
    }
  }
});

test('120 Hz at 120 FPS admits every callback for a minute, even with rounded RAF timestamps', () => {
  for (const precision of [1, 10, 1000]) {
    const pacer = new MusicFramePacer();
    for (let i = 0; i < 7200; ++i) {
      const ms = Math.round((37000.48 + i * 1000 / 120) * precision) / precision;
      const time = ms / 1000 * 1000;
      assert.ok(pacer.canSubmit(time, 120), `precision 1/${precision} ms, callback ${i}`);
      pacer.submitted(time);
    }
  }
});

test('GPU backpressure consumes no slot; resume, rewind and live changes never replay a backlog', () => {
  const pacer = new MusicFramePacer();
  assert.ok(pacer.canSubmit(0, 30));
  pacer.submitted(0);
  assert.equal(pacer.canSubmit(16, 30), false);
  assert.ok(pacer.canSubmit(34, 30)); // GPU busy, no draw
  assert.ok(pacer.canSubmit(41, 30));
  pacer.submitted(41);
  assert.equal(pacer.canSubmit(49, 30), false);
  assert.ok(pacer.canSubmit(67, 30));
  pacer.submitted(67);
  assert.ok(pacer.canSubmit(4084, 30));
  pacer.submitted(4084);
  assert.equal(pacer.canSubmit(4096, 30), false);
  assert.ok(pacer.canSubmit(4096, 120));
  pacer.submitted(4096);
  assert.equal(pacer.canSubmit(4096, 120), false);
  assert.ok(pacer.canSubmit(4097, 0));
  assert.ok(pacer.canSubmit(4098, 30));
  pacer.submitted(4098);
  assert.ok(pacer.canSubmit(1, 30));
});
