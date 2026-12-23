import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=['book','costs','simulated','condor','condor-view'].map(k=>readFileSync('ui/'+k+'.js','utf8')).join('\n');
const {c,v,totals,day}=runInNewContext(source+'\n;({c:condor,v:condorView,totals:paperTotals,day:paperDay})',{dollars:String});
const now=Date.parse('2026-12-23T15:00Z'),date='2026-12-23';
function snapshot(time=now,session=date){
  const quotes=[6975,7000,7100,7130].map((strike,i)=>{
    const side=i<2?'P':'C',inner=i===1||i===2;
    return {strike,side,symbol:'SPXW  '+session.replaceAll('-','').slice(2)+side+'0'+strike+'000',
      time,delta:(inner?.1:.04)*(side==='P'?-1:1),bid:inner?2:1,ask:inner?2.05:1.05};
  });
  return {date:session,received:time,spot:7050,quotes};
}
const params={mode:'manual',put:7000,call:7100,pw:25,cw:30};
function ticket(kind='IC',time=now,session=date){
  const snap=snapshot(time,session);
  const o=c.select(kind,snap,params,time);
  return {...o,limit:kind==='IC'?19000:21000,qty:2,batch:2,filled:0,closed:0,phase:'Working',delay:0,
    dayLoss:1000000,dayTrades:5,cap:1000000,fee:65,exchange:0,regulatory:0,saleFee:0,waive:true,impact:0,
    plan:{minutes:20,target:null,stop:null,sideStop:null},times:c.quote(o,snap,time).times,
    ready:time,gross:0,paid:0,slip:0,entryFees:0,exitFees:0,log:[]};
}
function advance(o,time=now+1,adjust=()=>{}){
  const snap=snapshot(time,o.date);adjust(snap.quotes);
  const p=c.quote(o,snap,time);
  c.tick(o,p,time);return p;
}
for(const kind of ['IC','RIC']){
  const ic=kind==='IC';
  test(kind+' 1:1:1:1 natural fills, signed reserves, fees, partial close and settlement',()=>{
    const o=ticket(kind);
    assert.equal(totals(o).reserve,ic?562000:42000);
    assert.equal(c.buys(o,0),ic);assert.equal(c.buys(o,1),!ic);
    const p=advance(o);
    assert.equal(p.entry,ic?19000:21000);assert.equal(p.mid,20000);
    assert.equal(p.exit,ic?21000:19000);assert.equal(o.phase,'Open');
    assert.equal(totals(o).reserve,ic?562000:42000);
    assert.equal(totals(o,c.sign(o)*p.exit).net,-4520);
    c.restore(JSON.parse(JSON.stringify(o)));
    c.close(o,p,1,p.exit,now+2);
    advance(o,now+3);
    assert.equal(o.phase,'Open');assert.equal(o.closed,1);
    assert.equal(totals(o).realizedNet,-2520);
    assert.equal(o.slip,3000);assert.throws(()=>day(null,o));
    assert.throws(()=>c.settle(o,699500,Date.parse('2026-12-23T20:59Z')));
    c.settle(o,699500,Date.parse('2026-12-23T21:00Z'));
    assert.throws(()=>c.settle(o,699500,Date.parse('2026-12-23T21:01Z')));
    assert.equal(totals(o).reserve,0);assert.equal(totals(o).fees,780);
    assert.equal(totals(o).net,ic?-33780:26220);
    assert.equal(day(null,o).pnl,ic?-33000:27000);assert.equal(day(null,o).trades,1);
    assert.match(v.history(o),/Cash settlement/);
  });
  test(kind+' rejects stale, crossed, duplicate, missing, wrong or unsynchronized legs',()=>{
    for(const change of [q=>q.pop(),q=>q.push(q[0]),q=>q[3].time++,q=>q[2].time-=1501,
      q=>q.forEach(x=>x.time-=5000),q=>q[0].ask=0,q=>q[1].bid=5,q=>q[2].strike++,
      q=>q[3].symbol=q[0].symbol,q=>q[1].bidSize=-1]){
      const snap=snapshot();change(snap.quotes);
      assert.throws(()=>c.quote(ticket(kind),snap,now));
    }
    assert.throws(()=>c.quote(ticket(kind),snapshot(now,'2026-12-24'),now));
    assert.throws(()=>c.quote(ticket(kind),snapshot(),now+5000));
  });
  test(kind+' entry and exit limits protect against adverse fills and repeated sizes',()=>{
    const o=ticket(kind);
    o.impact=100;advance(o);assert.equal(o.filled,0);
    o.impact=0;advance(o,now+2,q=>q[0][ic?'askSize':'bidSize']=0);assert.equal(o.filled,0);
    advance(o,now+3,q=>q[3][ic?'askSize':'bidSize']=1);assert.equal(o.filled,1);
    advance(o,now+4,q=>q[2].time--);assert.equal(o.filled,1);
    const p=advance(o,now+5);assert.equal(o.filled,2);
    c.close(o,p,2,p.exit,now+5);o.impact=100;
    advance(o,now+6);assert.equal(o.closed,0);
    o.impact=0;advance(o,now+7,q=>q[1][ic?'askSize':'bidSize']=1);assert.equal(o.closed,1);
    advance(o,now+8);assert.equal(o.closed,2);
  });
  test(kind+' stop wins over schedule, waits for another quote and respects limit',()=>{
    const o=ticket(kind);o.plan.stop=ic?20500:19500;
    const due=Date.parse('2026-12-23T20:40Z');
    advance(o,due);assert.equal(o.reason,'Stop');assert.equal(o.closed,0);
    advance(o,due+1);assert.equal(o.closed,0);
    advance(o,due+2,q=>{if(ic)q[1].ask=2;else q[1].bid=2.05;});
    assert.equal(o.closed,2);
  });
  test(kind+' target direction and trigger separation',()=>{
    const o=ticket(kind);o.plan.target=ic?15000:25000;
    advance(o);assert.equal(o.phase,'Open');
    const change=q=>{q[1].bid=ic?1.35:2.65;q[1].ask=q[1].bid+.05;};
    advance(o,now+2,change);assert.equal(o.reason,'Target');assert.equal(o.closed,0);
    advance(o,now+3,change);assert.equal(o.closed,2);
  });
  test(kind+' scheduled exit follows shortened session and stops at expiration',()=>{
    const t=Date.parse('2026-12-24T17:39:59Z'),o=ticket(kind,t,'2026-12-24');
    advance(o,t+1);assert.equal(o.phase,'Open');
    advance(o,t+1000);assert.equal(o.reason,'Scheduled');assert.equal(o.phase,'Closing');
    assert.throws(()=>advance(o,t+1201000));
    c.settle(o,705000,t+1201000);assert.equal(o.paid,0);
  });
  test(kind+' per-trade cap, daily loss, daily count and available funds share one guard',()=>{
    const o=ticket(kind),r=c.risk(o,null,1e7);
    assert.equal(r.risk,ic?563040:43040);assert.equal(r.error,'');
    assert.equal(c.risk(o,null,r.risk-1).max,1);
    assert.equal(c.risk({...o,cap:r.risk-1},null,1e7).max,1);
    assert.equal(c.risk(o,{date,trades:5,pnl:0},1e7).max,0);
    assert.equal(c.risk(o,{date,trades:2,pnl:-990000},1e7).max,0);
    assert.throws(()=>c.risk({...o,qty:31},null,1e7));
    assert.throws(()=>c.risk({...o,limit:10001},null,1e7));
  });
}
test('asymmetric condor boundaries and expiry values',()=>{
  const o=ticket();
  for(const [k,expected] of [[6960,25],[6975,25],[6990,10],[7000,0],[7050,0],[7100,0],[7101.25,1.25],[7140,30]])
    assert.equal(c.payoff(o,k*100),expected*10000);
  assert.throws(()=>c.select('IC',snapshot(),{...params,call:7000},now));
  o.legs[2]=o.legs[0];assert.throws(()=>c.restore(o));
});
test('delta and three ATM straddles select both sides with exact wings',()=>{
  const snap=snapshot();
  assert.deepEqual([...c.select('RIC',snap,{...params,mode:'delta',put:10,call:10},now).strikes],[6975,7000,7100,7130]);
  for(const side of ['P','C'])snap.quotes.push({side,symbol:'SPXW  261223'+side+'07050000',strike:7050,bid:8,ask:8,time:now});
  const em=c.select('IC',snap,{...params,mode:'em',put:3,call:3},now);
  assert.equal(em.em,16);assert.deepEqual([...em.strikes],[6975,7000,7100,7130]);
  snap.quotes.at(-1).time-=5000;
  assert.throws(()=>c.select('IC',snap,{...params,mode:'em',put:3,call:3},now));
});
test('either side stop closes one package and never leaves a naked leg',()=>{
  const o=ticket();o.plan.sideStop=11000;advance(o);assert.equal(o.phase,'Open');
  advance(o,now+2,q=>q[2].ask=2.15);assert.equal(o.reason,'Wing stop');
  assert.equal(o.closeLimit,22000);assert.equal(o.closeTo,2);
  advance(o,now+3);assert.equal(o.phase,'Closed');
});
test('the four-leg desk restores through the shared chain, blocks delayed responses and settles once',async()=>{
  const o=ticket('RIC');
  let at=now+1,slow=true,retry,raw=JSON.stringify({order:o,history:[]});
  const fields={},methods=[],el=id=>fields[id]??={value:'',hidden:true,options:[],append(){},insertBefore(){}};
  const node=()=>({append(){},setAttribute(){}});
  el('shCondorChart').replaceChildren=()=>{};
  const window={__TAURI__:{core:{invoke:async method=>{
    methods.push(method);
    if(method==='paper_spx_close')return {date,hundredths:705000};
    if(slow)at+=4001;
    return snapshot(at);
  }}}};
  const ctx={window,el,document:{createElement:node,createElementNS:node},dollars:String,
    Date:class extends Date{static now(){return at;}},
    localStorage:{getItem:k=>k==='thinkandwin.shadow.v1'?raw:null,setItem:(_,v)=>raw=v},
    setTimeout:(fn,ms)=>{if(ms===5000)retry=fn;},clearTimeout(){}};
  runInNewContext(source+'\n'+readFileSync('ui/shadow.js','utf8'),ctx);
  window.showShadow(true);
  await new Promise(setImmediate);
  assert.equal(JSON.parse(raw).order.filled,0);
  slow=false;at+=5000;await retry();
  assert.equal(JSON.parse(raw).order.filled,2);
  assert.equal(el('shCloseLabel').textContent,'Min credit (pts)');
  at=Date.parse('2026-12-23T21:00Z');await retry();await new Promise(setImmediate);
  assert.equal(JSON.parse(raw).order.phase,'Closed');
  el('shReset').onclick();el('shReset').onclick();
  const saved=JSON.parse(raw);
  assert.equal(saved.net,-42520);assert.equal(saved.history.length,1);
  assert.equal(saved.day.trades,1);assert.equal(saved.day.pnl,-42000);
  assert.deepEqual(methods,['schwab_snapshot','schwab_snapshot','paper_spx_close']);
});

test('condor timestamps identify the offending strike and preserve hard limits',()=>{
  const o=ticket(),snap=snapshot();
  snap.quotes[0].time=now-1500;
  assert.doesNotThrow(()=>c.quote(o,snap,now));
  snap.quotes[0].time--;
  assert.throws(()=>c.quote(o,snap,now),/6975P.*1501 ms/);
  for(const q of snap.quotes)q.time=now-4999;
  assert.doesNotThrow(()=>c.quote(o,snap,now));
  snap.quotes[3].time--;
  assert.throws(()=>c.quote(o,snap,now),/7130C.*5000 ms/);
  snap.quotes[3].time=now+1;
  assert.throws(()=>c.quote(o,snap,now),/7130C.*ahead/);
  snap.quotes[3].time=null;
  assert.throws(()=>c.quote(o,snap,now),/7130C.*timestamp/);
});

test('condor axis labels all four strikes without collisions on uneven wings',()=>{
  class Node {
    children=[];
    append(...items){this.children.push(...items);}
    replaceChildren(){this.children=[];}
    setAttribute(k,v){this[k]=v;}
  }
  const document={createElement:()=>new Node(),createElementNS:()=>new Node()};
  const view=runInNewContext(source+'\n;condorView',{dollars:String,document});
  for(const kind of ['IC','RIC'])for(const strikes of [[6975,7000,7100,7130],[6800,6805,6810,7210],[6800,7200,7205,7210]]){
    const box=new Node();
    view.chart(box,{...ticket(kind),...c.select(kind,snapshot(),{mode:'manual',put:strikes[1],call:strikes[2],pw:strikes[1]-strikes[0],cw:strikes[3]-strikes[2]},now)});
    const labels=box.children[1].children.filter(e=>e['text-anchor']==='middle');
    assert.deepEqual(labels.slice(0,4).map(e=>Number(e.textContent)),strikes);
    for(let i=1;i<4;i++)assert.ok(labels[i].x-labels[i-1].x>=56);
    assert.match(labels[4].textContent,/SPX/);
  }
});

for(const [reason,wait] of [['Rate limited. Schwab. Retry in 75 seconds.',75],
  ['Quote provider temporarily unavailable. Retry in 30 seconds.',30]]){
  test('Paper chart survives expiration and '+wait+'s cooldown without authorizing stale entries',async()=>{
    let at=now,calls=0,writes=0;
    const fields={},timers=new Map(),node=()=>({value:'',hidden:true,options:[],children:[],
      append(...items){this.children.push(...items);},insertBefore(){},setAttribute(){},replaceChildren(){this.children=[];}});
    const el=id=>fields[id]??=node(),f=k=>el('sh'+k);
    const window={__TAURI__:{core:{invoke:async (method,args)=>{
      assert.equal(method,'schwab_snapshot');
      assert.deepEqual([...args.strikes],[6975,7000,7100,7130]);
      calls++;
      if(calls===2)throw reason;
      return snapshot(at);
    }}}};
    runInNewContext(source+'\n'+readFileSync('ui/shadow.js','utf8'),{window,el,dollars:String,
      document:{createElement:node,createElementNS:node},Date:class extends Date{static now(){return at;}},
      localStorage:{getItem:()=>null,setItem(){writes++;}},
      setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);}});
    f('Auto').checked=true;
    window.showShadow(true);
    for(const [k,v] of Object.entries({Side:'IC',Rule:'manual',Put:7000,Call:7100,PW:25,CW:30,Qty:2,
      Batch:5,DayLoss:30000,DayTrades:5,Cap:30000,Fee:.65,Timer:20,Pricing:'Natural'}))f(k).value=String(v);
    await f('Fetch').onclick();
    const chart=f('CondorChart');
    assert.equal(f('Submit').hidden,false,f('Violation').textContent);
    const expire=[...timers].find(([,ms])=>ms===8000)[0];
    const profit=f('Profit').textContent,summary=f('Summary').textContent;
    at+=8000;timers.delete(expire);expire();
    assert.equal(f('Submit').disabled,true);
    assert.equal(f('Review').disabled,true);
    assert.equal(f('Price').value,'1.90');
    assert.equal(f('Summary').textContent,summary);
    assert.match(f('PreviewNote').textContent,/reference only/i);
    assert.doesNotMatch(f('Age').textContent,/Live/);
    assert.equal(chart.hidden,false);
    assert.match(chart.children[0].textContent,/For reference only/);
    await f('Fetch').onclick();
    assert.equal(calls,2);
    assert.match(f('Age').textContent,new RegExp('Auto-retry in '+wait+'s'));
    assert.match(chart.children[0].textContent,/For reference only/);
    at+=wait*1000-1;
    await f('Fetch').onclick();f('Submit').onclick();
    assert.equal(calls,2);assert.equal(writes,0);
    assert.equal(f('Profit').textContent,profit);
    assert.equal(f('Submit').disabled,true);
    at++;await f('Fetch').onclick();
    assert.equal(calls,3);
    assert.equal(f('Submit').disabled,false);
    assert.equal(f('Submit').hidden,false);
    assert.doesNotMatch(chart.children[0].textContent,/For reference only/);
    assert.equal(f('Cadence').textContent,wait===75?'10s':'5s');
    f('Put').value='7010';f('Ticket').oninput({target:f('Put')});
    assert.equal(chart.hidden,true);
    assert.equal(writes,0);
  });
}

test('only standard Paper IC accepts 1501–5000 ms, independent of shared snapshot or ticket fields',()=>{
  for(const kind of ['IC','RIC'])for(const gap of [1500,1501,1960,3000,3001,3638,4999,5000,5001]){
    const snap=snapshot(),o=ticket(kind);
    snap.targeted=true;
    snap.quotes[1].time-=gap;
    const before=structuredClone(snap);
    const paper=()=>c.paperQuote(o,snap,now);
    const strict=()=>c.quote({...o,paper:true,maxGap:3000},snap,now);
    const allowed=kind==='IC'?5000:1500;
    if(gap<=allowed)assert.equal(paper().entry,kind==='IC'?19000:21000);
    else if(kind==='RIC'&&gap>=5000)assert.throws(paper,/5000 ms old|5001 ms old/);
    else assert.throws(paper,new RegExp('Maximum gap is '+allowed+' ms'));
    if(gap<=1500)assert.doesNotThrow(strict);
    else assert.throws(strict,gap>=5000?/Need under 5000 ms/:/Maximum gap is 1500 ms/);
    assert.deepEqual(snap,before);
  }
});

test('Paper and Live review the same 1960 ms IC snapshot with separate limits',()=>{
  const s=snapshot();
  s.quotes[1].time-=1960;
  const f=k=>({value:({Side:'IC',Rule:'manual',Put:'7000',Call:'7100',PW:'25',CW:'30',
    Pricing:'Natural',Timer:'0'})[k]??''});
  const paper=v.read(f,s,now,{qty:1},false);
  assert.equal(paper.o.limit,19000);
  assert.match(v.summary(paper.o,paper.p),/1960 ms.*Live.*1500 ms/);
  assert.throws(()=>v.read(f,s,now,{qty:1},true),/1500 ms/);
  assert.throws(()=>v.read(f,s,now,{qty:1}),/1500 ms/);
  s.quotes[1].time=now-5001;
  assert.throws(()=>v.read(f,s,now,{qty:1},false),/5001 ms.*5000 ms/);
});

test('Paper IC still requires fresh, complete, same-response quotes',()=>{
  const o=ticket(),s=snapshot();
  for(const q of s.quotes)q.time=now-2999;
  s.quotes[1].time=now-7999;
  assert.doesNotThrow(()=>c.paperQuote(o,s,now));
  s.quotes[1].time--;
  assert.throws(()=>c.paperQuote(o,s,now),/8000 ms old/);
  s.quotes[1].time=now+1;
  assert.throws(()=>c.paperQuote(o,s,now),/ahead/);
  s.quotes.splice(1,1);
  assert.throws(()=>c.paperQuote(o,s,now),/Missing/);
});

test('Paper IC fills and closes at 5000 ms only on new ticks after the order is ready',()=>{
  const o=ticket();
  function tick(t,gap){
    const s=snapshot(t);s.quotes[1].time-=gap;
    const p=c.paperQuote(o,s,t);
    c.tick(o,p,t);
    return p;
  }
  tick(now+2500,5000);assert.equal(o.filled,0);
  assert.throws(()=>tick(now+6000,5001),/5000 ms/);
  const mark=tick(now+7000,5000);
  assert.equal(o.phase,'Open');
  c.close(o,mark,o.qty,mark.exit,now+7000);
  tick(now+7000,5000);assert.equal(o.closed,0);
  assert.throws(()=>tick(now+14000,5001),/5000 ms/);
  tick(now+14000,5000);assert.equal(o.phase,'Closed');
});

test('Paper IC accepts a 5014 ms wing and a 3638 ms gap without changing Live or reverse limits',()=>{
  const ic=ticket(),reverse=ticket('RIC');
  for(const ages of [[5014,500,200,500],[3838,500,200,500],[5000,5000,5000,5000],[7999,4000,2999,4000]]){
    const s=snapshot();
    s.quotes.forEach((q,i)=>q.time=now-ages[i]);
    const p=c.paperQuote(ic,s,now);
    assert.equal(p.entry,19000);
    assert.match(v.summary(ic,p),/Paper only.*Live/);
    assert.throws(()=>c.quote(ic,s,now));
    assert.throws(()=>c.paperQuote(reverse,s,now));
  }
  const s=snapshot(now-7999);
  assert.doesNotThrow(()=>c.paperQuote(ic,s,now));
  assert.throws(()=>c.paperQuote(ic,s,now+1));
  assert.throws(()=>c.paperQuote(ic,snapshot(now+1),now));
});
