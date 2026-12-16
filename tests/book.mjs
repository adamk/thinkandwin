import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const create = runInNewContext(readFileSync('ui/book.js','utf8')+'\ncreateBook');
function fixture(side='P', time=100000) {
  const quotes = [6800, side==='P'?6780:6820].map((strike,i)=>({
    symbol:'SPXW  261216'+side+String(strike*1000).padStart(8,'0'),
    side,strike,time,bid:2-i,ask:2.1-i
  }));
  return {date:'2026-12-16',received:time,quotes};
}
function open(book,d,cap=191250) {
  book.open(d,d.quotes[0].symbol,d.quotes[1].symbol,100000,250,cap);
}
for (const side of ['P','C']) {
  test(side+' natural fills, exact cap, no duplicates, round-trip fees',()=>{
    const b=create(), d=fixture(side);
    assert.throws(()=>open(b,d,191249));
    open(b,d);
    assert.equal(b.position.credit,9000);
    assert.equal(b.position.risk,191250);
    assert.throws(()=>open(b,d));
    assert.throws(()=>b.close(d,100001));
    assert.ok(b.position);
    const later=fixture(side,102000);
    later.quotes[0].ask=2.05;
    b.close(later,102001);
    assert.equal(b.history[0].pnl,-1750);
    assert.equal(b.position,null);
    assert.throws(()=>b.close(later,102002));
  });
}
test('bad entry quotes never enter ledger',()=>{
  for (const change of [
    d=>d.quotes.push(d.quotes[1]), d=>d.quotes[0].time++,
    d=>d.quotes[1].time-=3001, d=>d.quotes.forEach(q=>q.time-=15000),
    d=>d.quotes[0].ask=0, d=>d.quotes[0].bid=NaN,
    d=>d.date='2026-12-17', d=>d.quotes[1].symbol='SPX   261216P06780000'
  ]) {
    const b=create(), d=fixture();
    change(d);
    assert.throws(()=>open(b,d));
    assert.equal(b.position,null);
  }
});
test('unusable close leaves paper position intact',()=>{
  const b=create();
  open(b,fixture());
  const d=fixture('P',101000);
  d.quotes[0].ask=25;
  assert.throws(()=>b.close(d,101001));
  assert.throws(()=>b.close(null,101002));
  assert.ok(b.position);
  assert.equal(b.history.length,0);
});

function memory() {
  const values = new Map();
  return {getItem:k=>values.get(k)??null, setItem:(k,v)=>values.set(k,v)};
}
function armed(b,side='P') {
  const d=fixture(side);
  b.open(d,d.quotes[0].symbol,d.quotes[1].symbol,100000,250,200000,{take:50,multiple:2});
}
function update(ask,side='P') {
  const d=fixture(side,102000);
  d.quotes[0].ask=ask;
  d.quotes[0].bid=ask-0.05;
  return d;
}
test('reload restores rules, target at equality closes once and preserves fees',()=>{
  const store=memory();
  armed(create(store));
  const b=create(store);
  assert.equal(b.position.target,4500);
  assert.equal(b.evaluate(update(1.46),102001),null);
  const t=b.evaluate(update(1.45),102001);
  assert.equal(t.reason,'Target');
  assert.equal(t.pnl,4250);
  assert.equal(b.evaluate(update(1.45),102002),null);
  assert.equal(create(store).history.length,1);
  assert.equal(create(store,'other').history.length,0);
});
test('stop fills at observed debit through threshold, not the trigger',()=>{
  const b=create();
  armed(b,'C');
  const t=b.evaluate(update(3.10,'C'),102001);
  assert.equal(t.reason,'Stop');
  assert.equal(t.debit,21000);
  assert.equal(t.pnl,-12250);
});
test('manual mode, stale or unchanged legs cannot trigger automatic close',()=>{
  const manual=create();
  open(manual,fixture());
  assert.equal(manual.evaluate(update(3),102001),null);
  const b=create();
  armed(b);
  const d=update(3);
  assert.throws(()=>b.evaluate(d,117000));
  d.quotes[1].time=100000;
  assert.throws(()=>b.evaluate(d,102001));
  assert.ok(b.position);
});
test('failed storage or competing writer never silently loses an open position',()=>{
  const store=memory();
  const stale=create(store), b=create(store);
  armed(b);
  assert.throws(()=>armed(stale),/elsewhere/);
  store.setItem=()=>{throw Error('full');};
  assert.throws(()=>b.evaluate(update(3),102001),/full/);
  assert.equal(b.history.length,0);
  assert.ok(b.position);
  assert.ok(create(store).position);
  assert.throws(()=>create({getItem:()=>'{'}));
});
test('after expiration manual settlement is bounded and distinct from a fill',()=>{
  const b=create();
  armed(b);
  assert.throws(()=>b.settle(679000,Date.UTC(2026,11,17,2)));
  const t=b.settle(670000,Date.UTC(2026,11,17,6));
  assert.equal(t.reason,'Settlement');
  assert.equal(t.pnl,-t.risk);
});

for(const [model,slip,credit,debit] of [
  ['Natural',0,2000,3500],['Midpoint',0,2500,3000],['Custom',200,2300,3200]
]) test(model+' synthetic spread, reload and fee accounting',()=>{
  const store=memory();
  function sample(time,bid) {
    const d=fixture('P',time);
    d.quotes=[6800,6790].map((strike,i)=>({
      symbol:'SPXW  261216P0'+strike+'000',side:'P',strike,time,
      bid:i ? 1.20 : bid, ask:i ? 1.25 : bid+.05
    }));
    return d;
  }
  const entry=sample(100000,1.45), later=sample(110000,1.50);
  create(store).open(entry,...entry.quotes.map(q=>q.symbol),100001,250,100000,
    {take:50,multiple:2},{model,slip});
  const b=create(store);
  assert.equal(b.position.credit,credit);
  assert.equal(b.position.risk,100000-credit+250);
  assert.equal(b.position.stop,2*credit);
  assert.equal(b.mark(later,110001),debit);
  assert.throws(()=>b.mark(later,125000));
  const closed=b.close(later,110001);
  assert.equal(closed.pnl,credit-debit-250);
  assert.equal(create(store).history[0].model,model);
});
test('Custom adjusts both automated target and stop fills and rejects negative slippage',()=>{
  for(const [bid,reason] of [[1.30,'Target'],[2.85,'Stop']]){
    const b=create(),d=fixture();
    const enter=slip=>b.open(d,...d.quotes.map(q=>q.symbol),100001,0,200000,
      {take:50,multiple:2},{model:'Custom',slip});
    assert.throws(()=>enter(-100));
    enter(500);
    const later=fixture('P',110000);
    later.quotes[0].bid=bid;later.quotes[0].ask=bid+.1;
    const row=b.evaluate(later,110001);
    assert.equal(row.reason,reason);
    assert.equal(row.debit,Math.round((bid-1+.05)*10000));
  }
});
