import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const ctx={};
runInNewContext(['book','costs','simulated'].map(name=>readFileSync('ui/'+name+'.js','utf8')).join('\n'),ctx);
const {shadowTick:tick,paperClose:close,shadowLevels:levels,paperCosts:fees,paperTotals:totals,settlePaper:settle}=ctx;
const order=()=>({phase:'Working',short:'S',long:'L',width:200000,filled:0,closed:0,paid:0,slip:0,
 gross:0,fee:65,qty:3,batch:3,take:50,stop:2,mid:7500,limit:6500,st:0,lt:0,cap:600000});
const pair=(time,credit,debit)=>({shortId:'S',longId:'L',width:200000,shortTime:time,longTime:time,credit,debit});
test('shared Schwab execution vector: partial fills and close preserve basis and cents across reload',()=>{
 const f=JSON.parse(readFileSync('tests/vertical.json'));
 let o=order();
 for(let i=0;i<f.entry.length;i+=2){
   const a=f.entry[i],b=f.entry[i+1];
   assert.equal(a.quantity,b.quantity);
   tick(o,{...pair(i+1,Math.round((a.price-b.price)*10000),8000),entrySize:a.quantity});
   o=JSON.parse(JSON.stringify(o));
 }
 assert.equal(o.gross,f.gross);
 assert.equal(levels(o).target,3500);assert.equal(levels(o).stop,14500);
 const [a,b]=f.exit;
 close(o,a.quantity,3500,pair(4,2000,3100),4);
 const price=Math.round((a.price-b.price)*10000);
 tick(o,{...pair(5,2000,price),closeSize:1});
 assert.equal(o.phase,'Closing');assert.equal(o.closeTo-o.closed,1);
 o=JSON.parse(JSON.stringify(o));
 tick(o,pair(6,2000,price));
 assert.equal(o.phase,'Open');assert.equal(o.take,0);assert.equal(o.paid,f.paid);
 const t=totals(o,price);
 assert.equal(t.realized,f.realized);assert.equal(t.realizedNet,f.realizedNet);
 assert.equal(t.basis,7033);assert.equal(t.unrealized,3933);
 assert.equal(t.net,11150);assert.equal(t.reserve,192967);
 assert.equal(t.fees,650);
 assert.equal(t.unrealizedNet,3803);
 const [c,d]=f.final;
 close(o,1,3500,pair(7,2000,3100),7);
 tick(o,pair(8,2500,Math.round((c.price-d.price)*10000)));
 const end=totals(o);
 assert.equal(end.fees,f.finalFees);assert.equal(end.realized,f.finalGross);
 assert.equal(end.realizedNet,f.finalNet);assert.equal(end.net,f.finalNet);
 assert.equal(end.basis,0);assert.equal(end.reserve,0);assert.equal(end.unrealized,0);
});
test('latency, zero size, stale, duplicate and slipped quotes cannot produce early fills',()=>{
 const o={...order(),ready:100,impact:200};
 tick(o,pair(80,7000,8100));tick(o,{...pair(100,7000,8100),entrySize:0});
 tick(o,pair(100,7000,8100));tick(o,pair(101,6600,8100));tick(o,pair(102,7000,8100),15102);
 assert.equal(o.filled,0);
 tick(o,pair(103,6700,8100));assert.equal(o.gross,19500);
});
test('gap triggers only a limit, waits through latency, then fills adversely within cap',()=>{
 const o={...order(),delay:500,stopCap:16000,impact:100};
 tick(o,pair(100,7100,8000));tick(o,pair(200,13000,18000));
 assert.equal(o.phase,'Closing');assert.equal(o.maxDebit,16000);
 tick(o,pair(201,13000,14500));tick(o,pair(700,14000,16000));
 assert.equal(o.paid,0);
 tick(o,pair(701,14000,15500));assert.equal(o.paid,46800);
 assert.equal(totals(o).net,-26580);
});
test('market credit and market close use adverse side, charge per leg and reject excess risk',()=>{
 const o={...order(),market:true,impact:200,limit:9000,take:0};
 tick(o,pair(1,7000,8100));assert.equal(o.gross,20400);
 close(o,3,null,pair(1,7000,8100),1);
 tick(o,pair(2,8500,10000));assert.equal(o.paid,30600);assert.equal(totals(o).net,-10980);
 const bad={...order(),market:true,cap:1000};
 tick(bad,pair(1,7000,8100));assert.equal(bad.phase,'Canceled');assert.equal(bad.filled,0);
});
test('fee waiver applies to the eligible buy leg only, with configurable supplemental rates',()=>{
 const o={...order(),exchange:200000,regulatory:5000,saleFee:3300};
 assert.equal(fees(o,2,true,500),213);
 assert.equal(fees(o,2,true,600),343);
 assert.equal(fees(o,2,false),343);
});
test('expiration uses official level, 100 multiplier and remaining contracts only',()=>{
 for(const side of ['P','C']){
 const o={...order(),short:'SPXW  261216'+side+'06890000',date:'2026-12-16',phase:'Open',
 filled:3,closed:1,gross:21000,paid:4000};
 assert.throws(()=>settle(o,689000,Date.parse(o.date+'T20:59:59Z')));
 settle(o,side==='P'?688950:689050,Date.UTC(2026,11,17,6));
 assert.equal(o.paid,14000);assert.equal(totals(o).net,6480);
 assert.throws(()=>settle(o,689000,Date.UTC(2026,11,18,6)));
 }
});

test('daily gross loss, entry count and supported DAY limits are independent of Live',()=>{
 const o={...order(),parity:true,dayLoss:600000,dayTrades:1,date:'2026-12-16'};
 const guard=ctx.paperEntryGuard;
 guard(o);
 for(const bad of [{dayLoss:0},{dayTrades:0},{market:true},{limit:6510},{qty:31}]){
   assert.throws(()=>guard({...o,...bad}));
 }
 assert.throws(()=>guard(o,{date:o.date,pnl:-20000,trades:0}));
 assert.throws(()=>guard({...o,dayLoss:570000},{date:o.date,pnl:50000,trades:0}));
 tick(o,pair(1,7000,8000));
 assert.throws(()=>close(o,1,null,pair(2,7000,8000),2));
 close(o,3,8000,pair(2,7000,8000),2);tick(o,pair(3,7000,8000));
 const day=ctx.paperDay(null,o);
 assert.equal(day.trades,1);assert.equal(day.pnl,-3000);
 assert.throws(()=>guard(o,day),/Daily entry limit reached.*1 of 1/);
 guard({...o,date:'2026-12-17'},day);
});

test('both adapters reconcile to independent cash totals across repeated fills, fees and a stop',()=>{
 let o={...order(),exchange:120000,regulatory:5000,saleFee:3000,batch:1};
 // Per spread per side: $1.30 commission + $0.24 exchange + $0.01 regulatory.
 const events=[
 // time, credit, debit, gross, filled, closed, paid, entry fees, exit fees
 [1,7000,8000,7000,1,0,0,155,0],
 [2,7000,8000,14000,2,0,0,310,0],
 [3,7100,8000,21100,3,0,0,465,0],
 [4,14400,15000,21100,3,0,0,465,0],
 [5,14000,14500,21100,3,1,14500,465,155],
 [6,13000,14000,21100,3,2,28500,465,310],
 [7,13500,14200,21100,3,3,42700,465,465]];
 let triggers=0;
 for(const [time,credit,debit,gross,filled,closed,paid,entryFees,exitFees] of events){
   const phase=o.phase;
   tick(o,pair(time,credit,debit));
   if(phase!=='Closing'&&o.phase==='Closing')triggers++;
   const persisted=JSON.stringify(o);
   o=JSON.parse(persisted);
   tick(o,pair(time,credit,debit));assert.equal(JSON.stringify(o),persisted);
   const paper=totals(o,debit);
   const live=ctx.spreadLedger({gross,filled,closed,paid,entryFees,exitFees},debit);
   for(const k of Object.keys(live))assert.equal(paper[k],live[k],k);
   assert.equal(paper.realizedNet+paper.unrealizedNet,gross-paid-(filled-closed)*debit-entryFees-exitFees);
   assert.equal(paper.realized+paid+paper.basis,gross);
   assert.equal(ctx.spreadLedger({gross,filled,closed,paid},debit).net,null);
 }
 assert.equal(triggers,1);assert.equal(o.phase,'Closed');
 assert.equal(totals(o).net,-22530);
});
