import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=name=>readFileSync('ui/'+name+'.js','utf8');
for(const live of [false,true])test((live?'Live':'Paper')+' entry polling locks delta, updates limits and discards late quotes',async()=>{
  const fields={},el=id=>fields[id]??={value:''},f=k=>el((live?'lt':'sh')+k);
  const timers=new Map(),now=Date.UTC(2026,11,16,16);
  let pending,delay=false,price=1,requests=0;
  const window={__TAURI__:{core:{invoke:async(cmd,args)=>{
    if(cmd==='review_vertical')return {...args,expires:now+13500,price:'0.90',nonce:'mock'};
    assert.equal(cmd,'schwab_snapshot');
    requests++;
    const q=(strike,bid,delta)=>({strike,bid,ask:bid+.05,delta,time:now,side:'P',symbol:'SPXW  261216P0'+strike+'000'});
    const data={date:'2026-12-16',received:now,quotes:[q(6900,price,requests===1?-.1:-.2),q(6890,.25,-.03),q(6930,2,-.11),q(6920,.8,-.04)]};
    if(delay)await new Promise(resolve=>{pending=resolve;});
    return data;
  }}}};
  const scripts=[read('book'),read('costs'),read('paper').split('(() => {')[0],read('simulated'),read(live?'ticket':'shadow')];
  runInNewContext(scripts.join('\n'),{el,window,dollars:String,Date:class extends Date{static now(){return now;}},
    localStorage:{getItem:()=>null},setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);}});
  f('Auto').checked=true;
  if(live){window.resetTicket('1234');window.ticketBudget={power:500000,daily:500000,trades:5};}
  for(const [key,value] of Object.entries({Side:'P',Delta:10,Qty:1,Width:10,Cap:2000,Fee:.65,Batch:5,DayLoss:30000,DayTrades:3,Take:0,Stop:live?20:2}))f(key).value=String(value);
  if(live){el('liveTicket').open=true;el('liveTicket').ontoggle();}else window.showShadow(true);
  const polls=()=>[...timers.keys()].filter(fn=>timers.get(fn)===5000);
  function tick(){assert.equal(polls().length,1);const fn=polls()[0];timers.delete(fn);return fn();}
  await tick();assert.equal(f('Price').value,'0.75');
  price=1.2;await tick();assert.equal(f('Price').value,'0.95');assert.equal(Number(f('Strike').value),6900);
  assert.match(f('Age').textContent,/Updated 0s/);
  const edit=k=>live?f(k).oninput():f('Ticket').oninput({target:f(k)});
  f('Pricing').value='Natural';edit('Pricing');assert.equal(f('Price').value,'0.90');
  f('Pricing').value='Custom';edit('Pricing');f('Price').value='0.90';edit('Price');
  price=1.3;await tick();assert.equal(f('Price').value,'0.90');
  f('Auto').checked=false;f('Auto').onchange();assert.equal(polls().length,0);
  delay=true;f('Auto').checked=true;f('Auto').onchange();
  assert.equal(requests,4);assert.equal(polls().length,0);
  if(live)await f('Review').onclick();else window.showShadow(false);
  pending();await new Promise(setImmediate);
  assert.equal(polls().length,0);
  if(live){
    assert.equal(f('Confirm').hidden,false);
    assert.match(f('Summary').textContent,/Net credit 0.90/);
    f('Cancel').onclick();assert.equal(polls().length,1);
    el('liveTicket').open=false;el('liveTicket').ontoggle();assert.equal(polls().length,0);
  }
});

for(const [reason,seconds] of [['Rate limited. Wait before refreshing.',60],['Quote provider temporarily unavailable. Retry in 30 seconds.',30]]){
  test('entry cooldown shared across tabs and manual clicks for '+seconds+'s',async()=>{
    let now=100000,calls=0;
    const timers=new Map(),ctx={Date:{now:()=>now},setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);}};
    runInNewContext(read('costs'),ctx);
    const fields={Auto:{checked:true},Age:{dataset:{}}};
    const ticket=ctx.entryRefresh(k=>fields[k],()=>true,async()=>{if(!calls++)ticket.pause(reason);});
    const other=ctx.entryRefresh(()=>({checked:false}),()=>true,async()=>{calls++;});
    await ticket.run();
    assert.equal(fields.Age.textContent,'Auto-retry in '+seconds+'s');
    assert.ok([...timers.values()].includes(seconds*1000));
    now+=seconds*1000-1000;
    await ticket.run();await other.run();
    assert.equal(fields.Age.textContent,'Auto-retry in 1s');
    assert.equal(calls,1);
    fields.Auto.checked=false;fields.Auto.onchange();
    assert.equal(fields.Age.textContent,'Manual retry in 1s');
    now+=1000;await ticket.run();
    assert.equal(calls,2);
    assert.equal(fields.Age.textContent,'Manual refresh');
  });
}
