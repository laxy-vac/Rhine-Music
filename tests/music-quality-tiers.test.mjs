import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyMusicQualityPreset, contactKernelSize, matchingPreset, normalizeQuality, qualityPresets,
  shadowEffects, shadowMapSize, textureFiltering, transmissionScale, withQualityField,
} from '../src/render-quality.ts';
import { qualityMarkup } from '../src/quality-settings.ts';

const independent = { renderResolution: '3840x2160', displayResolution: '1920x1080',
  maxFps: 90, wave: 'reduced', terminalLight: 'off' };

test('old factory profiles follow the revised tiers, without overwriting independent settings', () => {
  const previous = {
    performance: ['low', 'basic', 'off', 1024, 0, .5, 0, .5, 4],
    original: ['medium', 'high', 'off', 2048, 32, 1, 100, 1, 16],
    high: ['high', 'high', 'smaa', 4096, 32, 1, 100, 1, 16],
    ultra: ['high', 'full', 'smaa', 4096, 64, 1, 100, 1, 16],
  };
  for (const [name, preset] of Object.entries(qualityPresets)) {
    const [modelDetail, lighting, antialias, shadows, aoSamples, aoResolution, depthOfField, transmission, anisotropy] = previous[name];
    const migrated = normalizeQuality({ modelDetail, lighting, antialias, shadows, aoSamples,
      aoResolution, depthOfField, transmission, anisotropy, ...independent });
    const applied = applyMusicQualityPreset({ ...qualityPresets.performance, ...independent }, preset);
    assert.deepEqual(migrated, { ...preset, ...independent });
    assert.deepEqual(applied, migrated);
    assert.equal(matchingPreset(applied, true), name);
    assert.deepEqual(normalizeQuality(JSON.parse(JSON.stringify(migrated))), applied);
  }
});

test('custom legacy combinations preserve both shadow choices and optical preferences', () => {
  for (const transmission of [.25, .5, .75, 1]) {
    const migrated = normalizeQuality({ antialias: 'off', transmission, shadows: 0, depthOfField: 60 });
    assert.equal(migrated.antialias, transmission > .5 ? 'msaa' : 'off');
    assert.deepEqual(normalizeQuality(migrated), migrated);
    assert.equal(withQualityField(migrated, 'antialias', 'off').antialias, 'off');
  }
  for (const shadows of [0, 1024, 2048, 4096]) for (const aoSamples of [0, 16, 32, 64]) {
    const old = { ...independent, shadows, aoSamples, aoResolution: .75, depthOfField: 35,
      lighting: 'full', modelDetail: 'low', antialias: 'smaa', anisotropy: 16 };
    const quality = normalizeQuality(old);
    assert.deepEqual(shadowEffects(quality.shadowStyle), { cast: shadows > 0, contact: aoSamples > 0 });
    assert.equal(quality.depthOfField, 35);
    assert.equal(quality.modelDetail, 'low');
    assert.equal(quality.lighting, 'full');
    assert.equal(matchingPreset(quality, true), 'custom');
    assert.deepEqual(withQualityField(quality, 'shadows', '8192'), quality);
    assert.deepEqual(normalizeQuality(quality), quality);
  }
});

test('quality is monotonic in visible features, with a single projected shadow and filtering budget', () => {
  assert.equal(shadowMapSize, 1024);
  assert.equal(contactKernelSize, 32);
  assert.deepEqual([0, 1, 2, 4, 8, 16].map(textureFiltering), [1, 1, 2, 4, 8, 8]);
  const signature = Object.values(qualityPresets).map(p => {
    const {cast,contact} = shadowEffects(p.shadowStyle);
    return [p.modelDetail, p.lighting, p.antialias, transmissionScale(p), cast, contact, p.depthOfField];
  });
  assert.deepEqual(signature, [
    ['medium','basic','off',.5,false,false,0],
    ['medium','high','msaa',1,false,true,100],
    ['high','high','msaa',1,true,true,100],
    ['high','full','smaa',1,true,true,100],
  ]);
});

test('the user picks visible effects, not numeric sampling knobs', () => {
  for (const structure of ['rhine', 'punk', 'minimal']) {
    const html = qualityMarkup(qualityPresets.original, 'rhine', 'array', true, structure);
    assert.equal(html.includes('data-quality="modelDetail"'), structure !== 'minimal');
  }
  const retired = ['aoSamples', 'aoResolution', 'shadows', 'transmission', 'anisotropy', 'scale', 'pixelRatio'];
  for (const design of ['rhine', 'archive', undefined]) {
    const q = withQualityField(qualityPresets.ultra, 'shadowStyle', 'contact');
    const html = qualityMarkup(q, design, 'shelf', !!design);
    for (const key of retired) {
      assert(!html.includes(`data-quality="${key}"`));
      assert(!Object.hasOwn(q, key));
    }
    assert.equal(html.includes('data-quality="terminalLight"'), design === 'rhine');
    assert.match(html, /data-quality="shadowStyle"[^>]*>[^\n]*value="contact" selected/);
    assert.match(html, /data-quality="antialias"[^>]*>[^\n]*value="smaa" selected/);
    assert.equal(withQualityField(q, 'depthOfField', '65').depthOfField, 65);
    assert.equal(withQualityField(q, 'antialias', 'msaa').antialias, 'msaa');
  }
});
