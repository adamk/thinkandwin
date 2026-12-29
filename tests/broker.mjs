import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function setup(){
  const calls=[],seen=[],timers=[];
  const window={__TAURI__:{core:{invoke(cmd,args){
    return new Promise(resolve=>calls.push({cmd,args,resolve}));
  }}},premiumFeed:{seen:data=>seen.push(data)},observePremium:data=>seen.push(data)};
  const create=runInNewContext(readFileSync('ui/costs.js','utf8')+'\ncreateBrokerDesk',
    {window,setTimeout:fn=>timers.push(fn)});
  return {create,calls,seen,timers};
}

test('Alpaca cannot access the Schwab feed, including protective quotes',async()=>{
  const {create,calls}=setup(),desk=create('alpaca');
  assert.equal(desk.enabled,false);
  assert.ok(Object.isFrozen(desk));
  for(const id of ['','unknown',null,undefined,'Schwab'])assert.throws(()=>create(id),/Unknown broker/);
  await assert.rejects(desk.requestEntryChain(),/unavailable/);
  await assert.rejects(desk.requestEntryChain([1,2],true),/unavailable/);
  await assert.rejects(desk.pair('short','long'),/unavailable/);
  assert.equal(calls.length,0);
});

test('Schwab keeps legacy keys, Alpaca has no shared keys or retry state',()=>{
  const {create}=setup(),s=create('schwab'),a=create('alpaca');
  assert.equal(s.enabled,true);
  assert.deepEqual({...s.storage},{paper:'thinkandwin.shadow.v1',defaults:'thinkandwin.paper.defaults.v1',
    width:'thinkandwin.premium.width',delta:'thinkandwin.premium.delta',
    wide:'thinkandwin-premium-v1',narrow:'thinkandwin-premium-10-v1'});
  assert.equal(new Set([...Object.values(a.storage),...Object.values(s.storage)]).size,12);
  a.entryPause('Rate limited. Quote provider. Retry in 90 seconds.');
  assert.ok(a.entryWait()>0);
  assert.equal(s.entryWait(),0);
  assert.equal(s.entryCadence(),5000);
});

test('only same-desk requests coalesce and pair monitoring bypasses cooldown',async()=>{
  const {create,calls}=setup(),s=create('schwab'),other=create('schwab');
  const first=s.requestEntryChain(),second=other.requestEntryChain();
  assert.equal(s.requestEntryChain([1,2]),first);
  assert.notEqual(first,second);
  s.entryPause('Rate limited. Schwab. Retry in 90 seconds.');
  assert.ok(s.entryWait()>0);
  const pair=s.pair('short','long');
  assert.deepEqual(calls.map(c=>c.cmd),['schwab_snapshot','schwab_snapshot','monitor_pair']);
  assert.deepEqual({...calls[2].args},{short:'short',long:'long'});
  calls.forEach((c,i)=>c.resolve({broker:'schwab',i}));
  assert.deepEqual((await Promise.all([first,second,pair])).map(v=>v.i),[0,1,2]);
});

test('mixed broker responses never reach tickets, pair marks or premium history',async()=>{
  const {create,calls,seen,timers}=setup(),s=create('schwab');
  for(const data of [{broker:'alpaca'},{quotes:[{}, {provider:'alpaca'}]},{source:{brokerId:null}}]){
    for(const request of [s.requestEntryChain(),s.pair('short','long')]){
      calls.shift().resolve(data);
      await assert.rejects(request,/broker mismatch/);
    }
  }
  assert.equal(seen.length+timers.length,0);
  const valid=s.requestEntryChain();
  calls.shift().resolve({quotes:[]});
  await valid;
  s.clearEntryFlight();
  timers.shift()();
  assert.equal(seen.length,1);
});
