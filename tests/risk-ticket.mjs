import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const ctx={};
for(const name of ['costs','book','simulated'])runInNewContext(readFileSync('ui/'+name+'.js','utf8'),ctx);
const risk={qty:2,width:100000,limit:7000,fees:260,trigger:14000,buffer:1500,cap:186520,daily:200000,power:300000,trades:1};
test('credit spread fees and nickel buffer affect risk and cap separately',()=>{
  const r=ctx.ticketRisk(risk);
  assert.deepEqual([r.profit,r.net,r.loss,r.risk,r.stop,r.stopCap,r.fees,r.max,r.error],
    [14000,13480,186000,186520,14000,15500,520,2,'']);
  assert.equal(r.ror,100*6740/93260);
  for(const key of ['cap','daily','power']){
    const x=ctx.ticketRisk({...risk,[key]:186519});
    assert.equal(x.max,1);assert.match(x.error,/Reduce/);
  }
  assert.equal(ctx.ticketRisk({...risk,trades:0}).max,0);
  assert.equal(ctx.ticketRisk({...risk,cap:1e8,power:1e8,daily:1e8}).max,30);
  assert.throws(()=>ctx.ticketRisk({...risk,power:null}));
  assert.match(ctx.ticketRisk({...risk,buffer:501}).error,/stop/);
});
test('gap through cap waits, recovery partially fills and duplicate tick after restart is inert',()=>{
  let o={...risk,short:'S',long:'L',phase:'Open',filled:2,gross:14000,closed:0,paid:0,slip:0,
    st:0,lt:0,batch:1,take:50,stop:2,parity:true,fee:65,impact:100};
  const tick=(time,debit)=>ctx.shadowTick(o,{shortId:'S',longId:'L',width:o.width,shortTime:time,longTime:time,credit:6000,debit},time);
  tick(1,13900);assert.equal(o.phase,'Open');
  tick(2,19000);assert.equal(o.maxDebit,15500);
  tick(3,15500);assert.equal(o.closed,0);
  tick(4,15400);assert.equal(o.closed,1);
  const saved=JSON.stringify(o);o=JSON.parse(saved);tick(4,15400);assert.equal(JSON.stringify(o),saved);
  tick(5,15000);assert.equal(o.phase,'Closed');assert.equal(o.paid,30600);assert.equal(o.exitFees,260);
});
test('new tickets reject market stops even with legacy preferences',()=>{
  const f=k=>({value:{Take:50,Execution:'Market'}[k]});
  assert.throws(()=>ctx.stopOptions(f,false),/Limit/);
  assert.throws(()=>ctx.stopOptions(f,true),/Limit/);
});

test('Live vertical funds reserve full width plus fees independently from net risk and equity',()=>{
  const size=patch=>ctx.ticketRisk({...risk,fullWidth:true,power:200520,equity:186520,...patch}).max;
  assert.equal(size({}),2);
  assert.equal(size({power:200519}),1);
  assert.equal(size({equity:186519}),1);
  assert.equal(size({power:0}),0);
  assert.equal(size({daily:186519}),1);
  assert.equal(size({power:186520,fullWidth:false}),2);
});

test('four 10-point Live verticals fit net loss but exceed a 4000 funding ceiling',()=>{
  const r=ctx.ticketRisk({...risk,qty:4,limit:10000,cap:400000,daily:400000,power:400000,equity:400000,fullWidth:true});
  assert.equal(r.risk,361040);
  assert.equal(r.max,3);
  assert.equal(r.limitedBy,'Buying power or equity');
});
