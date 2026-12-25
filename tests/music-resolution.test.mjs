import assert from 'node:assert/strict';
import test from 'node:test';
import { matchingPreset, normalizeQuality, previewDimensions, qualityPresets, renderDimensions,
  resolutions, resolutionSettings, withQualityField } from '../src/render-quality.ts';
import { qualityMarkup, resolutionSummary } from '../src/quality-settings.ts';

const uhd = '3840x2160', hd = '1920x1080';
const pair = (renderResolution, displayResolution) => ({ renderResolution, displayResolution });
const pixels = id => id.split('x').map(Number);
const rasters = (settings, w = 1280, h = 720, scale = 1, dpr = 1, limit = 8192) => {
  const {width, height, displayWidth, displayHeight} = renderDimensions(settings, w, h, scale, dpr, limit);
  return [width, height, displayWidth, displayHeight];
};

test('fixed render and display grids are independent of DPI, stage scale and each other', () => {
  assert.equal(resolutions.at(-1), uhd);
  for (const render of resolutions) for (const display of resolutions) {
    const sizes = pair(render, display);
    assert.deepEqual(rasters(sizes, 1920, 1080, .8, 1.5), [...pixels(render), ...pixels(display)]);
    assert.deepEqual(rasters(sizes, 1366, 768), [...pixels(render), ...pixels(display)]);
  }
  const output = renderDimensions(pair(uhd, hd), 1280, 720, 1, 1, 4096);
  assert.match(resolutionSummary(output), /3840 × 2160 → .*1920 × 1080/);
  assert.deepEqual(previewDimensions(pair(uhd, hd), 320, 200, 1.5, 4096), {width:480, height:300});
});

test('automatic output follows native pixels; automatic rendering follows actual output', () => {
  assert.deepEqual(rasters(pair('auto', 'auto'), 1600, 900, .8, 1.25), [1600, 900, 1600, 900]);
  assert.deepEqual(rasters(pair('auto', hd), 3840, 2160, 1, 2), [1920, 1080, 1920, 1080]);
  assert.deepEqual(rasters(pair(uhd, 'auto')), [3840, 2160, 1280, 720]);
  assert.deepEqual(rasters(pair('auto', 'auto'), 7680, 2160), [3840, 1080, 3840, 1080]);
  assert.deepEqual(rasters(pair(uhd, hd), 1600, 1200), [2880, 2160, 1440, 1080]);
  assert.deepEqual(rasters(pair(uhd, hd), 900, 1600), [2160, 3840, 1080, 1920]);
  assert.deepEqual(rasters(pair(uhd, hd), 1920, 1080, 1, 1, 2048), [2048, 1152, 1920, 1080]);
  assert.equal(renderDimensions(pair(uhd, hd), 1280, 720, 1, 1, 2048).limited, true);
});

test('legacy scale and density do not leak into new settings or alter other quality choices', () => {
  for (const [name, preset] of Object.entries(qualityPresets)) {
    const {renderResolution, displayResolution, ...rest} = preset;
    assert.deepEqual(normalizeQuality({...rest, scale:150, pixelRatio:2}), preset);
    let quality = withQualityField({...preset, maxFps:90}, 'renderResolution', uhd);
    quality = withQualityField(quality, 'displayResolution', hd);
    assert.equal(matchingPreset(quality), name);
    assert.deepEqual(normalizeQuality(JSON.parse(JSON.stringify(quality))), {...rest, maxFps:90, ...pair(uhd, hd)});
    assert.deepEqual(resolutionSettings({...quality, shadows:0, lighting:'basic'}), pair(uhd, hd));
  }
  for (const bad of [null, {}, 2160, '4k', '4096x2160', '3840x2161', '1920x1080junk']) {
    assert.deepEqual(resolutionSettings(pair(bad, hd)), pair('auto', hd));
    assert.deepEqual(resolutionSettings(pair(uhd, bad)), pair(uhd, 'auto'));
  }
});

test('both themes and the standalone panel expose only direct size choices before advanced controls', () => {
  for (const design of ['rhine', 'archive', undefined]) {
    const settings = pair(uhd, hd);
    const html = qualityMarkup(normalizeQuality(settings), design);
    assert.doesNotMatch(html, /data-quality="(?:scale|pixelRatio)"|4096 × 2160/);
    for (const [key, size] of Object.entries(settings)) {
      const menu = html.split('<details')[0].match(new RegExp(`<select data-quality="${key}"[^>]*>(.*?)</select>`))[1];
      assert.deepEqual([...menu.matchAll(/value="([^"]+)"/g)].map(m => m[1]), ['auto', ...resolutions]);
      assert.equal(menu.match(/value="([^"]+)" selected/)[1], size);
      assert.match(menu, /3840 × 2160/);
    }
  }
});
