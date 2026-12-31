import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSpreads,chooseDelta,spreadRisk,expirationPnl,eligibleAtQuote,normalizeWorkbenchFile} from '../ui/alpaca/workbench.mjs';
import demo from '../ui/alpaca/demo.mjs';
const now=Date.parse(demo.capturedAt);
const sp=()=>buildSpreads(demo.rows,{side:'P',width:10,spot:6900,now,expirationCode:'261218'});

test('parses fixture and chooses delta nearest short leg',()=>{
  const rows=sp();assert(rows.length>2);
  const p=chooseDelta(rows,10);
  assert.equal(p.shortStrike,6860);
  assert.equal(p.longStrike,6850);
  assert.equal(p.width,10);
  assert.equal(chooseDelta(rows,30),null);
  assert.equal(chooseDelta(rows.map(x=>({...x,shortDelta:null})),10),null);
});

test('spread P&L can be positive at expiration with short strike ITM',()=>{
  const p=chooseDelta(sp(),10);
  const credit=1;
  const risk=spreadRisk(p,{credit,quantity:1,feePerContractPerSide:.5});
  assert.equal(risk.grossCredit,100);
  assert.equal(risk.grossMaxLoss,900);
  assert.equal(risk.estimatedRoundTripFees,2);
  assert.equal(risk.breakEvenAtExpiration,6859);
  assert.equal(expirationPnl(p,{credit,spotAtExpiration:6859.5,feePerContractPerSide:0}),50);
  assert.equal(expirationPnl(p,{credit,spotAtExpiration:6858,feePerContractPerSide:0}),-100);
  assert.equal(expirationPnl(p,{credit,spotAtExpiration:6900,feePerContractPerSide:0}),100);
  assert.equal(expirationPnl(p,{credit,spotAtExpiration:6840,feePerContractPerSide:0}),-900);
});

test('OTM screen refuses strikes on the wrong side of SPX spot',()=>{
  const p=sp();assert(p.every(x=>x.shortStrike<6900));
  assert.equal(buildSpreads(demo.rows,{side:'P',width:10,spot:6830,now,expirationCode:'261218'}).some(x=>x.shortStrike>=6830),false);
  assert.equal(buildSpreads(demo.rows,{side:'C',width:10,spot:6900,now,expirationCode:'261218'}).every(x=>x.shortStrike>6900),true);
});

test('reference-only feeds and missing size cannot be called quote-model-eligible',()=>{
  const p=chooseDelta(sp(),10);
  assert.equal(eligibleAtQuote(p,demo.rows,{limitCredit:.2,quantity:1,now,afterTime:now-2000}).eligible,false);
  let rows=demo.rows.map(x=>({...x,feed:'opra'}));
  let result=eligibleAtQuote(p,rows,{limitCredit:.2,quantity:2,now,afterTime:now-2000});
  assert.equal(result.eligible,true);
  assert.match(result.reason,/unverified/);
  rows=rows.map(x=>({...x,bidSize:null}));
  assert.match(eligibleAtQuote(p,rows,{limitCredit:.2,quantity:1,now}).reason,/size/);
});

test('hypothetical ticket rejects invalid size, fees and credit',()=>{
  const p=chooseDelta(sp(),10);
  for(const opts of [{credit:-.2},{credit:0},{credit:10},{credit:1,quantity:31},
    {credit:1,quantity:0},{credit:1,feePerContractPerSide:-1}]){
    assert.equal(spreadRisk(p,opts),null);
  }
});

test('imported chain rejects wrong kind, duplicate rows and impossible source',()=>{
  assert.equal(normalizeWorkbenchFile(demo).rows.length,14);
  assert.throws(()=>normalizeWorkbenchFile({...demo,kind:'raw-secret-export'}));
  assert.throws(()=>normalizeWorkbenchFile({...demo,rows:[demo.rows[0],demo.rows[0]]}),/duplicated/);
  assert.throws(()=>normalizeWorkbenchFile({...demo,source:{feedRequested:'unknown'}}),/source/);
});

test('import refuses foreign providers and mismatched contract metadata',()=>{
  for(const edit of [
    d=>d.broker='schwab',d=>d.source.provider='Schwab',
    d=>d.rows[0].strike++,d=>d.rows[0].feed='opra',d=>d.rows[0].broker='schwab'
  ]){
    const d=structuredClone(demo);
    edit(d);
    assert.throws(()=>normalizeWorkbenchFile(d));
  }
});

test('skewed OPRA quotes are excluded from the board and fill model',()=>{
  const p=chooseDelta(sp(),10);
  const rows=demo.rows.map(x=>({...x,feed:'opra',time:x.time-(x.symbol===p.short?13000:0)}));
  assert.ok(!buildSpreads(rows,{side:'P',width:10,spot:6900,now}).some(x=>x.short===p.short));
  const result=eligibleAtQuote(p,rows,{limitCredit:.2,quantity:1,now});
  assert.equal(result.eligible,false);
  assert.match(result.reason,/unsynchronized/);
});
