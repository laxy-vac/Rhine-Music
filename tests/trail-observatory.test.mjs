import assert from 'node:assert/strict';
import test from 'node:test';
import { Texture, Vector3 } from 'three';
import { instrumentWindow, selectionTravel } from '../src/trail-layout.ts';
import { createObservatory } from '../src/trail-observatory.ts';
import { meridian, TransitDrive } from '../src/trail-meridian.ts';
import { TrailArtwork } from '../src/trail-artwork.ts';

const apertures = [[372,111],[652,209],[888,272],[1248,472],[1687,764],[520,540],[235,450],[1900,450]];
const keys = Array.from({ length: 37 }, (_, i) => `album-${i}`);

test('the transit arc keeps the negative edges in order during the entire move, not just at rest', () => {
  for (const [w,h] of apertures) {
    const field = meridian(w / h);
    for (let sample=0;sample<=60;sample++) {
      let right = -Infinity;
      for (let j=-5;j<=4;j++) {
        const d = j + sample / 60;
        const {x,y,size} = field.station(d);
        assert.ok(x - size / 2 > right);
        assert.ok(y - size * w / (2*h) > 0 && y + size * w / (2*h) < 1);
        right = x + size / 2;
      }
    }
  }
});

test('a reversing burst starts at the previous physical address and comes fully to rest', () => {
  for (const hz of [30, 60, 120, 144]) {
    const drive = new TransitDrive();
    assert.equal(drive.advance('a',0,0,false),0);
    assert.equal(drive.advance('b',1,.05,false),1);
    const travel = drive.advance('b',0,1/hz,false);
    assert.ok(travel > 0 && travel < 1);
    assert.equal(drive.advance('a',-1,0,false),travel-1);
    let previous=1;
    for (let i=0;i<hz*.32;i++) {
      const value = drive.advance('a',0,1/hz,false);
      assert.ok(Math.abs(value)<=previous);
      previous=Math.abs(value);
    }
    assert.equal(previous,0);
    assert.equal(drive.advance('b',1,0,false),1);
    assert.equal(drive.advance('c',1,1/hz,true),0);
    assert.equal(drive.advance('end',1004,1/hz,false),0);
    assert.equal(drive.advance('prev',-1,1/hz,false),-1);
    assert.equal(drive.advance('another-group',0,1/hz,false),0);
  }
});

test('the live ray finds the right cover and its exposed number across sizes, shape changes and interruption', t => {
  const scope=createObservatory();
  t.after(()=>scope.dispose());
  const photos=[new Texture({width:512,height:320}),new Texture({width:320,height:512}),new Texture({width:320,height:320})];
  const v=new Vector3();
  let calls=0;
  for (const [width,height] of apertures) {
    const view={width,height,night:width>950,total:keys.length,reduced:false,dt:1/120,shift:0};
    const renderer={render(scene,camera){
      scene.updateMatrixWorld(); camera.updateMatrixWorld();
      const seen=new Set();
      scene.traverseVisible(object=>{
        const offset=object.userData.offset??object.userData.exposure;
        if (offset===undefined)return;
        const slot=view.slots.find(e=>e.offset===offset);
        assert.ok(slot);
        const at=v.set(0,0,0).applyMatrix4(object.matrixWorld).project(camera);
        const x=at.x/2+.5,y=.5-at.y/2;
        if (x>=0 && x<=1 && y>=0 && y<=1) {
          assert.equal(scope.pick(x,y),offset);calls++;
        }
        if(object.userData.offset===undefined)return;
        assert(!seen.has(slot.key));seen.add(slot.key);
        if(slot.texture){
          const photo=object.parent.children.find(n=>n.material?.map===slot.texture);
          assert.ok(photo);assert.equal(photo.material.color.getHex(),0xffffff);
          assert.ok(Math.abs(photo.scale.x / photo.scale.y - slot.texture.image.width/slot.texture.image.height)<1e-12);
          assert.ok(Math.max(photo.scale.x,photo.scale.y)<.96);
        }
      });
    }};
    let cursor=0;
    for(const next of [0,1,2,1,0,36,35,36,0,18,17,17]) {
      view.shift = selectionTravel(cursor,next,keys.length,true);
      view.slots = instrumentWindow(keys,next,true).map(s=>({...s,texture:photos[s.ordinal%3]}));
      scope.render(renderer,view);cursor=next;
    }
    view.reduced=true;
    assert.equal(scope.render(renderer,view),false);
    assert.equal(scope.pick(.5,.5),0);
  }
  assert.ok(calls>800);
  for(const photo of photos)photo.dispose();
});

test('short and incomplete shelves never synthesize a second copy or retain stale hits', () => {
  const scope=createObservatory();
  const renderer={render(scene,camera){scene.updateMatrixWorld();camera.updateMatrixWorld();}};
  for(const n of [1,2,4,7,9,11]) {
    const frame={width:960,height:360,total:n,night:true,reduced:false,dt:1/60,shift:0};
    const items=keys.slice(0,n);
    for(const cursor of [n-1,0]) {
      frame.shift=cursor===0 && n>1 ? 1 : 0;
      frame.slots=instrumentWindow(items,cursor,true).map(s=>({...s,texture:null}));
      const moving=scope.render(renderer,frame);
      assert.equal(scope.pick(.5,.43),moving ? -1 : 0);
      assert.equal(scope.render(renderer,{...frame,reduced:true,shift:0}),false);
      assert.equal(scope.pick(.5,.43),0);
    }
    scope.render(renderer,{...frame,slots:[],total:0,shift:0});
    assert.equal(scope.pick(.5,.43),null);
  }
  scope.dispose();scope.dispose();assert.equal(scope.pick(.5,.5),null);
});

test('a burst which outruns a four-entry window docks instead of exposing a blank gate', t => {
  const scope=createObservatory(); t.after(()=>scope.dispose());
  const renderer={render(scene,camera){scene.updateMatrixWorld();camera.updateMatrixWorld();}};
  const items=keys.slice(0,4);
  for(let i=0;i<12;i++) {
    const slots=instrumentWindow(items,i%4,true).map(s=>({...s,texture:null}));
    scope.render(renderer,{width:1280,height:490,night:true,shift:i ? 1 : 0,dt:0,reduced:false,total:4,slots});
    assert.notEqual(scope.pick(.5,.41), null);
  }
});

test('compact viewing enlarges the neighbours without changing the cursor; aiming only lights the clamp', t => {
  const scope=createObservatory(), photo=new Texture({width:320,height:512});
  t.after(()=>{scope.dispose();photo.dispose();});
  const slots=instrumentWindow(keys,9,true).map(slot=>({...slot,texture:photo}));
  const view={width:372,height:111,slots,total:keys.length,night:false,dt:0,shift:0,reduced:false};
  const seen=[];
  const renderer={render(scene,camera){
    camera.updateMatrixWorld();scene.updateMatrixWorld();
    scene.traverseVisible(node=>{
      if(node.userData.offset===undefined)return;
      const [x,y]=new Vector3().applyMatrix4(node.matrixWorld).project(camera).toArray();
      const image=node.parent.children.find(n=>n.material?.map===photo);
      assert.equal(image.material.color.getHex(),0xffffff);
      assert.equal(scope.pick(.5+x/2,.5-y/2),node.userData.offset);
      const clip=node.parent.children.find(n=>n.geometry?.parameters?.depth===.015);
      seen.push([node.userData.offset,clip.material.color.getHex(),node.scale.x]);
    });
  }};
  scope.render(renderer,view);
  assert.deepEqual(seen.map(n=>n[0]),[-2,-1,0,1,2]);
  assert.ok(seen.every(n=>n[2]>=.8));
  const before=seen.splice(0);
  assert.equal(scope.render(renderer,{...view,sighted:keys[10]}),false);
  assert.deepEqual(seen.filter((s,i)=>s[1]!==before[i][1]).map(s=>s[0]),[1]);
  assert.equal(scope.pick(.5,.41),0);
  seen.length=0;scope.render(renderer,{...view,width:1248,height:472});
  assert.deepEqual(seen.map(n=>n[0]),[-4,-3,-2,-1,0,1,2,3,4]);
});

test('a context loss releases the GL allocations but neither reloads nor changes the retained cover', t => {
  const previous=Object.getOwnPropertyDescriptor(globalThis,'Image');
  const images=[];
  class Image {
    naturalWidth=321;naturalHeight=512;
    constructor(){images.push(this);}
    removeAttribute(name){delete this[name];}
  }
  Object.defineProperty(globalThis,'Image',{value:Image,configurable:true});
  t.after(()=>previous?Object.defineProperty(globalThis,'Image',previous):delete globalThis.Image);
  let releases=0,updates=0;
  const art=new TrailArtwork(()=>updates++,4);
  art.read('portrait',true);art.read('landscape',false);
  images[0].onload();
  const source=art.read('portrait',true),version=source.version;
  source.addEventListener('dispose',()=>releases++);
  art.releaseDevice();
  assert.equal(source.image,images[0]);assert.equal(source.version,version+1);assert.equal(releases,1);
  assert.equal(art.read('portrait',true),source);assert.equal(art.read('landscape',false),null);
  images[1].onload();assert.equal(art.read('landscape',false).image,images[1]);
  assert.equal(images.length,2);assert.equal(updates,2);
  art.clear();assert.equal(releases,2);
});
