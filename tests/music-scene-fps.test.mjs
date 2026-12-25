import assert from 'node:assert/strict';
import test from 'node:test';
import { Matrix4, Object3D } from 'three';
import { MatrixSamples, setRowMatrix } from '../src/music-scene-samples.ts';
import { columnStrength, settlingWave } from '../src/motion.ts';

test('the 9 × 48 moving pool shares exactly its half-row boundaries, including at negative wraps', () => {
  const samples = new MatrixSamples(9, 48);
  for (const [lane, row] of [[1.49, 12.9], [1.5, 13], [-7.5, -49.2], [-7.51, -49], [2060, 2402.99], [1.49, 12.9]]) {
    const focus = lane + .07, shoulder = row - 3.2;
    samples.begin(lane, row, shoulder, focus);
    const slots = new Map();
    for (let l = Math.round(lane) - 4; l <= Math.round(lane) + 4; l++) {
      for (let r = Math.floor(row) - 23; r <= Math.floor(row) + 24; r++) {
        for (const h of [r - .5, r, r + .5]) {
          const index = samples.index(h, l), key = `${h}:${l}`;
          assert(index >= 0);
          assert.equal(samples.rest(index), settlingWave(h - shoulder, 26.56) * columnStrength(l, focus));
          if (slots.has(key)) assert.equal(samples.get(index), slots.get(key));
          else {
            assert(Number.isNaN(samples.get(index)));
            slots.set(key, (index + 1) / 7);
            samples.set(index, slots.get(key));
          }
        }
      }
    }
    assert.equal(slots.size, 9 * 97);
    assert.equal(samples.index(Math.floor(row) - 24, Math.round(lane)), -1);
    assert.equal(samples.index(Math.floor(row), Math.round(lane) + 5), -1);
    assert.equal(samples.index(Math.floor(row) + .25, Math.round(lane)), -1);
    assert.equal(samples.index(Math.floor(row), Math.round(lane) - .1), -1);
  }
});

test('ripple distance table preserves all four quadrants without rounding', () => {
  const samples = new MatrixSamples(9, 48);
  for (let dx = -9; dx <= 9; dx++) for (let dy = -48; dy <= 48; dy += .5) {
    assert.equal(samples.radii[Math.abs(dx) * 97 + Math.abs(2 * dy)], Math.hypot(dy, dx * 2.2));
  }
});

test('row pitch, translation and hidden slots match Three XYZ composition', () => {
  const m = new Matrix4(), reference = new Object3D();
  for (let i = -255; i <= 255; i++) for (const scale of [0, 1]) {
    const x = i / 9, y = -4.6 + Math.cos(i), z = i * .62, pitch = i * .00054;
    reference.position.set(x,y,z); reference.rotation.set(pitch,0,0); reference.scale.setScalar(scale); reference.updateMatrix();
    setRowMatrix(m,x,y,z,pitch,scale);
    assert(m.equals(reference.matrix), `pitch ${pitch}, scale ${scale}`);
  }
});
