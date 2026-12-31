import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync('ui/manage.js','utf8');
const ctx={};
runInNewContext(source.split('(() => {')[0],ctx);
test('age, last success and request duration are distinct, missed checks turn red',()=>{
 const status={message:'Snapshots',health:{source:'Pair',oldest:10000,last:10100,latency:75}};
 const current=ctx.monitorHealth(status,10400);
 assert.equal(current.warning,false);
 assert.match(current.text,/0.4s.*Last good check.*75 ms/);
 assert.ok(ctx.monitorHealth(status,15000).warning);
 status.health.error='Feed disconnected';
 assert.match(ctx.monitorHealth(status,10500).text,/suspended.*disconnected.*Last good check/);
 for(const message of ['Exit partially filled','Exit unfilled','Monitoring stopped','Close #123 · REJECTED','No fill. Local exits off.'])
   assert.ok(ctx.monitorHealth({message},10000).warning);
 assert.equal(ctx.monitorHealth({message:'Close #123 · FILLED'},10000).warning,false);
});
test('IPC outage warns, retries health only and recovers without issuing orders',async()=>{
 let retry,offline=true;
 const fields={},calls=[],el=k=>fields[k]??={};
 const window={__TAURI__:{core:{invoke:async cmd=>{
   calls.push(cmd);
   if(offline)throw Error('offline');
   return {armed:true,message:'Monitoring locally'};
 }}}};
 runInNewContext(source,{el,window,document:{},clearTimeout(){},setTimeout(fn){retry=fn;}});
 await window.syncMonitor();
 assert.equal(el('exitBar').className,'monitorAlarm');
 offline=false;await retry();
 assert.equal(el('exitBar').className,'');
 assert.deepEqual(calls,['monitor_status','monitor_status']);
});

test('renewal warns until a good check and never hides an unconfirmed exit',()=>{
 const health={error:'Waiting for provider authorization renewal.',last:10000,oldest:9700,latency:6};
 const status={health,message:'Local exits paused · Retrying snapshots. No exit sent.'};
 const paused=ctx.monitorHealth(status,34500);
 assert.equal(paused.warning,true);
 assert.match(paused.text,/authorization pending.*Check position and orders at Schwab.*No exit sent.*24s since last good check.*24.8s.*6 ms/);
 assert.match(ctx.monitorHealth({...status,busy:true},34500).text,/Exit fill unconfirmed/);
 assert.doesNotMatch(ctx.monitorHealth({...status,health:{error:health.error}},34500).text,/since last good/);
 assert.equal(ctx.monitorHealth({health:{...health,error:null},message:'Snapshots'},34500).warning,true);
 assert.equal(ctx.monitorHealth({health:{last:34500,oldest:34400},message:'Snapshots'},34510).warning,false);
});
