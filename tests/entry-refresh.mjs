import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=name=>readFileSync('ui/'+name+'.js','utf8');
for(const live of [false,true])test((live?'Live':'Paper')+' entry polling locks delta, updates limits and discards late quotes',async()=>{
  const fields={},el=id=>fields[id]??={value:''},f=k=>el((live?'lt':'sh')+k);
  const timers=new Map(),now=Date.UTC(2026,11,16,16);
  let pending,delay=false,price=1,requests=0;
  const window={entryArm:{current:()=> "mock-arm"},__TAURI__:{core:{invoke:async(cmd,args)=>{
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

function throttleHarness(){
  let now=100000;
  const requests=[],timers=new Map();
  const ctx={Date:{now:()=>now},setTimeout(fn,ms){timers.set(fn,ms);return fn;},
    clearTimeout(fn){timers.delete(fn);},window:{__TAURI__:{core:{invoke(cmd,args){
      assert.equal(cmd,'schwab_snapshot');
      return new Promise((resolve,reject)=>requests.push({resolve,reject,args}));
    }}}}};
  runInNewContext(read('costs'),ctx);
  return {ctx,requests,timers,advance:ms=>{now+=ms;}};
}

test('discretionary chain callers share only an outstanding request',async()=>{
  const {ctx,requests}=throttleHarness();
  const first=ctx.requestEntryChain(),second=ctx.requestEntryChain();
  assert.equal(requests.length,1);
  requests[0].resolve({received:10});
  for(const pending of [first,second])assert.equal((await pending).received,10);
  const next=ctx.requestEntryChain();
  assert.equal(requests.length,2);
  ctx.clearEntryFlight();
  const current=ctx.requestEntryChain();
  assert.equal(requests.length,3);
  requests[1].resolve({received:20});
  await assert.rejects(next,/discarded/);
  assert.equal(current,ctx.requestEntryChain());
  requests[2].resolve({received:30});
  assert.equal((await current).received,30);
});

for(const [source,seconds,wait] of [['Schwab',5,60],['Schwab',98,98],['Local cooldown',7,7],['Quote provider',9,60]]){
  test('chain rejection from '+source+' with '+seconds+'s survives a tab change and recovers',async()=>{
    const {ctx,requests,advance,timers}=throttleHarness();
    const fields={Age:{dataset:{}},Auto:{checked:true},Cadence:{}};
    const ticket=ctx.entryRefresh(k=>fields[k],()=>true,()=>ctx.requestEntryChain());
    const request=ctx.requestEntryChain();
    ctx.clearEntryFlight();
    const msg='Rate limited. '+source+'. Retry in '+seconds+' seconds.';
    requests[0].reject(msg);
    await assert.rejects(request,/Rate limited/);
    assert.equal(ctx.entryWait(),wait*1000);
    advance(1000);
    ticket.pause(msg);
    await ticket.run();
    await assert.rejects(ctx.requestEntryChain(),/cooldown/);
    assert.equal(ctx.entryWait(),(wait-1)*1000);
    assert.equal(requests.length,1);
    advance((wait-1)*1000);
    const success=ticket.run();
    requests[1].resolve({});
    await success;
    assert.equal(fields.Cadence.textContent,'10s');
    assert.ok([...timers.values()].includes(10000));
    advance(300000);
    ticket.schedule();
    assert.equal(fields.Cadence.textContent,'5s');
    assert.ok([...timers.values()].includes(5000));
  });
}

test('pair warnings can pause browsing without extending the clock on each poll',()=>{
  const {ctx,advance}=throttleHarness();
  ctx.notePairLimit('Rate limited. Quote provider. Retry in 60 seconds.');
  assert.equal(ctx.entryWait(),0);
  ctx.notePairLimit('Rate limited. Schwab. Retry in 90 seconds.');
  advance(12000);
  ctx.notePairLimit('Rate limited. Local cooldown. Retry in 78 seconds.');
  assert.equal(ctx.entryWait(),78000);
  assert.match(ctx.quoteFailure('Rate limited. Local cooldown. Retry in 78 seconds.'),/Local quote cooldown.*78s/);
  for(const bad of ['secret','Rate limited. secret. Retry in 10 seconds.','Rate limited. Schwab. Retry in 4294967296 seconds.']){
    assert.equal(ctx.quoteLimit(bad),null);
    assert.doesNotMatch(ctx.quoteFailure(bad),/secret|4294967296/);
  }
});

test('manual IC and RIC select one exact package, skip incomplete inputs and leave discovery on the chain',()=>{
  const {ctx,requests}=throttleHarness();
  const values={Side:'IC',Rule:'manual',Put:7000,Call:7100,PW:25,CW:30};
  const field=k=>({value:String(values[k])});
  for(const side of ['IC','RIC']){
    values.Side=side;
    assert.deepEqual([...ctx.manualStrikes(field)],[6975,7000,7100,7130]);
    for(const [k,v] of [['Put',''],['PW',0],['CW',1.5],['Call',7000],['Call',99999]]){
      const prior=values[k];values[k]=v;
      assert.throws(()=>ctx.requestEntryChain(ctx.manualStrikes(field)),/increasing SPXW/);
      values[k]=prior;
    }
  }
  for(const mode of ['delta','em']){
    values.Rule=mode;assert.equal(ctx.manualStrikes(field),null);
  }
  values.Rule='manual';values.Side='P';assert.equal(ctx.manualStrikes(field),null);
  assert.equal(requests.length,0);
});

test('only identical packages share a narrow read, and a chain can serve any package in flight',async()=>{
  const {ctx,requests}=throttleHarness(),a=[6975,7000,7100,7130],b=[6970,7000,7100,7130];
  const first=ctx.requestEntryChain(a);
  assert.equal(first,ctx.requestEntryChain([...a]));
  const second=ctx.requestEntryChain(b);
  const chain=ctx.requestEntryChain();
  assert.deepEqual(requests.map(r=>r.args.strikes),[a,b,null]);
  for(const r of requests)r.resolve({quotes:[]});
  await Promise.all([first,second,chain]);
  const broad=ctx.requestEntryChain();
  assert.equal(ctx.requestEntryChain(a),broad);
  assert.equal(ctx.requestEntryChain(b),broad);
  assert.equal(requests.length,4);
  requests[3].resolve({quotes:[]});await broad;
  const last=ctx.requestEntryChain(a);ctx.clearEntryFlight();
  requests[4].resolve({quotes:[]});await assert.rejects(last,/discarded/);
});

test('a targeted refusal never fans out to the chain and repeated 429s reduce preview frequency',async()=>{
  const {ctx,requests,advance}=throttleHarness(),strikes=[6975,7000,7100,7130];
  for(const [i,interval] of [10000,20000,30000,30000].entries()){
    const read=ctx.requestEntryChain(strikes);
    requests[i].reject('Rate limited. Schwab. Retry in 65 seconds.');
    await assert.rejects(read,/Rate limited/);
    assert.equal(ctx.entryCadence(),interval);
    advance(64999);
    await assert.rejects(ctx.requestEntryChain(),/cooldown/);
    await assert.rejects(ctx.requestEntryChain(strikes),/cooldown/);
    assert.equal(requests.length,i+1);
    advance(1);
  }
  advance(300000);
  assert.equal(ctx.entryCadence(),5000);
});
