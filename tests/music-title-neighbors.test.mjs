import assert from 'node:assert/strict';
import test from 'node:test';
import { titleNeighbors } from '../src/music-title-neighbors.ts';

const album = key => ({key,album:{title:'宽'.repeat(20)},record:{title:'short'}});
test('only remembered long titles are planned, then local titles in the navigation order',()=>{
  const keys = ['first','track','short','last'];
  const entry = key => key==='track' ? {...album(key),track:{id:key},record:{title:'x'.repeat(46)}} :
    key==='short' ? {...album(key),track:{id:key},record:{title:'short'}} : album(key);
  const lane = delta => delta===1 ? 'remembered' : delta===-1 ? 'first' : undefined;
  for (const [wrap,expected] of [[false,['remembered','track','last']],[true,['remembered','track','last']]])
    assert.deepEqual(titleNeighbors(keys,0,wrap,lane,entry).map(x=>x.key), expected);
  assert.deepEqual(titleNeighbors(keys,3,false,()=>undefined,album).map(x=>x.key),['short','track','first']);
  assert.deepEqual(titleNeighbors(keys,3,true,()=>undefined,album).map(x=>x.key),['first','short','track']);
});

test('preparation never walks a large catalog or retains more than four cold candidates',()=>{
  const keys=Array.from({length:50000},(_,i)=>String(i));
  let lookups=0;
  const cold=titleNeighbors(keys,0,true,()=>undefined,key=>{lookups++;return album(key)});
  assert.equal(lookups,4);assert.deepEqual(cold.map(x=>x.key),['1','49999','2','49998']);
  lookups=0;
  assert.deepEqual(titleNeighbors(keys,2000,false,d=>'lane'+d,key=>{
    lookups++;return {key,record:{title:key.startsWith('lane')?'短':'x'.repeat(257)}};
  }),[]);
  assert.equal(lookups,58);
});
