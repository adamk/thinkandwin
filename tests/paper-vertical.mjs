import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read=k=>readFileSync('ui/'+k+'.js','utf8');
const source=[read('book'),read('costs'),read('paper').split('(() => {')[0],
  ...['payoff','spread-visual','simulated','condor','condor-view','shadow'].map(read)].join('\n');
const start=Date.parse('2026-12-24T16:27:20Z');
function snapshot(side,now,age=0,gap=0){
  const sign=side==='P'?-1:1,short=side==='P'?7420:7450;
  return {date:'2026-12-24',spot:7434.61,received:now,quotes:[short,short+sign*10].map((strike,i)=>({
    strike,side,symbol:'SPXW  261224'+side+'0'+strike+'000',time:now-age+(i?0:gap),
    bid:i?.25:1,ask:i?.30:1.05,delta:sign*(i?.04:.10)}))};
}
function desk(side){
  let now=start,next,raw=null,calls=0;
  const fields={},timers=new Map(),node=()=>({value:'',hidden:true,options:[],children:[],querySelector(){return null;},
    append(...items){this.children.push(...items);},insertBefore(){},setAttribute(){},replaceChildren(){this.children=[];}});
  const el=id=>fields[id]??=node(),f=k=>el('sh'+k);
  const window={__TAURI__:{core:{invoke:async cmd=>{
    assert.ok(['schwab_snapshot','monitor_pair'].includes(cmd));
    calls++;
    if(typeof next==='string')throw next;
    return next;
  }}}};
  const ctx={window,el,dollars:String,document:{createElement:node,createElementNS:node},
    Date:class extends Date{static now(){return now;}},
    localStorage:{getItem:()=>raw,setItem(k,v){raw=v;}},
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);}};
  runInNewContext(source,ctx);
  window.showShadow(true);
  for(const [key,value] of Object.entries({Side:side,Delta:10,Width:10,Qty:1,Cap:30000,Batch:5,DayLoss:30000,
    DayTrades:5,Fee:.65,Take:0,Stop:2,Pricing:'Mid'}))f(key).value=String(value);
  return {ctx,f,now:()=>now,raw:()=>raw,calls:()=>calls,timers,
    async fetch(age=0,gap=0){next=typeof age==='string'?age:snapshot(side,now,age,gap);await f('Fetch').onclick();},
    set(data){next=data;},advance(ms){now+=ms;},fire(ms){
      const pending=[...timers.keys()].filter(fn=>timers.get(fn)===ms);
      assert.ok(pending.length,'expected timer '+ms);
      return Promise.all(pending.map(fn=>timers.delete(fn)&&fn()));
    }};
}
for(const side of ['P','C']){
  const long=side==='P'?'7410P':'7460C',short=side==='P'?'7420P':'7450C';
  test(side+' preview boundaries apply to Paper manual, delta and nearby pairs only',()=>{
    const {ctx}=desk(side);
    for(const [age,gap,ok] of [[7999,5000,true],[8000,200,false],[5014,3638,true],[5001,5001,false],[0,0,true]]){
      const data=snapshot(side,start,age,gap),ids=data.quotes.map(q=>q.symbol);
      const preview=()=>ctx.paperPreviewPair(data,...ids,start);
      if(ok)assert.equal(preview().credit,7000);
      else assert.throws(preview,new RegExp(long+'.*'+age+' ms'));
      const rule={paper:true,mode:'Mid'};
      assert.equal(ctx.nearbyPairs(data,side,10,start,rule).length,Number(ok));
      assert.equal(!!ctx.matchDelta(data,side,10,10,start,'Mid',ctx.paperPreviewPair),ok);
      assert.equal(!!ctx.matchDelta(data,side,10,10,start,'Mid'),gap<=3000);
      assert.equal(ctx.nearbyPairs(data,side,10,start,{...rule,paper:false}).length,Number(gap<=3000));
    }
    const data=snapshot(side,start,5001,5001),ids=data.quotes.map(q=>q.symbol);
    data.quotes.reverse();
    assert.throws(()=>ctx.paperPreviewPair(data,...ids,start),new RegExp(long+'.*'+short+'.*5001 ms'));
    data.quotes[0].time=start+1;
    assert.throws(()=>ctx.paperPreviewPair(data,...ids,start),/future/);
  });
  test(side+' expiration, skew and cooldown keep the last preview inert and restore on recovery',async()=>{
    const d=desk(side),{f}=d;
    await d.fetch(5014,3638);
    assert.equal(f('Submit').disabled,false,f('Violation').textContent);
    const chart=f('Visual').children[1],fields=['Profit','Loss','Estimate','Return','Maximum','EstimateNote','Summary'];
    const labels=()=>fields.map(k=>f(k).textContent),saved=labels();
    assert.ok(chart);assert.equal(f('Price').value,'0.75');
    const reference=()=>{
      assert.equal(f('Visual').hidden,false);assert.equal(f('Visual').children[1],chart);
      assert.deepEqual(labels(),saved);assert.equal(f('Price').value,'0.75');
      assert.equal(f('Review').disabled,true);assert.equal(f('Submit').disabled,true);
      assert.match(f('PreviewNote').textContent,/reference only/i);
      f('Submit').onclick();assert.equal(d.raw(),null);
    };
    d.advance(2986);d.fire(2986);reference();
    await d.fetch(5001,5001);reference();assert.match(f('Violation').textContent,/5001 ms/);
    await d.fetch(8000,0);reference();assert.match(f('Violation').textContent,/8000 ms/);
    await d.fetch('Rate limited. Schwab. Retry in 75 seconds.');reference();
    await d.fetch();assert.equal(d.calls(),4);
    d.advance(75000);await d.fetch();
    assert.equal(f('Submit').disabled,false);assert.equal(f('Review').disabled,false);
    assert.equal(f('PreviewNote').hidden,true);assert.equal(f('Violation').textContent,'');
    d.advance(8000);await d.fire(8000);
    f('Width').value='20';f('Ticket').oninput({target:f('Width')});
    assert.equal(f('Visual').hidden,true);assert.equal(f('Summary').textContent,'');
    assert.equal(f('Profit').textContent,'—');assert.equal(f('Price').value,'');
  });
  test(side+' entry rechecks age at click and active Paper fills still require strict quotes',async()=>{
    const d=desk(side),{f}=d;
    await d.fetch();d.advance(8000);f('Submit').onclick();
    assert.equal(d.raw(),null);assert.equal(f('Submit').disabled,true);
    await d.fetch(5000,5000);
    d.advance(1);d.set(snapshot(side,d.now(),0,0));f('Submit').onclick();await new Promise(setImmediate);
    assert.equal(JSON.parse(d.raw()).order.phase,'Working');
    const marketable=(age,gap)=>{const data=snapshot(side,d.now(),age,gap);data.quotes[0].bid=1.05;return data;};
    d.advance(6000);d.set(marketable(5000,0));await d.fire(2000);
    assert.equal(JSON.parse(d.raw()).order.filled,0);
    d.advance(2000);d.set(marketable(1501,1501));await d.fire(2000);
    assert.equal(JSON.parse(d.raw()).order.filled,0);
    d.advance(2000);d.set(snapshot(side,d.now(),1500,1500));await d.fire(2000);
    assert.equal(JSON.parse(d.raw()).order.filled,0); // natural is below the midpoint limit
    const fill=snapshot(side,d.now()+2000,1500,1500);fill.quotes[0].bid=1.05;
    d.advance(2000);d.set(fill);await d.fire(2000);
    assert.equal(JSON.parse(d.raw()).order.filled,1);
  });
}

test('first delta failure identifies the delayed wing and a valid alternative still wins',async()=>{
  const d=desk('P');
  await d.fetch(5001,5001);
  assert.match(d.f('Violation').textContent,/7410P trails 7420P by 5001 ms/);
  assert.equal(d.f('Submit').disabled,true);
  const data=snapshot('P',start,8000,5000);
  for(const [i,k] of [7415,7405].entries()){
    data.quotes.push({...data.quotes[i],delta:i?-.04:-.11,strike:k,time:start,symbol:'SPXW  261224P0'+k+'000'});
  }
  assert.equal(d.ctx.matchDelta(data,'P',10,10,start,'Mid',d.ctx.paperPreviewPair,assert.fail).strike,7415);
});

test('a custom credit survives a quote gap and the retained preview clears at early close',async()=>{
  const d=desk('P'),{f}=d;
  f('Pricing').value='Custom';f('Ticket').oninput({target:f('Pricing')});
  f('Price').value='0.80';
  await d.fetch();
  assert.equal(f('Submit').disabled,false);
  d.advance(8000);d.fire(8000);
  assert.equal(f('Price').value,'0.80');assert.equal(f('Price').readOnly,false);
  assert.equal(f('Visual').hidden,false);
  const remaining=Date.parse('2026-12-24T18:00:00Z')-d.now();
  d.advance(remaining);d.fire(remaining);
  assert.equal(f('Visual').hidden,true);assert.equal(f('PreviewNote').hidden,true);
  assert.equal(f('Summary').textContent,'');assert.equal(f('Price').value,'0.80');
  assert.equal(f('Submit').disabled,true);assert.equal(d.raw(),null);
});
