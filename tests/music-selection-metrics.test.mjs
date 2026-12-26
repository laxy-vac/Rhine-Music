import assert from 'node:assert/strict';
import test from 'node:test';
import { selectionMetrics } from '../src/music-selection-metrics.ts';

test('mixed media preserve the distinct header and detail display rules, in input order', () => {
  const tracks = [
    { format:'AAC', codec:'LC', lossless:false, duration:1, bitsPerSample:32, sampleRate:44100, bitrate:192000 },
    { format:'FLAC', duration:2, bitsPerSample:24, sampleRate:96000, bitrate:1248500, discNumber:4 },
    { format:'AAC', codec:'LC', lossless:false, duration:3, sampleRate:48000, bitrate:0 },
    { format:'FLAC', duration:4, bitsPerSample:16, sampleRate:NaN, bitrate:Infinity },
  ];
  assert.deepEqual(selectionMetrics(tracks), {
    duration:10, discs:4, lossy:false, summary:'AAC / FLAC · 16–24 bit / 44.1–96 kHz',
    formats:'AAC / LC · FLAC', depth:'16 bit–32 bit', rate:'44.1 kHz–96 kHz', bitrate:'192 kbps–1249 kbps',
  });
  tracks[1].duration = 22;
  assert.equal(selectionMetrics(tracks).duration,30);
  assert.equal(selectionMetrics([tracks[0]]).summary,'AAC · 44.1 kHz');
  assert.equal(selectionMetrics([tracks[0]]).lossy,true);
  assert.equal(selectionMetrics([]).lossy,false);
});

test('large compilations do not depend on engine argument limits, or on the current library', () => {
  const row = Object.freeze({format:'PCM', bitsPerSample:16, sampleRate:88200, duration:1, discNumber:2});
  const result = selectionMetrics(Array(150000).fill(row));
  assert.equal(result.duration,150000);
  assert.equal(result.discs,2);
  assert.equal(result.summary,'PCM · 16 bit / 88.2 kHz');
});
