import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=['book','costs','simulated','shadow'].map(k=>readFileSync('ui/'+k+'.js','utf8')).join('\n');
for(const phase of ['Working','Closing'])test('Paper replacement context for '+phase,async()=>{
  const now=Date.UTC(2026,11,17,16), opening=phase==='Working';
  const order={date:'2026-12-17',phase,qty:1,filled:opening?0:1,closed:0,gross:opening?0:15000,
    paid:0,fee:65,width:100000,limit:15000,maxDebit:5000,closeTo:1,st:now,lt:now,
    short:'SPXW  261217C07200000',long:'SPXW  261217C07210000',slip:0,take:0,stop:2};
  let raw=JSON.stringify({order,history:[]}),retry,online=true;
  const fields={},el=id=>fields[id]??={value:''};
  const window={__TAURI__:{core:{invoke:async()=>{
    if(!online)throw Error('Quotes stale or out of sync.');
    return {date:order.date,quotes:[7200,7210].map((strike,i)=>({strike,time:now,side:'C',
      symbol:i?order.long:order.short,bid:i?.25:1.25,ask:i?.30:1.35}))};
  }}}};
  runInNewContext(source,{window,el,dollars:String,Date:class extends Date{static now(){return now;}},
    localStorage:{getItem:k=>k==='thinkandwin.shadow.v1'?raw:null,setItem:(_,v)=>raw=v},
    setTimeout:(fn,ms)=>{if(ms===2000)retry=fn;},clearTimeout(){}});
  window.showShadow(true);
  await new Promise(setImmediate);
  assert.equal(el('shEdit').hidden,false);
  assert.equal(el('shLimitLabel').textContent,opening?'New minimum credit (pts)':'New maximum debit (pts)');
  const prefix='Working limit '+(opening?'1.50':'0.50')+' pts · Latest midpoint ';
  assert.equal(el('shLimitContext').textContent,prefix+'1.0250 pts');
  el('shLimit').value='1.10';
  online=false;
  await retry();
  assert.equal(el('shLimitContext').textContent,prefix+'—');
  assert.equal(el('shReplace').disabled,true);
  assert.equal(el('shUsePrice').hidden,true);
  assert.match(el('shFillInfo').textContent,/Waiting for fresh quotes/);
  assert.equal(el('shLimit').value,'1.10');
});

test('working 25-lot distinguishes midpoint, natural, typed change and actual replacement',async()=>{
  const start=Date.UTC(2026,11,23,14,41,24);
  let now=start,quoteTime=start;
  const order={date:'2026-12-23',phase:'Working',qty:25,filled:0,closed:0,gross:0,paid:0,fee:65,
    width:100000,limit:9000,short:'SPXW  261223P07280000',long:'SPXW  261223P07270000',
    slip:0,take:0,delay:500,cap:3000000,dayLoss:3000000,dayTrades:5,parity:true,
    batch:5,st:start-1000,lt:start-1000,ready:start-500,mid:7250};
  const fields={},el=id=>fields[id]??={value:''},f=k=>el('sh'+k);
  let raw=JSON.stringify({order,history:[]});
  const saved=()=>JSON.parse(raw).order;
  const window={__TAURI__:{core:{invoke:async cmd=>{
    assert.equal(cmd,'monitor_pair');
    return {date:order.date,quotes:[7280,7270].map((strike,i)=>({strike,time:quoteTime,side:'P',
      symbol:i?order.long:order.short,bid:i?1.30:2,ask:i?1.35:2.10,bidSize:30,askSize:30}))};
  }}}};
  runInNewContext(source,{window,el,dollars:String,Date:class extends Date{static now(){return now;}},
    localStorage:{getItem:k=>k==='thinkandwin.shadow.v1'?raw:null,setItem:(_,v)=>raw=v},
    setTimeout(){},clearTimeout(){}});
  window.showShadow(true);await new Promise(setImmediate);
  assert.match(f('LimitContext').textContent,/0.90 pts · Latest midpoint 0.7250/);
  assert.match(f('FillInfo').textContent,/Natural credit 0.65.*Short bid 2.00 − long ask 1.35.*0.25 below minimum.*Up to 5/);
  f('Limit').value='0.63';
  f('Replace').onclick();
  assert.equal(saved().limit,9000);
  await f('Fetch').onclick();
  assert.equal(f('LimitError').hidden,false);
  assert.match(f('LimitError').textContent,/Replacement failed.*nickel/);
  f('UsePrice').onclick();
  assert.equal(f('LimitError').hidden,true);
  assert.equal(f('Limit').value,'0.65');
  assert.equal(saved().limit,9000);
  assert.equal(saved().filled,0);
  f('Replace').onclick();await new Promise(setImmediate);
  assert.equal(saved().limit,6500);
  assert.equal(saved().filled,0);
  assert.match(f('FillInfo').textContent,/order delay/);
  now=quoteTime=start+600;
  await f('Fetch').onclick();
  assert.equal(saved().filled,5);
  assert.equal(f('UsePrice').hidden,true);
  assert.equal(f('Edit').hidden,true);
  await f('Fetch').onclick();
  assert.equal(saved().filled,5);
  assert.match(f('FillInfo').textContent,/newer quotes on both legs/);
  for(let i=0;i<4;i++){
    now=quoteTime=now+2000;
    await f('Fetch').onclick();
  }
  assert.equal(saved().filled,25);
  assert.equal(saved().phase,'Open');
  assert.equal(f('FillInfo').hidden,true);
});
test('working price accounts for slippage and rounds only to marketable nickel limits',()=>{
  const ctx={};runInNewContext(readFileSync('ui/simulated.js','utf8'),ctx);
  const o={phase:'Working',width:100000,qty:25,filled:0,closed:0,batch:5,impact:200,limit:9000};
  const p={shortBid:20000,longAsk:13500,longBid:13000,shortAsk:21000,credit:6500,debit:8000,
    shortTime:50,longTime:50,entrySize:3,closeSize:4};
  const open=ctx.paperFillInfo(o,p);
  assert.equal(open.suggestion,6000);
  assert.match(open.text,/After 0.02 slippage 0.63.*0.27 below minimum.*Up to 3/);
  const close=ctx.paperFillInfo({...o,phase:'Closing',maxDebit:7000,filled:10},p);
  assert.equal(close.suggestion,8500);
  assert.match(close.text,/Natural debit 0.80.*0.12 above maximum/);
  for(const override of [{entrySize:0},{credit:400},{debit:100000}]){
    assert.equal(ctx.paperFillInfo(o,{...p,...override}).suggestion,null);
  }
  assert.match(ctx.paperFillInfo(o,{...p,entrySize:0}).text,/No displayed size/);
  const ric={...o,kind:'RIC',limit:7000,times:[0,0,0,0]};
  const four={entry:8000,exit:6500,times:[50,50,50,50]};
  assert.equal(ctx.paperFillInfo(ric,four).suggestion,8500);
  assert.equal(ctx.paperFillInfo({...ric,phase:'Closing',closeLimit:9000,filled:2},four).suggestion,6000);
});
