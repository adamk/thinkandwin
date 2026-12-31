// Offline feasibility only. No provider, webview, IPC, files or real journal.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaperDesk, PAPER_KEY} from '../ui/alpaca/paper.mjs';
import {parseSpxwSymbol, synchronizedPair} from '../ui/alpaca/market.mjs';
import {buildSpreads} from '../ui/alpaca/workbench.mjs';

const start=Date.parse('2026-12-18T15:00:00Z');
function fixture(side,step=0){
  const received=start+10000*step;
  const direction=side==='P'?-1:1;
  return {received,spot:6900,date:'2026-12-18',quotes:[0,1].map(i=>{
    const strike=6900+direction*(40+i*10);
    return {symbol:'SPXW  261218'+side+String(strike*1000).padStart(8,'0'),
      side,strike,time:received-100,bid:i?.4:.95,ask:i?.45:1,
      bidSize:2,askSize:2,delta:direction*(i?.06:.1)};
  })};
}

// Only the generated two-leg fixtures above are converted. Never relabel
// received provider quotes as OPRA or synthetic in a production route.
function frame(side,step,mutate=()=>{}){
  const {quotes,received,spot,date}=fixture(side,step);
  mutate(quotes);
  const rows=quotes.map(q=>{
    if(!/^SPXW  \d{6}[PC]\d{8}$/.test(q.symbol)) throw Error('symbol');
    const c=parseSpxwSymbol(q.symbol.replace('  ',''));
    if(!c || c.expirationCode!=='261218'||c.strike!==q.strike||c.side!==q.side||
       q.side!==side||q.feed||q.broker)throw Error('identity');
    if(!Number.isFinite(q.time)||received-q.time>=5000||q.time>received||
       ![q.ask,q.bid].every(Number.isFinite)||q.bid<=0||q.ask<q.bid||
       ![q.bidSize,q.askSize].every(n=>Number.isSafeInteger(n)&&n>0))throw Error('quote');
    const {bid,ask,bidSize,askSize,time,delta}=q;
    return {...c,bid,ask,bidSize,askSize,time,delta,feed:'synthetic'};
  });
  if(!synchronizedPair(...rows,received)||rows[0].symbol===rows[1].symbol)throw Error('pair');
  return {kind:'thinkandwin-Alpaca-readonly-v1',capturedAt:new Date(received).toISOString(),
    spot,date,expirationCode:'261218',rows,source:{provider:'Offline fixture',feedRequested:'synthetic'}};
}

for(const side of ['P','C'])test('Schwab-format synthetic '+side+' vertical uses only an isolated simulator',()=>{
  const key='test-only.local-paper';
  const memory=new Map();
  const open=()=>createPaperDesk({
    getItem(k){assert.equal(k,key);return memory.get(k);},
    setItem(k,v){assert.equal(k,key);memory.set(k,v);}
  },{key});
  const desk=open(),data=frame(side,0);
  const [spread]=buildSpreads(data.rows,{side,width:10,spot:data.spot,now:start});
  desk.submitEntry({data,spread,qty:1,limitCredit:.5,take:60,stop:2,fee:.5,perTradeCap:1200,dailyLoss:1200,dailyEntries:3});
  desk.observe(data);
  assert.equal(desk.snapshot().position,null);
  const resumed=open();
  const later=frame(side,1);
  resumed.observe(later);
  assert.equal(resumed.snapshot().position.source,'synthetic');
  resumed.queueExit({data:later,limitDebit:.65});
  resumed.observe(later);
  assert.ok(resumed.snapshot().working);
  resumed.observe(frame(side,2));
  assert.equal(resumed.snapshot().position,null);
  assert.equal(resumed.snapshot().balance,9988);
  assert.equal(memory.has(PAPER_KEY),false);
});

test('synthetic quote boundary rejects mismatches and unsafe pairs',()=>{
  for(const patch of [{time:start-5000},{time:start+1},{time:start-1601},{side:'C'},
    {symbol:'SPXW  261219P06860000'},{strike:6905},{bid:2},{bidSize:0},
    {askSize:null},{feed:'opra'},{broker:'alpaca'}]){
    assert.throws(()=>frame('P',0,rows=>Object.assign(rows[0],patch)));
  }
  assert.doesNotThrow(()=>frame('P',0,rows=>{rows[0].time=start-1600;}));
});
