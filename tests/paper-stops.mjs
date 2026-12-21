import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=name=>readFileSync('ui/'+name+'.js','utf8');
const api={};
runInNewContext(['book','costs','simulated'].map(read).join('\n'),api);
function tick(o,time,credit,debit){
  api.shadowTick(o,{shortTime:time,longTime:time-1,shortId:'S',longId:'L',width:100000,
    credit,debit,shortBid:6500+credit,shortAsk:6000+debit,longBid:6000,longAsk:6500});
}
function opened(triggerMode){
  const o={short:'S',long:'L',triggerMode,phase:'Working',qty:20,batch:10,limit:2000,width:100000,
    mid:2500,gross:0,filled:0,closed:0,paid:0,fee:45,slip:0,st:0,lt:0,take:60,stop:2,cap:3000000};
  tick(o,1000,2000,3500);tick(o,3000,2500,3500);
  assert.equal(api.shadowLevels(o).stop,4500);
  return o;
}
test('midpoint ignores a natural-only spike, preserves natural limits and logs every batch',()=>{
  const o=opened('Mid');
  tick(o,5000,2500,4500);
  assert.equal(o.phase,'Open');
  tick(o,7000,3900,5000);
  assert.equal(o.phase,'Open'); // 0.445 is below 0.45
  tick(o,9000,4000,5000);
  assert.equal(o.phase,'Closing');assert.equal(o.exitEvent.price,4500);assert.equal(o.exitEvent.debit,5000);
  tick(o,11000,4000,5000);assert.equal(o.closed,0);
  tick(o,13000,3000,4000);tick(o,15000,3000,4000);
  const log=JSON.parse(JSON.stringify(o.quoteLog));
  assert.deepEqual(log.map(q=>q.price),[2000,2500,4500,4000,4000]);
  assert.deepEqual(log.map(q=>q.quantity),[10,10,0,10,10]);
  assert.equal(log[2].kind,'Stop trigger');assert.equal(log[2].longTime,8999);
  for(const row of log){
    assert.equal(row.shortBid-row.longAsk,row.credit);
    assert.equal(row.shortAsk-row.longBid,row.debit);
  }
  assert.equal(api.paperTotals(o).realizedNet,-38600);
});
test('existing orders and Natural use the closing debit at equality',()=>{
  for(const mode of [undefined,'Natural']){
    const o=opened(mode);tick(o,5000,2500,4500);
    assert.equal(o.phase,'Closing');assert.equal(o.exitEvent.price,4500);
  }
});
test('confirmed requires two distinct uninterrupted fresh checks and logs both',()=>{
  const o=opened('Confirmed');
  tick(o,5000,4000,5000);tick(o,5000,4000,5000);
  assert.equal(o.pendingStop,undefined);
  tick(o,7000,4000,5000);tick(o,9000,2500,4500);
  assert.equal(o.pendingStop,undefined);
  tick(o,11000,4000,5000);tick(o,16000,4000,5000);
  assert.equal(o.phase,'Open');assert.equal(o.pendingStop.time,16000);
  tick(o,18000,4000,5000);
  assert.equal(o.phase,'Closing');assert.equal(o.quoteLog.at(-2).time,16000);
  assert.equal(o.quoteLog.at(-1).time,18000);
});
test('target still needs natural debit, including after a pending stop',()=>{
  const o=opened('Confirmed');
  tick(o,5000,4000,5000);tick(o,7000,500,1500);
  assert.equal(o.phase,'Open');
  tick(o,9000,500,1000);
  assert.equal(o.exitEvent.kind,'Target');assert.equal(o.quoteLog.at(-1).price,1000);
});
test('100% has no buyback target, even at one nickel, and keeps buffered stops after reload',()=>{
  const o=JSON.parse(JSON.stringify({...opened('Mid'),take:100,buffer:500}));
  assert.equal(api.paperExitIssue({...o,limit:500}),'');
  assert.equal(api.shadowLevels(o).target,null);
  tick(o,5000,0,500);
  assert.equal(o.phase,'Open');assert.equal(o.take,100);
  tick(o,7000,4000,5000);
  assert.equal(o.exitEvent.kind,'Stop');assert.equal(o.maxDebit,5000);
  tick(o,9000,4500,5500);assert.equal(o.closed,0);
  tick(o,11000,4000,5000);assert.equal(o.closed,10);
});
test('hold to expiry preserves intrinsic losses and zero-debit settlement',()=>{
  for(const [level,debit] of [[724900,0],[725300,30000],[726500,100000]]){
    const o={...opened('Natural'),take:100,date:'2026-12-18',short:'SPXW  261218C07250000'};
    api.settlePaper(o,level,Date.UTC(2026,11,19,6));
    assert.equal(o.paid,20*debit);assert.equal(o.phase,'Closed');
  }
});
