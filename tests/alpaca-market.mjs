import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSpxwSymbol, normalizeOptionSnapshot, quotePair,
  matchShortDelta, selectManualSpread, isFresh
} from '../ui/alpaca/market.mjs';
const NOW = Date.parse('2026-12-16T15:00:05.000Z');
const q = (strike, side, delta = null, bid = 1, ask = 1.1, age = 1000, feed = 'opra', expirationCode='261216') => {
  const symbol = `SPXW${expirationCode}${side}${String(Math.round(strike*1000)).padStart(8,'0')}`;
  return normalizeOptionSnapshot(symbol, {latestQuote:{bp:bid,ap:ask,bs:10,as:12,t:new Date(NOW-age).toISOString()},greeks:delta == null?{}:{delta}}, {feed});
};

test('parses PM-settled SPXW but rejects AM SPX and wrong roots', () => {
  assert.deepEqual(parseSpxwSymbol('SPXW261216P06890000'), {
    symbol:'SPXW261216P06890000',expirationCode:'261216',side:'P',strike:6890,root:'SPXW',underlying:'SPX'
  });
  assert.equal(parseSpxwSymbol('SPX261218C06900000'), null);
  assert.equal(parseSpxwSymbol('SPXO261216P06890000'), null);
  assert.equal(parseSpxwSymbol('SPXW261216P00000000'), null);
});

test('normalizes Alpaca latestQuote and delta but does not invent missing Greeks', () => {
  const row=q(6880,'P',-.10);
  assert.equal(row.delta,-.1);
  assert.equal(row.bidSize,10);
  assert.equal(row.askSize,12);
  assert.equal(q(6880,'P').delta,null);
  assert.equal(q(6880,'P',.10).delta,null);
  assert.equal(q(6880,'C',-.10).delta,null);
});

test('rejects stale, future and malformed market quotes', () => {
  assert.equal(isFresh(q(6880,'P',null,1,1.1,14999),NOW),true);
  assert.equal(isFresh(q(6880,'P',null,1,1.1,15000),NOW),false);
  assert.equal(isFresh(q(6880,'P',null,1,1.1,-1),NOW),false);
  const sym='SPXW261216P06880000';
  assert.equal(normalizeOptionSnapshot(sym,{latestQuote:{bp:1.10,ap:1.0,t:new Date(NOW).toISOString()}}),null);
  assert.equal(normalizeOptionSnapshot(sym,{latestQuote:{ap:1.0,t:new Date(NOW).toISOString()}}),null);
  assert.equal(normalizeOptionSnapshot(sym,{latestQuote:{bp:0.7,t:new Date(NOW).toISOString()}}),null);
});

test('natural opening credit and closing debit use opposite bid/ask legs', () => {
  const put=quotePair(q(6890,'P',-.15,1.25,1.35),q(6880,'P',-.07,.45,.50),NOW,10);
  assert.ok(put);
  assert.ok(Math.abs(put.naturalCredit-.75)<1e-9);
  assert.ok(Math.abs(put.naturalCloseDebit-.90)<1e-9);
  assert.equal(put.referenceOnly,false);
  assert.equal(quotePair(q(6890,'P'),q(6880,'P'),NOW,5),null);
  assert.equal(quotePair(q(6890,'P'),q(6880,'P',null,1,1.1,16000),NOW,10),null);
  assert.equal(quotePair(q(6890,'P'),q(6880,'P',null,1,1.1,1000,'opra','261218'),NOW,10),null);
});

test('do not label indicative prices as actionable OPRA execution data', () => {
  const p=quotePair(q(6890,'P',-.15,1.25,1.35,1000,'indicative'),q(6880,'P',-.07,.45,.50),NOW,10);
  assert.equal(p?.referenceOnly,true);
});

test('short delta matching chooses nearest valid candidate with correct long wing', () => {
  const rows=[q(6890,'P',-.20,1.4,1.5),q(6880,'P',-.10,.9,1),q(6870,'P',-.04,.25,.35),q(6860,'P',-.02,.12,.2)];
  const result=matchShortDelta(rows,{side:'P',width:10,deltaTarget:10,spot:6910,now:NOW});
  assert.equal(result.short.strike,6880);
  assert.equal(result.pair.longStrike,6870);
  assert.equal(matchShortDelta(rows.map(x=>({...x,delta:null})),{side:'P',width:10,deltaTarget:10,spot:6910,now:NOW}),null);
});

test('manual spread works despite missing all 0DTE Greeks', () => {
  const rows=[q(6890,'P'),q(6880,'P',null,.3,.4)];
  const result=selectManualSpread(rows,{side:'P',shortStrike:6890,width:10,expirationCode:'261216',now:NOW});
  assert.equal(result.shortStrike,6890);
});

test('pair synchronization is inclusive at 1,500 ms and rejects two fresh legs 13 seconds apart',()=>{
  for(const side of ['P','C']){
    for(const skew of [0,1500,1501,13000]){
      for(const flipped of [false,true]){
        const rows=[q(6890,side,side==='P'?-.1:.1,1,1.1,1000+(flipped?skew:0)),
          q(side==='P'?6880:6900,side,null,.25,.30,1000+(flipped?0:skew))];
        assert.ok(rows.every(r=>isFresh(r,NOW)));
        const pair=quotePair(...rows,NOW,10);
        assert.equal(Boolean(pair),skew<=1500);
        if(pair)assert.equal(pair.skewMs,skew);
        const params={side,width:10,deltaTarget:10,shortStrike:6890,expirationCode:'261216',now:NOW};
        assert.equal(Boolean(matchShortDelta(rows,params)),skew<=1500);
        assert.equal(Boolean(selectManualSpread(rows,params)),skew<=1500);
      }
    }
  }
});
