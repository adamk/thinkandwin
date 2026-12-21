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
  assert.equal(el('shLimit').value,'1.10');
});
