import assert from 'node:assert/strict';
import test from 'node:test';
import { ShelfCoverPrints } from '../src/cover-print.ts';
import { coverRasterSize, drawCoverPrint } from '../src/cover-print-layout.ts';
import { CoverAtlas } from '../src/cover-atlas.ts';

const url = i => `/api/artwork/item-${i}?v=${String(i).padStart(24,'0')}`;
const record = i => ({ id: String(i), album: { coverUrl: url(i) } });
const encoded = new Blob(['test'], {type:'image/jpeg'});

function environment(t,capacity=16) {
  const workers = [], fetches = [], decodes = [];
  const bitmap = (art, width=1024, height=1024) => ({art,width,height,close(){ this.closed=true; }});
  class Printer {
    messages = [];
    constructor(){ workers.push(this); }
    postMessage(m){ this.messages.push(m); }
    finish(index, art=index){
      const image = bitmap(art);
      this.onmessage({data:{id:this.messages[index].id,image}});
      assert(image.closed);
    }
    terminate(){ this.stopped=true; }
  }
  function canvas(){
    const node={width:0,height:0,getContext:type=>{
      if(node.contextType && type!==node.contextType)return null;
      node.contextType=type;return context;
    }};
    const context={ setTransform(){},clearRect(){},beginPath(){},arc(){},stroke(){},fillRect(){},fillText(){},
      drawImage(src,...rect){node.art=src.art;node.rect=rect}, transferFromImageBitmap(src){
        if(src.art==='broken')throw Error('lost bitmap');node.art=src.art;
      } };
    return node;
  }
  const saved=Object.getOwnPropertyDescriptors(globalThis);
  const env={Worker:Printer,OffscreenCanvas:class {},HTMLImageElement:class {},location:new URL('https://music.invalid/'),
    document:{baseURI:'https://music.invalid/',createElement:canvas},
    fetch:async address=>{fetches.push(address.pathname);return {ok:true,blob:async()=>new Blob([address.pathname],{type:'image/jpeg'})}},
    createImageBitmap:async blob=>{const next=Promise.withResolvers();decodes.push({next,blob});return next.promise}};
  Object.assign(globalThis,env);
  const atlas=new CoverAtlas(capacity,8192,8);
  const sync=()=>new Promise(resolve=>setImmediate(resolve));
  const tile=async (i,slot=i)=>{atlas.setSlot(slot,record(i));await sync();decodes.at(-1).next.resolve(bitmap(i,1800,1000));await sync()};
  t.after(()=>{atlas.dispose();for(const key of Object.keys(env)){
    if(saved[key])Object.defineProperty(globalThis,key,saved[key]);else delete globalThis[key];
  }});
  return {workers,fetches,decodes,bitmap,atlas,tile,sync};
}

test('retained bytes are bounded by both storage and count and keyed by the entire indexed URL',()=>{
  const cache=new ShelfCoverPrints(()=>{});
  for(const key of ['/api/artwork/album','https://remote.invalid/'+url(2),url(2)+'&other=1','/api/online/artwork/p?v=000000000000000000000001']){
    cache.remember(key,encoded,1024,1024);assert.equal(cache.original(key),undefined);
  }
  cache.remember(url(0),new Blob(['data'],{type:'text/html'}),1024,1024);assert.equal(cache.original(url(0)),undefined);
  const large=new Blob([new Uint8Array(8*1024*1024)],{type:'image/png'});
  for(let i=0;i<8;i++)cache.remember(url(i),large,1000,1000);
  assert.equal(cache.original(url(0)),large);
  cache.remember(url(8),large,1000,1000);assert.equal(cache.original(url(1)),undefined);assert.equal(cache.original(url(0)),large);
  cache.clear();for(let i=0;i<257;i++)cache.remember(url(i),encoded,1000,1000);
  assert.equal(cache.original(url(0)),undefined);assert.equal(cache.original(url(1)),encoded);
  assert.equal(cache.original(url(1).replace(/1$/,'2')),undefined);
});

test('lookahead only consumes resident originals, coalesces work and never applies the inset twice',async t=>{
  const {atlas,fetches,workers,decodes,tile}=environment(t);
  atlas.prepareShelfPrint(record(1));assert.equal(fetches.length,0);
  for(let i=0;i<7;i++)await tile(i);
  for(let i=0;i<7;i++){atlas.prepareShelfPrint(record(i));atlas.prepareShelfPrint(record(i))}
  const printer=workers[0];assert.equal(printer.messages.length,5);
  assert.deepEqual(Object.keys(printer.messages[0]).sort(),['blob','id']);
  atlas.predict(record(2),()=>true);assert.equal(decodes.length,7);
  const wait=atlas.prints.preparing(url(2));printer.finish(2);printer.finish(0);await wait;
  await atlas.select(record(2));assert.equal(atlas.selected.material.map.image.art,2);
  assert.equal(atlas.selected.material.map.image,atlas.decodedImages.get(url(2)).source);
  assert.equal(atlas.selected.material.map.image.contextType,'bitmaprenderer');
  assert.equal(atlas.selectedImageReady,true);assert.equal(fetches.length,7);assert.equal(decodes.length,7);
});

test('worker budget covers the combined decoded area even for tiny compressed files',async t=>{
  const {workers,atlas}=environment(t),p=atlas.prints;
  for(const [i,w] of [8192,3000,3000,1200].entries()){
    p.remember(url(i),encoded,w,w);p.prepare(url(i));
  }
  assert.equal(p.original(url(0)),encoded);assert(!p.preparing(url(0)));
  assert(p.preparing(url(1)));assert(!p.preparing(url(2)));assert(p.preparing(url(3)));
  workers[0].finish(0);p.prepare(url(2));assert(p.preparing(url(2)));
});

test('a worker winning a simultaneous selection uses one decoded cache entry',async t=>{
  const {atlas,tile,workers,decodes,bitmap}=environment(t);
  await tile(0);atlas.prepareShelfPrint(record(0));const pick=atlas.select(record(0));
  assert.equal(decodes.length,2);workers[0].finish(0,'worker');
  const print=atlas.selectedSnapshotLease.value.decodedImage;
  assert(print.printed);decodes[1].next.resolve(bitmap('direct'));await pick;
  assert.equal(atlas.decodedImages.get(url(0)),print);assert.equal(atlas.selected.material.map.image.art,'worker');
});

test('recycling the texture never paints a fallback into a shared worker canvas',async t=>{
  const {atlas,tile,workers}=environment(t,1);await tile(0);atlas.prepareShelfPrint(record(0));
  workers[0].finish(0,'print');await atlas.select(record(0));
  const map=atlas.selected.material.map,shared=map.image;assert.equal(shared.contextType,'bitmaprenderer');
  await atlas.select({id:'no-art',title:'blank'});
  assert.equal(atlas.selected.material.map,map);assert.notEqual(map.image,shared);assert.equal(map.image.contextType,'2d');
  await atlas.select(record(0));assert.equal(map.image,shared);assert.equal(shared.art,'print');
});

test('a failed bitmap transfer releases all tickets; foreground selection still succeeds',async t=>{
  const {atlas,tile,workers,bitmap,decodes}=environment(t);await tile(0);await tile(1);
  atlas.prepareShelfPrint(record(0));atlas.prepareShelfPrint(record(1));
  const waiting=[atlas.prints.preparing(url(0)),atlas.prints.preparing(url(1))];
  workers[0].finish(0,'broken');await Promise.all(waiting);assert(workers[0].stopped);
  assert(!atlas.prints.preparing(url(1)));const pick=atlas.select(record(0));
  decodes.at(-1).next.resolve(bitmap('regular'));await pick;
  assert.equal(atlas.selected.material.map.image.art,'regular');assert.equal(atlas.failedImages.size,0);
});

test('a direct pick never waits for a predicted print and a late result cannot replace the active lease',async t=>{
  const {atlas,workers,fetches,decodes,bitmap,tile}=environment(t);
  await tile(0);await tile(1);atlas.prepareShelfPrint(record(0));atlas.predict(record(0),()=>true);
  const pick=atlas.select(record(0));assert.equal(decodes.length,3);assert.equal(decodes[2].blob,decodes[0].blob);
  const next=atlas.select(record(1));assert.equal(decodes.length,4);
  decodes[3].next.resolve(bitmap('new'));await next;const selected=atlas.selected.material.map;
  workers[0].finish(0,'obsolete');decodes[2].next.resolve(bitmap('old'));await pick;
  assert.equal(selected,atlas.selected.material.map);assert.equal(selected.image.art,'new');assert.equal(fetches.length,2);
});

test('clearing after dispatch retires the worker, resolves its prediction and rejects stale tickets',async t=>{
  const {atlas,workers,tile}=environment(t);await tile(0);atlas.prepareShelfPrint(record(0));
  const wait=atlas.prints.preparing(url(0));atlas.clearPreparedSelections();await wait;
  assert(workers[0].stopped);assert.equal(atlas.prints.original(url(0)),undefined);
  workers[0].finish(0);assert.equal(atlas.decodedImages.size,0);
});

test('unavailable worker never strands a real decode or poisons the artwork failure cache',async t=>{
  const {atlas,workers,tile,decodes,bitmap,sync}=environment(t);await tile(0);atlas.prepareShelfPrint(record(0));
  atlas.predict(record(0),()=>true);workers[0].onerror({});await sync();assert.equal(decodes.length,2);
  decodes[1].next.resolve(bitmap('fallback'));await sync();await atlas.select(record(0));
  assert.equal(atlas.selected.material.map.image.art,'fallback');assert.equal(atlas.failedImages.size,0);
});

test('the print keeps the full 1024 grid, original aspect and transparent inset for odd-sized art',()=>{
  const rects=[],ctx={drawImage:(_, ...r)=>rects.push(r)};
  assert.deepEqual(coverRasterSize(3000,1523),{width:1024,height:520});
  assert.deepEqual(coverRasterSize(600,800),{width:600,height:800});
  drawCoverPrint(ctx,{},1600,800);drawCoverPrint(ctx,{},800,1600);
  assert.deepEqual(rects,[[8,260,1008,504],[260,8,504,1008]]);
});

test('MATRIX warms a cold local pair ahead of the camera, not the whole group or remote URLs',async t=>{
  const {atlas,fetches,decodes,bitmap,sync}=environment(t);
  atlas.prepareRoutePrints([record(1),record(2),record(3),record(4),record(5),record(6)]);
  await sync();assert.deepEqual(fetches,['/api/artwork/item-3','/api/artwork/item-4']);
  atlas.prepareRoutePrints([record(2),record(3),record(4),record(5)]);
  assert.equal(atlas.pendingImages.jobs.get(url(3)).priority,'lookahead');
  atlas.predict(record(3),()=>true);atlas.prepareRoutePrints();
  assert.equal(atlas.pendingImages.jobs.get(url(3)).priority,'prediction');
  assert.equal(atlas.pendingImages.jobs.get(url(4)).priority,'tile');
  decodes[0].next.resolve(bitmap(3));decodes[1].next.resolve(bitmap(4));await sync();
  assert(atlas.decodedImages.has(url(3)));assert(!atlas.decodedImages.has(url(4)));
  const count=fetches.length;
  for(const key of ['/api/artwork/unversioned','https://remote.invalid/'+url(7),'/api/ftp/artwork/x?v=000000000000000000000000']){
    const item={album:{coverUrl:key}};atlas.prepareRoutePrints([record(0),record(1),item,item]);
  }
  assert.equal(fetches.length,count);
});

test('MATRIX may reuse a cached original outside the tile pool and a thumbnail is not a full print',async t=>{
  const {atlas,tile,workers,decodes,bitmap,fetches}=environment(t,1);
  await tile(0);await tile(1,0);
  assert.equal(atlas.contentTiles.has(atlas.imageKey(url(0))),false);
  assert.equal(atlas.contentTiles.has(atlas.imageKey(url(1))),true);
  atlas.prepareRoutePrints([record(0),record(0)]);
  assert.equal(workers[0].messages.length,1);workers[0].finish(0,'outside');
  await atlas.select(record(0));assert.equal(atlas.selected.material.map.image.art,'outside');
  const pending=atlas.select(record(1));const back=atlas.select(record(0));
  assert.equal(decodes.length,3);decodes[2].next.resolve(bitmap('old'));await Promise.all([back,pending]);
  atlas.prepareRoutePrints([record(1)]);assert.equal(workers[0].messages.length,2);
  workers[0].finish(1,'full');await atlas.select(record(1));
  assert.equal(atlas.selected.material.map.image.art,'full');assert.equal(fetches.length,2);
});

test('revoked route failures do not suppress retries, but a promoted pick still gets normal failure handling',async t=>{
  const {atlas,fetches,decodes,bitmap,sync}=environment(t);
  const plan=i=>atlas.prepareRoutePrints([record(0),record(1),record(i)]);
  for(const i of [3,4]){
    plan(i);await sync();
    if(i===3)atlas.prepareRoutePrints();else atlas.clearPreparedSelections();
    decodes.at(-1).next.resolve(bitmap(i,0,0));await sync();
    assert.equal(atlas.failedImages.has(url(i)),false);
    const pick=atlas.select(record(i));await sync();
    assert.equal(fetches.length,(i-2)*2);
    decodes.at(-1).next.resolve(bitmap(i));await pick;
    assert.equal(atlas.selected.material.map.image.art,i);
  }
  plan(5);await sync();const selected=atlas.select(record(5));atlas.prepareRoutePrints();
  decodes.at(-1).next.resolve(bitmap(5,0,0));await selected;
  assert.equal(atlas.failedImages.has(url(5)),true);assert.equal(atlas.selectedKey,atlas.selectedKeys.fallback);
  assert.equal(fetches.length,5);
});

test('clearing speculative work isolates a new pick before the old same-URL failure, without cancelling a live tile',async t=>{
  const {atlas,fetches,decodes,bitmap,sync}=environment(t);
  atlas.prepareRoutePrints([record(1),record(2),record(3),record(4)]);
  atlas.setSlot(0,record(4));await sync();
  const old=atlas.pendingImages.jobs.get(url(3)),live=atlas.pendingImages.jobs.get(url(4));
  atlas.clearPreparedSelections();
  assert.equal(old.controller.signal.aborted,true);
  assert.equal(live.controller.signal.aborted,false);
  const pick=atlas.select(record(3));await sync();
  assert.deepEqual(fetches,['/api/artwork/item-3','/api/artwork/item-4','/api/artwork/item-3']);
  const stale=bitmap('stale',0,0);decodes[0].next.resolve(stale);await sync();
  assert(stale.closed);assert(!atlas.failedImages.has(url(3)));assert(atlas.pendingImages.has(url(3)));
  decodes[1].next.resolve(bitmap(4));decodes[2].next.resolve(bitmap('current'));await pick;await sync();
  assert(atlas.contentTiles.has(atlas.imageKey(url(4))));assert.equal(atlas.selected.material.map.image.art,'current');
  assert.equal(atlas.pendingImages.size,0);assert.equal(atlas.pendingImages.active,0);
});

test('a failed speculative URL cannot start a new request during a resident-only lane or seam hint',async t=>{
  const {atlas,fetches,decodes,bitmap,sync}=environment(t);
  atlas.prepareRoutePrints([record(1),record(2),record(3)]);await sync();
  decodes[0].next.resolve(bitmap(3,0,0));await sync();
  assert(!atlas.failedImages.has(url(3)));assert(!atlas.pendingImages.has(url(3)));
  atlas.prepareRoutePrints([record(3),record(1)]);await sync();
  assert.equal(fetches.length,1);assert.equal(atlas.pendingImages.size,0);
  const pick=atlas.select(record(3));await sync();assert.equal(fetches.length,2);
  decodes[1].next.resolve(bitmap(3));await pick;assert.equal(atlas.selected.material.map.image.art,3);
});

test('idle lateral work reuses only resident originals and loses ownership immediately on a real selection',async t=>{
  const {atlas,workers,fetches}=environment(t,32);
  for(let i=0;i<15;i++)atlas.prints.remember(url(i),encoded,1024,1024);
  const edited=record(2);
  atlas.parkNeighbor(record(88));atlas.parkNeighbor({album:{coverUrl:'https://remote.invalid/asset'}});
  assert(!atlas.hasParkedNeighbors);
  for(const r of [record(1),record(1),edited,...Array.from({length:12},(_,i)=>record(i+3))])atlas.parkNeighbor(r);
  assert.equal(atlas.parked.length,10);
  atlas.startParkedNeighbor();atlas.startParkedNeighbor();assert.equal(workers[0].messages.length,1);
  workers[0].finish(0,1);atlas.startParkedNeighbor();assert(atlas.hasPrediction);
  atlas.cancelParkedNeighbors();assert(!atlas.hasPrediction);assert(!atlas.hasParkedNeighbors);
  atlas.parkNeighbor(edited);edited.album.coverUrl=url(9);atlas.startParkedNeighbor();
  assert.equal(workers[0].messages.length,1);assert(!atlas.hasParkedNeighbors);
  atlas.parkNeighbor(record(3));atlas.startParkedNeighbor();await atlas.select(record(1));
  workers[0].finish(1,3);atlas.startParkedNeighbor();assert(!atlas.hasPrediction);
  assert.equal(atlas.selected.material.map.image.art,1);assert.equal(fetches.length,0);
  atlas.parkNeighbor(record(3));atlas.clearPreparedSelections();assert(!atlas.hasParkedNeighbors);
});

test('MATRIX and ARRAY only recycle worker surfaces evicted by the decoded LRU, never a live or restorable lease',async t=>{
  const {atlas,workers}=environment(t);
  const deliver=i=>{
    atlas.prints.remember(url(i),encoded,1024,1024);atlas.prepareRoutePrints([record(i)]);
    const printer=workers[0];printer.finish(printer.messages.length-1,i);
    return atlas.decodedImages.get(url(i)).source;
  };
  const pinned=deliver(0);await atlas.select(record(0));const outgoing={userData:{}};atlas.snapshot(outgoing);
  const restorable=deliver(1);await atlas.select(record(1));
  const current=deliver(2);await atlas.select(record(2));
  const sheets=Array.from({length:45},(_,i)=>deliver(i+3));
  assert.equal(atlas.decodedImages.size,48);
  const oldOrder=[...atlas.snapshotTextures.entries.keys()];
  for(let i=48;i<=50;i++)assert(![current,pinned,restorable].includes(deliver(i)));
  atlas.prepareRoutePrints([record(1),record(0)]);
  assert.deepEqual([...atlas.snapshotTextures.entries.keys()],oldOrder);
  for(let i=51;i<=95;i++)assert.equal(deliver(i),sheets[i-51]);
  assert.equal(atlas.decodedImages.size,48);
  assert.equal(pinned.art,0);assert.equal(outgoing.material.map.image,pinned);
  assert.equal(restorable.art,1);assert.equal(current.art,2);
  assert.equal(atlas.selected.material.map.image,current);
  await atlas.select(record(1));assert.equal(atlas.selected.material.map.image,restorable);
  outgoing.userData.releaseCoverTexture();outgoing.material.dispose();
});

test('expensive sheets share the same 48 entries and cannot lock out an all-large catalog',t=>{
  const {atlas,workers}=environment(t);
  function print(i,side){
    atlas.prints.remember(url(i),encoded,side,side);atlas.prepareRoutePrints([record(i)]);
    const printer=workers[0];printer.finish(printer.messages.length-1,i);
    assert.equal(atlas.decodedImages.get(url(i)).source.art,i);
    assert.ok(atlas.decodedImages.size<=48);
  }
  for(let i=0;i<48;i++)print(i,i<8?2048:1024);
  const victim=atlas.decodedImages.get(url(8)).source;
  print(48,1024);assert.equal(atlas.decodedImages.get(url(48)).source,victim);
  for(let i=0;i<8;i++)assert.equal(atlas.decodedImages.get(url(i)).source.art,i);
  for(let i=49;i<97;i++)print(i,3072);
  assert(!atlas.decodedImages.has(url(0)));assert.equal(atlas.decodedImages.size,48);
  const oldest=atlas.decodedImages.keys().next().value;print(97,3072);
  assert(!atlas.decodedImages.has(oldest));
  atlas.prints.clear();assert.equal(atlas.decodedVictim(),atlas.decodedImages.keys().next().value);
});
