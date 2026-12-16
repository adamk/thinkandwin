import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const {demoChain,vertical} = runInNewContext(
  readFileSync('ui/chain.js','utf8') + '\n({demoChain,vertical})');
test('pair the correct wing and subtract its ask from the short bid', () => {
  for (const side of ['P','C']) {
    const pair = vertical(demoChain(), side, 6800, 20);
    assert.equal(pair.credit, 100);
    assert.equal(pair.long.strikePrice, side === 'P' ? 6780 : 6820);
  }
});
test('refuse incomplete or inconsistent legs', () => {
  for (const patch of [{bid:0},{ask:0.01},{ask:null},{settlementType:'A'},
    {symbol:'SPX   261216P06780000'},{daysToExpiration:1},{multiplier:10},
    {strikePrice:6781},{nonStandard:true}]) {
    const data = demoChain();
    Object.assign(data.putExpDateMap['2026-12-16:0']['6780.0'][0], patch);
    assert.throws(() => vertical(data,'P',6800,20));
  }
});
test('reject duplicate strikes, missing wings and negative credits', () => {
  const data = demoChain();
  const rows = data.callExpDateMap['2026-12-16:0']['6800.0'];
  rows.push(rows[0]);
  assert.throws(() => vertical(data,'C',6800,20));
  assert.throws(() => vertical(data,'P',6800,21));
  assert.throws(() => vertical(data,'P',6760,5));
});
