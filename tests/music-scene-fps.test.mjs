import assert from 'node:assert/strict';
import test from 'node:test';
import { Matrix4, Object3D } from 'three';
import { MatrixSamples, setRowMatrix } from '../src/music-scene-samples.ts';
import { columnStrength, damp, settlingWave } from '../src/motion.ts';
import { fullWaveAtAge, qualitySelectionWave } from '../src/quality-motion.ts';
import { MusicArrayCaseMotion, arrayNeighborLift, arrayHoverLift, ARRAY_SELECTED_BELL_LIFT } from '../src/music-array-motion.ts';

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

test('shared pulse factors match the original full wave, including travel and end fade', () => {
  const table = new MatrixSamples(9,48);
  const ease = t => { t = Math.min(1, Math.max(0,t)); return t*t*t*(t*(t*6-15)+10); };
  for (const age of [-.01,0,.013, .113,.2,.3,1,1.852,3.02,3.09,3.19,3.2,3.21,NaN]) {
    const sample = fullWaveAtAge(age);
    table.radii.forEach((distance, i) => {
      const x = distance - age*8;
      const before = !(age>=0 && age<=3.2) ? 0 : .8*ease(age/.2)*Math.exp(-age*1.15)*Math.cos(x*.58)*
        Math.exp(-.5*(x/3.4)**2)*ease((3.2-age)/.18);
      assert.equal(qualitySelectionWave('full',distance,age),before);
      assert.equal(sample(distance)*table.onset[i],before*ease(distance/1.2));
    });
  }
});

test('physical spring lookup follows keys through reversal, hover, retired lanes and duplicate returns', () => {
  const motion = new MusicArrayCaseMotion(), states = new Map();
  for (let frame=0;frame<120;frame++) {
    const cells = Array.from({length:80},(_,i)=>({ lane:Math.floor(i/20)+(frame>=50&&frame<70?1:0),row:12+i%20,key:`key-${i}` }));
    const selected=cells[frame%20+(frame>50?20:0)], hover=frame%3 ? cells[frame%15+20] : undefined;
    if (frame<30) cells.push({key:'return',lane:-1,row:12});
    cells.push({...selected,row:50});
    const dt=(1+frame%4)/240, reduced=frame===65;
    motion.step(cells,selected.key,selected.lane,selected.row,'full',hover?.key,dt,reduced);
    const positions=new Map(), seen=new Set();
    for(const cell of cells){
      if(seen.has(cell.key))continue;
      seen.add(cell.key);
      const active=cell.lane===selected.lane;
      const rise=cell.key===selected.key?ARRAY_SELECTED_BELL_LIFT:arrayNeighborLift(cell.row-selected.row);
      const target=active?rise+(hover?.lane===selected.lane?arrayHoverLift(cell.row-hover.row):0):0;
      const state=states.get(cell.key)??{value:target,velocity:0};
      if(reduced){state.value=target;state.velocity=0}else damp(state,target,active?13:7,dt);
      states.set(cell.key,state);positions.set(`${cell.lane}:${cell.row}`,Math.max(0,state.value));
    }
    for(const key of states.keys())if(!seen.has(key))states.delete(key);
    for(let lane=-1;lane<6;lane++)for(let row=11;row<33;row+=.5){
      const lo=positions.get(`${lane}:${Math.floor(row)}`)??0,hi=positions.get(`${lane}:${Math.ceil(row)}`)??0;
      assert.equal(motion.sample(lane,row),Number.isInteger(row)?lo:lo*.5+hi*.5);
    }
    assert.equal(motion.sample(selected.lane,50),0);
  }
  motion.clear();assert.equal(motion.sample(1,31),0);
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
