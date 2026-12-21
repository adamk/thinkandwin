import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=k=>readFileSync('ui/'+k+'.js','utf8');
const source=read('simulated')+'\n'+read('shadow');
const ctx={dollars:n=>String(n)};
runInNewContext(read('costs')+'\n'+source.split('(() => {')[0],ctx);
const order=()=>({short:'S',long:'L',st:0,lt:0,width:100000,qty:30,batch:5,limit:7000,mid:7500,phase:'Working',gross:0,filled:0,closed:0,paid:0,slip:0,take:60,stop:2});
const tick=(o,t,credit=7000,debit=8000)=>ctx.shadowTick(o,{shortId:'S',longId:'L',shortTime:t,longTime:t,width:o.width,credit,debit});
test('30 spreads, weighted credit, quote replay, stop gap and partial close',()=>{
  const o=order();
  tick(o,1);tick(o,1);assert.equal(o.filled,5);
  for(let t=2;t<=6;t++)tick(o,t,7600);
  assert.equal(o.gross,225000);assert.equal(o.phase,'Open');
  assert.equal(ctx.shadowLevels(o).target,3000);
  tick(o,7,15100,16000);assert.equal(o.phase,'Closing');
  tick(o,8,15100,16000);assert.equal(o.closed,0);
  tick(o,9,14000,15000);assert.equal(o.closed,5);
  for(let t=10;t<17;t++)tick(o,t,14000,15000);
  assert.equal(o.phase,'Closed');assert.equal(o.paid,450000);
});
test('target rounds to nearest nickel and fee is charged four times',()=>{
  const o=order();o.qty=1;tick(o,1);tick(o,2,2000,2500);
  assert.equal(o.maxDebit,3000);assert.equal(o.closed,0);
  tick(o,3,2000,2500);assert.equal(o.closed,1);
  assert.match(ctx.costPreview({credit:7000,debit:8000},7000,30,60,65),/7800 .*112200 .*15000/);
  assert.throws(()=>ctx.contractCost('-1'));
});
test('Shadow review, partial cancel, background monitoring, return and close use quote IPC alone',async()=>{
  let now=Date.UTC(2026,11,16,16),raw=null,callback,price=1;
  const fields={},el=id=>fields[id]??={value:''},calls=[];
  for(const [k,v] of Object.entries({Side:'P',Width:10,Qty:30,Strike:6900,Batch:5,DayLoss:30000,DayTrades:3,Cap:30000,Fee:'0.65',Take:60,Stop:2}))el('sh'+k).value=String(v);
  const window={__TAURI__:{core:{invoke:async cmd=>{
    calls.push(cmd);now+=1000;if(price===null)throw Error('Quote provider temporarily unavailable.');
    return {date:'2026-12-16',quotes:[6900,6890].map((strike,i)=>({strike,side:'P',symbol:'SPXW  261216P0'+strike+'000',bid:i?.25:price,ask:i?.30:price+.05,time:now}))};
  }}}};
  runInNewContext([read('book'),read('costs'),source].join('\n'),{el,window,Date:class extends Date{static now(){return now;}},dollars:String,
    localStorage:{getItem:k=>k==='thinkandwin.shadow.v1'?raw:null,setItem:(_,v)=>raw=v},setTimeout:(fn,ms)=>{if(ms===2000)callback=fn;return fn;},clearTimeout:fn=>{if(callback===fn)callback=null;}});
  window.showShadow(true);
  await el('shFetch').onclick();assert.equal(el('shSubmit').hidden,false);
  assert.equal(el('shPrice').value,'0.75');
  assert.match(el('shSummary').textContent,/Total credit at limit 225000/);
  const change=(key,value)=>{const target=el('sh'+key);target.value=value;el('shTicket').oninput({target});};
  change('Take','101');
  assert.match(el('shViolation').textContent,/Capture must be a whole number from 0 to 100/);
  el('shSchedule').value='20';
  change('Take','100');
  assert.match(el('shSummary').textContent,/3:40 PM ET.*Auto limit/);
  assert.equal(el('shSubmit').hidden,false);
  el('shSchedule').value='0';
  change('Take','100');
  assert.match(el('shSummary').textContent,/Hold through expiration.*Stop only/);
  assert.doesNotMatch(el('shSummary').textContent,/Target ≤|Net at target/);
  change('Take','60');
  change('DayLoss','');
  assert.match(el('shViolation').textContent,/Set Paper daily loss budget.*per-trade cap is separate/);
  assert.equal(el('shBudgetBar').hidden,true);
  change('DayLoss','100');
  assert.equal(el('shBudgetStatus').textContent,'0 used of 10000 · 10000 remaining');
  assert.match(el('shViolation').textContent,/10000 remaining.*including fees/);
  change('DayLoss','30000');
  assert.equal(el('shSubmit').hidden,false);
  const mode=v=>{el('shPricing').value=v;el('shTicket').oninput({target:el('shPricing')});};
  mode('Custom');
  assert.equal(el('shSubmit').hidden,true);
  el('shPrice').value='0.10';el('shTicket').oninput({target:el('shPrice')});
  assert.equal(el('shSubmit').hidden,false);
  assert.match(el('shSummary').textContent,/50.0% captured/);
  assert.notEqual(el('shProfit').textContent,'—');
  assert.equal(raw,null);
  el('shPrice').value='0.80';el('shTicket').oninput({target:el('shPrice')});
  assert.equal(el('shSubmit').hidden,false);
  mode('Natural');
  assert.equal(el('shPrice').value,'0.70');
  el('shSubmit').onclick();await new Promise(setImmediate);
  const state=()=>JSON.parse(raw).order;
  assert.equal(state().filled,5);
  assert.equal(el('shEntries').textContent,'1 / 3');
  el('shCancel').onclick();await new Promise(setImmediate);assert.equal(state().phase,'Open');
  assert.equal(el('shExits').hidden,false);
  el('shExitBuffer').value='10';
  const before=raw;
  el('shApplyExits').onclick();
  assert.equal(raw,before);
  el('shExitBuffer').value='0.05';
  el('shExitStop').value='1.5';
  el('shExitSchedule').value='0';
  el('shExitTake').value='100';
  el('shApplyExits').onclick();await new Promise(setImmediate);
  assert.equal(state().take,100);
  assert.match(el('shExitPreview').textContent,/Hold through expiration.*SL ≥/);
  el('shExitSchedule').value='20';
  el('shExitTimeCap').value='';
  el('shApplyExits').onclick();await new Promise(setImmediate);
  assert.equal(state().schedule.cap,995);
  assert.equal(el('shApplyExits').disabled,false);
  assert.equal(el('shExitTimeCap').value,'');
  assert.match(el('shExitPreview').textContent,/3:40 PM ET.*Auto limit/);
  el('shExitTake').value='55';
  el('shApplyExits').onclick();await new Promise(setImmediate);
  assert.equal(state().take,55);
  assert.equal(state().stop,1.5);
  assert.equal(state().buffer,500);
  assert.equal(state().gross,JSON.parse(before).order.gross);
  const scheduled=callback;
  window.showShadow(false);assert.equal(callback,scheduled);
  const saved=raw;price=null;await callback();
  assert.equal(raw,saved);assert.match(el('shAlert').textContent,/suspended.*provider temporarily unavailable/);assert.match(el('shStatus').textContent,/Retrying/);
  price=.45;await callback();assert.match(el('shAlert').textContent,/not fully filled/);
  assert.equal(state().phase,'Closing');
  const pending=callback;
  window.showShadow(true);window.showShadow(false);assert.equal(callback,pending);
  await callback();
  assert.equal(state().closed,5);assert.equal(state().phase,'Closed');
  assert.deepEqual([...new Set(calls)],['schwab_snapshot','monitor_pair']);
  assert.equal(el('shEntries').textContent,'1 / 3');
  window.showShadow(true);
  el('shReset').onclick();
  assert.equal(el('shEntries').textContent,'1 / 3');
  change('DayTrades','1');
  price=1;
  await el('shFetch').onclick();
  assert.equal(el('shEntries').textContent,'1 / 1');
  assert.match(el('shViolation').textContent,/1 of 1 used today.*Paper entries per day.*next trading day/);
  assert.equal(el('shSubmit').hidden,true);
  change('DayTrades','2');
  assert.equal(el('shEntries').textContent,'1 / 2');
  assert.equal(el('shSubmit').hidden,false);
});

test('Paper budget tracks partial closes, archive, daily rollover and linked limits',()=>{
  const fields={},el=id=>fields[id]??={value:''};
  const date='2026-12-17',day={date,trades:1,pnl:-2000};
  const order={date,phase:'Open',filled:2,qty:2,closed:1,gross:10000,paid:7000,fee:65,width:100000,short:'S',long:'L'};
  let raw;
  const window={};
  runInNewContext([read('book'),read('costs'),source].join('\n'),{el,window,dollars:String,
    Date:class extends Date{static now(){return Date.UTC(2026,11,17,16);}},
    localStorage:{getItem:k=>k==='thinkandwin.shadow.v1'?raw:null},setTimeout:()=>{},clearTimeout:()=>{}});
  const load=(day,order=null)=>{
    raw=JSON.stringify({day,order,history:[],settings:{DayLoss:'100',Cap:'200'}});
    window.showShadow(true);
    return el('shBudgetStatus').textContent;
  };
  assert.equal(load(day,{...order,closed:2,paid:14000,phase:'Closed'}),'6000 used of 10000 · 4000 remaining');
  assert.equal(load(ctx.paperDay(day,{...order,closed:2,paid:14000})),'6000 used of 10000 · 4000 remaining');
  assert.equal(load({...day,pnl:-12000}),'12000 used of 10000 · 0 remaining');
  assert.equal(el('shBudgetBar').value,10000);
  assert.equal(load({...day,pnl:5000}),'0 used of 10000 · 10000 remaining');
  assert.equal(load({...day,date:'2026-12-16'}),'0 used of 10000 · 10000 remaining');
  load(day);
  el('shLinkBudget').checked=true;
  el('shTicket').oninput({target:el('shLinkBudget')});
  assert.equal(el('shBudgetStatus').textContent,'2000 used of 20000 · 18000 remaining');
  assert.equal(load(day,order),'4000 used of 10000 · 6000 remaining');
});

test('Paper entry count ignores unfilled orders and resets on the next ET date',()=>{
  const day={date:'2026-12-17',trades:2};
  assert.equal(ctx.paperEntriesUsed(day,{date:day.date,filled:0},day.date),2);
  assert.equal(ctx.paperEntriesUsed(day,{date:day.date,filled:20},day.date),3);
  assert.equal(ctx.paperEntriesUsed(day,{date:day.date,filled:20},'2026-12-18'),0);
});

test('Shadow stop labels show credit multiples without changing numerical values',()=>{
  const html=readFileSync('ui/index.html','utf8');
  const choices=html.split('id="shStop">')[1].split('</select>')[0];
  for(const n of [1.5,2,3])assert.ok(choices.includes('<option value="'+n+'"'+(n===2?' selected':'')+'>'+n+'× credit</option>'));
});

test('midpoint limit waits for a qualifying natural credit',()=>{
  const o=order();o.limit=7500;
  tick(o,1,7000,8000);assert.equal(o.filled,0);
  tick(o,2,7500,8500);assert.equal(o.filled,5);
});
test('feed errors show safe reasons only',()=>{
 assert.equal(ctx.quoteFailure('Rate limited. Wait before refreshing.'),'Rate limited. Wait before refreshing.');
 assert.match(ctx.quoteFailure('Quotes stale or out of sync.'),/stale/);
 assert.doesNotMatch(ctx.quoteFailure('private debug detail'),/private debug detail/);
});

test('Paper exit messages respect nickel rounding, exact width and overrides',()=>{
 const issue=x=>ctx.paperExitIssue({limit:1000,take:60,stop:2,width:100000,...x});
 assert.equal(issue({take:50}),'');
 assert.equal(issue({take:0}),'');
 assert.match(issue({limit:500}),/No positive capture/);
 assert.equal(issue({limit:1500,take:67}),'');
 assert.equal(ctx.captureDebit(7000,1,75),2000);
 assert.equal(ctx.captureDebit(1000,1,1),500);
 assert.equal(ctx.captureDebit(1500,2,99),500);
 assert.equal(issue({limit:1500,take:66}),'');
 assert.match(issue({limit:50000}),/10.00 pt stop/);
 assert.match(issue({limit:49500,buffer:1000}),/Reduce the buffer/);
 assert.match(issue({limit:7500,stopCap:14000}),/at least 1.50/);
 assert.equal(issue({limit:7500,stopCap:15000}),'');
});

test('immediate stop, later 5 of 10 filled, stale quote clears only the mark',async()=>{
  let now=Date.UTC(2026,11,17,17),raw=null,poll,expiry,ask=.30;
  class Node{
    children=[];value='';textContent='';
    append(node){this.children.push(node);}
    setAttribute(){}
    querySelector(){}
    replaceChildren(){this.children=[];}
    text(){return [this.textContent,...this.children.map(x=>x.text())].join(' ');}
  }
  const fields={},el=id=>fields[id]??=new Node(),f=k=>el('sh'+k);
  for(const [k,v] of Object.entries({Side:'P',Width:10,Qty:10,Strike:7100,Batch:5,DayLoss:30000,DayTrades:3,Cap:30000,Fee:'0.65',Take:60,Stop:2}))f(k).value=String(v);
  const window={__TAURI__:{core:{invoke:async()=>{
    now+=2000;
    return {date:'2026-12-17',quotes:[7100,7090].map((strike,i)=>({strike,side:'P',symbol:'SPXW  261217P0'+strike+'000',bid:i?.10:.25,ask:i?.15:ask,time:now}))};
  }}}};
  runInNewContext([read('book'),read('costs'),source].join('\n'),{el,window,document:{createElement:()=>new Node()},Date:class extends Date{static now(){return now;}},dollars:n=>(n/100).toFixed(2),
    localStorage:{getItem:()=>raw,setItem:(_,v)=>raw=v},setTimeout:(fn,ms)=>{if(ms===2000)poll=fn;if(ms===5000)expiry=fn;return fn;},clearTimeout(){}});
  window.showShadow(true);
  f('Pricing').value='Natural';
  await f('Fetch').onclick();
  assert.match(f('EntryWarning').textContent,/Near stop.*Midpoint 0.15.*0.05 pts to stop/);
  f('Trigger').value='Natural';
  await f('Fetch').onclick();
  assert.match(f('EntryWarning').textContent,/Immediate stop possible.*0.20/);
  f('Submit').onclick();await new Promise(setImmediate);
  await poll();
  const state=()=>JSON.parse(raw).order;
  assert.equal(state().exitEvent.atEntry,true);
  assert.equal(state().exitEvent.debit,2000);
  assert.equal(state().closed,0);
  ask=.25;await poll();
  const card=()=>f('Position').text();
  assert.match(card(),/7100 \/ 7090.*5 open · 5 closed.*Stop triggered on final entry fill.*0.20 ≥ 0.20/);
  assert.match(card(),/Trade net P&L -69.50.*Realized net -38.00.*Open after entry fees -31.50.*-50.0%/);
  assert.match(card(),/Current closing debit 0.15.*Avg exit fill 0.15/);
  expiry();
  assert.match(card(),/Current closing debit —.*Avg exit fill 0.15/);
  assert.equal(state().closed,5);
  assert.match(card(),/Short 0.25 \/ 0.30 .*Long 0.10 \/ 0.15/);
  await poll();
  assert.equal(state().phase,'Closed');
  f('Reset').onclick();
  assert.match(f('History').textContent,/Entry fill[\s\S]*Stop trigger[\s\S]*Exit fill[\s\S]*Short 0.25 \/ 0.25/);
});

test('20 open spreads move $100 per nickel and lose their mark without fresh quotes',()=>{
  const {paperTotals}=runInNewContext(read('book')+'\n'+read('simulated')+'\n({paperTotals})',{});
  const o={qty:20,filled:20,closed:0,paid:0,gross:33500,entryFees:2600,exitFees:0,width:100000,phase:'Open'};
  assert.equal(paperTotals(o,1500).net,900);
  assert.equal(paperTotals(o,1000).net,10900);
  assert.equal(paperTotals(o).net,null);
});
