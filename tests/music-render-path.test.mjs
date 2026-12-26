import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import { MusicPartDrawSlots } from '../src/music-part-draw-slots.ts';
import { MusicFrameViewport } from '../src/music-frame-viewport.ts';
import { MusicArrayAppearance } from '../src/music-array-appearance.ts';
import { MusicInstanceDrawList } from '../src/music-instance-draw-list.ts';
import { MusicInstanceTransforms } from '../src/music-instance-transforms.ts';
import { renderWithTransmissionReuse } from '../src/music-transmission-reuse.ts';
import { MusicShelfBatches } from '../src/music-shelf-batches.ts';

test('mixed ARRAY keeps instance order, row tint and ownership across both glass passes and exceptions',()=>{
  const list=new MusicInstanceDrawList(), batches=new MusicShelfBatches(), rows=new MusicArrayAppearance(new T.Color());
  const wall=new T.InstancedMesh(new T.BoxGeometry(),new T.MeshPhysicalMaterial(),60);
  wall.frustumCulled=false;wall.geometry.userData.caseOwned=true;wall.geometry.clearGroups();
  rows.prepare(wall);const keys=Array.from({length:54},(_,i)=>i+2);
  for(const [front,tail] of [[10,12],[0,12],[10,0],[0,0]]){
    for(const [j,i] of keys.entries()){
      rows.write(wall,i,j < front || j >= keys.length - tail ? .5 : 1,i%5/5);
      wall.setMatrixAt(i,new T.Matrix4().makeTranslation(i,0,0));
    }
    rows.finish(wall);
    list.render([wall],keys,()=>{
      const count=wall.count, matrix=wall.instanceMatrix,colors=wall.instanceColor;
      const enabled=batches.prepare(wall,1+63/64);assert.equal(enabled,!!(front||tail));
      if(!enabled)return;
      for(let pass=0;pass<2;pass++){
        const ids=[];
        batches.render(wall,solid=>{for(let j=0;j<wall.count;j++){
          const id=wall.instanceMatrix.array[j*16+12];ids.push(id);
          assert.equal(solid,wall.instanceColor.getX(j)===2);
          assert.equal(wall.instanceColor.getY(j),Math.fround(1+id%5/5));
        }});
        assert.deepEqual(ids,keys);
      }
      assert.throws(()=>batches.render(wall,()=>{throw Error('aborted')}),/aborted/);
      assert.equal(wall.instanceMatrix,matrix);assert.equal(wall.instanceColor,colors);assert.equal(wall.count,count);
    });
  }
  assert.equal(batches.prepare(wall,1+63/64),false);list.dispose();rows.dispose();
});

test('sort only depth-writing solids and preserve logical and transparent order', () => {
  const camera = new T.PerspectiveCamera(60, 1, .1, 50);
  const frustum = new T.Frustum().setFromProjectionMatrix(camera.projectionMatrix);
  const surface = new T.InstancedMesh(new T.BoxGeometry(), new T.MeshStandardMaterial(), 4);
  for (const [i, z] of [-7, -2, -6, 5].entries()) surface.setMatrixAt(i, new T.Matrix4().makeTranslation(0, 0, z));
  const slots = [0, 2, 1, 3], selected = new MusicPartDrawSlots();
  selected.beginFrame([surface], slots, frustum, camera.matrixWorldInverse);
  assert.deepEqual(selected.forMesh(surface), [1, 2, 0]);
  surface.material.transparent = true;
  assert.deepEqual(selected.forMesh(surface), [0, 2, 1]);
  assert.deepEqual(slots, [0, 2, 1, 3]);
  surface.material.transparent = false;
  selected.beginFrame([surface], slots, frustum);
  assert.deepEqual(selected.forMesh(surface), [0, 2, 1]);
});

test('paper, insert and shell share logical row styles but retain distinct packed order and UVs', () => {
  const rows = new MusicArrayAppearance(new T.Color()), batch = new MusicInstanceDrawList();
  const make = () => new T.InstancedMesh(new T.BoxGeometry(),new T.MeshBasicMaterial(),4);
  const shell=make(), paper=make(), insert=make(), pools=[shell,paper,insert];
  const tile=new T.InstancedBufferAttribute(new Float32Array([12,13,14,15]),1);
  paper.geometry.setAttribute('tile',tile);
  new MusicInstanceTransforms().bind(pools);
  const style=rows.bindShellRows(pools);
  for(let i=0;i<4;i++)rows.write(shell,i,i/4,1-i/4);
  for(const mesh of pools) rows.finish(mesh);
  assert.equal(style.version,1);
  batch.render(pools,m=>m===paper?[3,1]:[2,0],()=>{
    assert.equal(paper.geometry.getAttribute('tile').getX(0),15);
    assert.equal(paper.instanceColor.getX(0),1.75);
    assert.equal(insert.instanceColor.getX(0),1.5);
    assert.equal(insert.instanceColor,shell.instanceColor);
  });
  for(const mesh of pools)assert.equal(mesh.instanceColor,style);
  assert.equal(paper.geometry.getAttribute('tile'),tile);
  rows.release(shell);
  const next=make(), rebound=rows.bindShellRows([next,paper,insert]);
  assert.notEqual(style,rebound);
  rows.write(next,2,.75,.25);rows.finish(next);
  assert.equal(paper.instanceColor.getY(2),1.25);
  batch.dispose();rows.dispose();
});

test('one shelf subset never becomes the shared packed order, even if drawn first or aborted', () => {
  const list = new MusicInstanceDrawList(), rows = new MusicArrayAppearance(new T.Color());
  const meshes = Array.from({length:3}, () => new T.InstancedMesh(new T.BoxGeometry(), new T.MeshStandardMaterial(), 5));
  new MusicInstanceTransforms().bind(meshes);
  const colors = rows.bindShellRows(meshes), [label,back,edge] = meshes;
  for (let i=0;i<5;i++) {
    rows.write(back,i,i/4,1-i/4);
    back.setMatrixAt(i,new T.Matrix4().makeTranslation(i*10,0,0));
  }
  for (const m of meshes) rows.finish(m,false,true);
  assert(rows.shelfWrapper(label.material));
  assert(!rows.matrixWrapper(label.material,true));
  const original = back.instanceMatrix;
  for (const order of [meshes,[back,label,edge]]) {
    assert.throws(()=>list.render(order,[4,3,1],()=>{
      assert.equal(back.instanceMatrix,edge.instanceMatrix);
      assert.equal(back.instanceColor,edge.instanceColor);
      assert.equal(back.instanceMatrix.array[12],40);
      assert.equal(back.instanceColor.getX(0),2);
      assert.equal(label.count,2);
      assert.equal(label.instanceMatrix.array[12],30);
      assert.equal(label.instanceColor.getX(0),1.75);
      throw Error('draw aborted');
    },undefined,{mesh:label,slots:[3,1]}),/draw aborted/);
    for(const m of meshes){assert.equal(m.count,5);assert.equal(m.instanceMatrix,original);assert.equal(m.instanceColor,colors)}
  }
  label.material.onBeforeCompile=()=>{};
  assert(!rows.shelfWrapper(label.material));
  list.dispose();rows.dispose();
});

test('viewport is published on resize, independent of skipped frames and DOM layout', () => {
  const size = new MusicFrameViewport();
  const host = { get clientWidth() { throw Error('unexpected reflow'); } };
  size.resize(host, 3840, 2160, false);
  for (let i = 0; i < 100; i++) assert.deepEqual(size.read(host), { width: 3840, height: 2160, compact: false });
  size.resize(host, 760, 450, true);
  assert.deepEqual(size.read(host), { width: 760, height: 450, compact: true });
  const hidden = { clientWidth: 0, clientHeight: 0, closest: () => undefined };
  size.resize(hidden, 0, 0, true);
  hidden.clientWidth = 800;
  assert.equal(size.read(hidden).width, 800);
});

test('reuse builds both refractive pyramids, skips the unused last one and restores on exceptions', () => {
  const target = new T.WebGLRenderTarget(24, 18, { samples: 4, type: T.HalfFloatType, resolveDepthBuffer: false });
  const capture = target.clone(), viewport = target.clone();
  capture.texture.generateMipmaps = true;
  capture.texture.minFilter = T.LinearMipmapLinearFilter;
  capture.texture.colorSpace = T.ColorManagement.workingColorSpace;
  const scene = new T.Scene(), camera = new T.PerspectiveCamera();
  scene.background = new T.Color();
  const opaque = [{ object: new T.Mesh(), material: new T.MeshBasicMaterial() }];
  const list = { opaque, transmissive: [{ object: new T.Mesh(), material: new T.MeshPhysicalMaterial({ transmission: 1 }) }] };
  const clear = () => {};
  let current = null, fail = false;
  const renderer = {
    transmissionResolutionScale: 1, xr: { enabled: false }, autoClear: true, autoClearColor: true, autoClearDepth: true,
    extensions: { has: () => false }, renderLists: { get: () => list }, clear,
    getRenderTarget: () => current, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    setRenderTarget: value => { current = value; }, render() {
      current = capture; this.clear(true, true, true);
      assert(capture.texture.generateMipmaps);
      current = viewport; this.clear(true, true, true);
      assert.equal(current, capture); assert.equal(list.opaque.length, 0);
      assert.equal(capture.texture.generateMipmaps, false);
      if (fail) throw Error('cancel draw');
    },
  };
  const render = () => renderWithTransmissionReuse(renderer, scene, camera, target, viewport);
  assert.equal(render(), capture);
  assert(capture.texture.generateMipmaps);
  fail = true; current = null;
  assert.throws(render, /cancel draw/);
  assert.equal(current, null);
  assert.equal(renderer.clear, clear); assert.equal(renderer.autoClear, true);
  assert.equal(list.opaque, opaque); assert(capture.texture.generateMipmaps);
});
