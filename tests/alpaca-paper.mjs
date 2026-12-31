import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPaperDesk, paperMetrics, paperCsv, PAPER_KEY} from '../ui/alpaca/paper.mjs';
import {buildSpreads,chooseDelta} from '../ui/alpaca/workbench.mjs';
import demo from '../ui/alpaca/demo.mjs';
const copy=x=>structuredClone(x);
const mem=(raw)=>{
  const entries=new Map(raw?[[PAPER_KEY,raw]]:[]);
  return {getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v),entries};
};
const getPair=d=>chooseDelta(buildSpreads(d.rows,{side:'P',width:10,spot:d.spot,
  expirationCode:d.expirationCode,now:Date.parse(d.capturedAt)}),10);
const tick=(prev,{seconds=20,shortShift=0,feed=null}={})=>{
  const d=copy(prev), at=Date.parse(d.capturedAt)+seconds*1000;
  d.capturedAt=new Date(at).toISOString();
  d.rows=d.rows.map(row=>({
    ...row,time:row.time+seconds*1000,
    bid:row.strike===6860&&row.side==='P'?Math.max(.01,Math.round((row.bid+shortShift)*100)/100):row.bid,
    ask:row.strike===6860&&row.side==='P'?Math.max(.01,Math.round((row.ask+shortShift)*100)/100):row.ask,
    feed:feed??row.feed
  }));
  return d;
};
const opra=()=>({...copy(demo),source:{...demo.source,feedRequested:'opra'},rows:demo.rows.map(r=>({...r,feed:'opra'}))});
const entry=(desk,d=demo,more={})=>desk.submitEntry({spread:getPair(d),data:d,limitCredit:.33,qty:1,
  take:60,stop:2,fee:.5,perTradeCap:2000,dailyLoss:2000,dailyEntries:3,...more});

test('first run persists isolated journal; reopen keeps queued Paper entry across restart',()=>{
 const store=mem();const a=createPaperDesk(store);assert.equal(a.snapshot().scope,'LOCAL_SIMULATION_ONLY');
 entry(a);const original=a.snapshot();assert.equal(original.working.kind,'entry');
 const b=createPaperDesk(store);assert.equal(b.snapshot().working.id,original.working.id);
 assert.notEqual(PAPER_KEY,'thinkandwin.paper.v1');
 assert.equal(b.observe(demo).includes('newer'),true);
 assert.equal(b.snapshot().position,null);
});

test('fresh synthetic quotes do not fill same snapshot; fills only on newer bid/ask pair',()=>{
 const a=createPaperDesk(mem());entry(a);
 a.observe(demo);assert.equal(a.snapshot().working.kind,'entry');
 const later=tick(demo);a.observe(later);
 const s=a.snapshot();assert.equal(s.working,null);assert.equal(s.position.credit,.33);
 assert.equal(s.history.filter(e=>e.event==='ENTRY_FILLED').length,1);
 assert.equal(a.observe(later),'Duplicate or out-of-order snapshot ignored.');
 assert.equal(a.snapshot().history.filter(e=>e.event==='ENTRY_FILLED').length,1);
 assert.equal(paperMetrics(s).equity<10000,true);
});

test('midpoint entry remains unfilled when only natural price is available',()=>{
 const a=createPaperDesk(mem());entry(a,demo,{limitCredit:.45});
 const d=tick(demo);a.observe(d);assert.equal(a.snapshot().working.kind,'entry');
 const more=tick(d,{shortShift:.2});a.observe(more);
 assert.equal(a.snapshot().position.credit,.53);
});

test('manual close needs a later quote at or below debit limit; P&L includes four leg fees',()=>{
 const a=createPaperDesk(mem());entry(a);const d=tick(demo);a.observe(d);
 a.queueExit({data:d,limitDebit:.6});
 assert.equal(a.snapshot().working.kind,'exit');
 a.observe(d);assert(a.snapshot().working);
 const later=tick(d);a.observe(later);
 const s=a.snapshot();assert.equal(s.position,null);
 assert.equal(paperMetrics(s).trades,1);
 assert.equal(s.balance,9975); // (.33 - .56) * 100 minus $2 estimated round-trip fees
 assert.equal(s.history.at(-1).fees,2);
 assert.match(paperCsv(s),/EXIT_FILLED/);
});

test('stop places a closing limit rather than instantly claiming a fill',()=>{
 const a=createPaperDesk(mem());entry(a);let d=tick(demo);a.observe(d);
 d=tick(d,{shortShift:.35});a.observe(d);
 const before=a.snapshot();assert.equal(before.position.qty,1);
 assert.equal(before.working.reason,'STOP');
 assert(before.working.limit>=.9);
 assert.equal(before.history.filter(e=>e.event==='EXIT_FILLED').length,0);
 const worse=tick(d,{shortShift:.25});a.observe(worse);
 assert(a.snapshot().working,'stop limit cannot assume a fill after further adverse move');
 assert(a.snapshot().position.markDebit > before.position.markDebit,'unfilled exit must keep updating marked equity');
 const recover=tick(worse,{shortShift:-.25});a.observe(recover);
 assert.equal(a.snapshot().working,null);
 assert.equal(a.snapshot().position,null);
});

test('take-profit queues an exit after target quote, then waits for confirmation snapshot',()=>{
 const a=createPaperDesk(mem());entry(a);let d=tick(demo);a.observe(d);
 d=tick(d,{shortShift:-.5});a.observe(d);
 assert.equal(a.snapshot().working?.reason,'TARGET');
 assert.equal(a.snapshot().position.qty,1);
 const later=tick(d);a.observe(later);
 assert.equal(a.snapshot().position,null);
 assert.equal(paperMetrics(a.snapshot()).wins,1);
});

test('cancellation, size mismatch, stale and indicative feed do not create fills',()=>{
 const a=createPaperDesk(mem());assert.throws(()=>entry(a,{...demo,source:{feedRequested:'indicative'}}),/Fresh OPRA/);
 entry(a);let d=tick(demo);d.rows=d.rows.map(x=>({...x,bidSize:0}));a.observe(d);
 assert(a.snapshot().working,'missing size must not fill');
 a.cancelWorking();assert.equal(a.snapshot().working,null);
 assert.equal(a.snapshot().position,null);
 assert.equal(a.snapshot().history.some(e=>e.event==='CANCELED'),true);
});

test('risk budgets and one-active-order guard fence excess exposure',()=>{
 const a=createPaperDesk(mem());
 assert.throws(()=>entry(a,demo,{perTradeCap:500}),/risk limits/);
 assert.throws(()=>entry(a,demo,{dailyLoss:100}),/risk limits/);
 assert.throws(()=>entry(a,demo,{qty:31}),/Check quantity/);
 entry(a);assert.throws(()=>entry(a),/Finish or cancel/);
});

test('reset requires flat; previous closed account is archived and new balance starts clean',()=>{
 const store=mem(),a=createPaperDesk(store);entry(a);assert.throws(()=>a.reset(30000),/Close positions/);
 a.cancelWorking();a.reset(30000);
 assert.equal(a.snapshot().seed,30000);
 assert.equal(a.snapshot().previousAccounts.length,1);
 assert.equal(createPaperDesk(store).snapshot().seed,30000);
});

test('corrupted journal and failed storage verification block trading rather than wiping history',()=>{
 assert.throws(()=>createPaperDesk(mem('{')),/unreadable/);
 const s={getItem:()=>null,setItem:()=>{throw Error('disk full')}};
 assert.throws(()=>createPaperDesk(s),/disk full/);
 const storage=mem(),a=createPaperDesk(storage);
 storage.setItem=()=>{};
 assert.throws(()=>entry(a),/verification failed/);
 assert.equal(a.snapshot().working,null);
});

test('source and strike identity remain exact, with no wrong-wing substitutions',()=>{
 const a=createPaperDesk(mem());const wrong={...getPair(demo),longStrike:6840};
 assert.throws(()=>entry(a,demo,{spread:wrong}),/Invalid/);
 const mismatched={...getPair(demo),short:'SPXW261218P06880000'};
 assert.throws(()=>entry(a,demo,{spread:mismatched}),/Invalid/);
});

test('new session cannot auto-settle or silently close old SPXW position',()=>{
 const a=createPaperDesk(mem());entry(a);const d=tick(demo);a.observe(d);
 const other={...tick(d),date:'2026-12-21',expirationCode:'261221'};
 a.observe(other);
 assert(a.snapshot().position,'no invented overnight or expiry settlement');
 assert.equal(a.snapshot().history.filter(x=>x.event==='EXIT_FILLED').length,0);
});

test('only explicit post-expiration manual settlement can close an expired unquoted Paper position',()=>{
 const a=createPaperDesk(mem());entry(a);let d=tick(demo);a.observe(d);
 assert.throws(()=>a.settle({spot:6858,confirmation:'SETTLE 2026-12-18',at:Date.parse('2026-12-18T21:00:00Z')}),/after expiration day/);
 assert.throws(()=>a.settle({spot:6858,confirmation:'WRONG',at:Date.parse('2026-12-20T15:00:00Z')}),/confirmation/);
 a.settle({spot:6858,confirmation:'SETTLE 2026-12-18',at:Date.parse('2026-12-20T15:00:00Z')});
 const s=a.snapshot();assert.equal(s.position,null);
 assert.equal(s.history.at(-1).reason,'MANUAL_SETTLEMENT_ESTIMATE');
 assert.equal(s.history.at(-1).price,2);
 assert.equal(s.balance,9831); // (.33 - 2.00) * 100 - $2 estimated fees
});

test('Alpaca adapter remains GET-only inside the main desktop',()=>{
 const conf=JSON.parse(readFileSync('src-tauri/tauri.conf.json','utf8'));
 assert.equal(conf.identifier,'app.thinkandwin.desktop');
 const native=readFileSync('src-tauri/src/main.rs','utf8');
 assert.match(native,/alpaca_chain/);
 assert.match(native,/alpaca_pair/);
 const market=readFileSync('src-tauri/src/alpaca.rs','utf8');
 assert.match(market,/const CHAIN_URL/);
 assert.match(market,/get_json/);
 assert.doesNotMatch(market,/\.post\(|\.put\(|\.patch\(|\.delete\(/);
 assert.doesNotMatch(market,/\/v2\/orders|trade_updates/);
 assert.equal(JSON.parse(readFileSync('src-tauri/tauri.conf.json','utf8')).app.withGlobalTauri,true);
 assert.match(readFileSync('ui/alpaca/index.html','utf8'),/SIMULATED · NOT ALPACA PAPER/);
});

test('manual exit cannot switch a synthetic spread to OPRA',()=>{
 const desk=createPaperDesk(mem());
 entry(desk);
 desk.observe(tick(demo));
 const other=tick(demo,{seconds:40,feed:'opra'});
 other.source={provider:'Alpaca',feedRequested:'opra'};
 assert.throws(()=>desk.queueExit({data:other,limitDebit:1}),/matching quotes/);
 assert.equal(desk.snapshot().working,null);
 assert.equal(desk.snapshot().position.source,'synthetic');
});

test('skewed pairs cannot queue, fill, mark, trigger stops or close, including fallback debit quotes',()=>{
  for(const source of [opra(),demo]){
    const spread=getPair(source),desk=createPaperDesk(mem());
    const skew=d=>{
      const changed=copy(d);
      changed.rows.find(r=>r.symbol===spread.long).time-=13000;
      return changed;
    };
    assert.throws(()=>entry(desk,skew(source),{spread}),/Fresh/);
    entry(desk,source);
    const next=tick(source);
    desk.observe(skew(next));
    assert.equal(desk.snapshot().position,null);
    assert.equal(desk.snapshot().working.kind,'entry');
    const fill=tick(next);
    desk.observe(fill);
    const original=desk.snapshot().position;
    assert.ok(original);
    const adverse=tick(fill,{shortShift:.35});
    desk.observe(skew(adverse));
    assert.equal(desk.snapshot().working,null);
    assert.deepEqual(desk.snapshot().position,original);
    const fallback=tick(adverse);
    fallback.rows.find(r=>r.symbol===spread.short).bid=0;
    desk.observe(skew(fallback));
    assert.deepEqual(desk.snapshot().position,original);
    assert.equal(desk.snapshot().working,null);
    assert.throws(()=>desk.queueExit({data:skew(fallback),limitDebit:1}),/Fresh/);
    const fresh=tick(fallback);
    desk.queueExit({data:fresh,limitDebit:1});
    const close=tick(fresh);
    desk.observe(skew(close));
    assert.equal(desk.snapshot().working.kind,'exit');
    assert.deepEqual(desk.snapshot().position,original);
    desk.observe(tick(close));
    assert.equal(desk.snapshot().position,null);
  }
});
