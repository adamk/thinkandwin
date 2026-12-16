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
