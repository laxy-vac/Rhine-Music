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
  const tile=async i=>{atlas.setSlot(i,record(i));await sync();decodes.at(-1).next.resolve(bitmap(i,1800,1000));await sync()};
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
