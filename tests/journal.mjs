import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import journal from '../ui/journal.js';
const {journalDelta,journalRanks,journalEntry,journalText}=journal;
const legs=[5000,5010].map((k,i)=>({symbol:'SPXW  270105C0'+k+'000',short:i===0,
  greeks:{time:9000,delta:i?0.08:0.13,iv:15,gamma:0.01}}));
const ctx={at:10000,legs,chain:{time:9800,spot:4980,straddle:16}};
function events(context=ctx,kind='Opening',price=1,qty=2){
  return [{id:'local',data:{event:'dispatch',kind,context,submitted:{wall:9000},market:{bid:0.95,ask:1.05}}},
    {at:{wall:11000},data:{event:'state',status:'FILLED',filled:qty,complete:true,price,context:{...context,group:'abc12345'}}}];
}
test('observed position delta requires a fresh synchronized pair',()=>{
  assert.equal(journalDelta(ctx),-0.05);
  assert.equal(journalDelta({...ctx,at:14000}),null);
  assert.equal(journalDelta({...ctx,at:8000}),null);
  for(const greeks of [null,{time:7000,delta:0.2},{time:9000,delta:null}]){
    assert.equal(journalDelta({...ctx,legs:[legs[0],{greeks}]}),null);
  }
  const row=journalEntry(events(),1.20);
  assert.equal(row.gross,null);
  assert.equal(row.group,'abc12345');
  assert.match(journalText(row),/1.25 × straddle EM/);
  assert.match(journalText(row),/-10.00/);
});
test('legacy, pending and unfilled events cannot imply a trade',()=>{
  assert.equal(journalEntry(events(null)),null);
  const x=events();
  x[1].data.complete=false;
  assert.equal(journalEntry(x),null);
  x[1].data.complete=true;x[1].data.filled=0;
  assert.equal(journalEntry(x),null);
});
test('partial close uses original weighted credit and executed quantity only',()=>{
  const x=events({...ctx,basis:1.125,remaining:4,marks:{best:125,worst:-22,samples:4}},'Manual close',0.5);
  x[1].data.status='CANCELED';
  const row=journalEntry(x,1.20);
  assert.equal(row.gross,125);
  assert.equal(row.estimatedNet,115.4);
  assert.equal(row.net,null);
  assert.doesNotMatch(journalText(row),/Best/);
  assert.equal(journalEntry(x,1.20,7).net,118);
  x[1].data.price=null;
  assert.equal(journalEntry(x,1.20,0).net,null);
});
test('reverse condor close reverses direction and accounts for eight contract sides',()=>{
  const x=events({...ctx,basis:1,remaining:2,legs:[...legs,...legs],reverse:true,
    marks:{best:125,worst:-22,samples:4}},'Automated exit RIC',1.50);
  const row=journalEntry(x,1.20);
  assert.equal(row.gross,100);
  assert.equal(row.estimatedNet,80.8);
  assert.match(journalText(row),/Best \$125.00/);
});
test('ranks use exact legs and exclude failed history and shortened sessions',()=>{
  const frame={day:'270105',close:960,byWidth:{10:{C10:{short:5000,long:5010,credit:50}},20:{}}};
  const histories=new Map([[10,{rows:[]}],[20,{failure:true}]]);
  const bench={widths:[10,20],deltas:[10],rating:()=>({rank:88,source:'ThetaData',n:38})};
  assert.deepEqual(journalRanks(frame,histories,null,bench),[{symbols:legs.map(l=>l.symbol),delta:10,rank:88,count:38,sampled:true}]);
  frame.close=780;
  assert.deepEqual(journalRanks(frame,histories,null,bench),[]);
});
test('journal panel reads only the local snapshot, renders safely and reconciles fees',async()=>{
  const item=()=>({style:{},append(...kids){this.kids=(this.kids||[]).concat(kids)},replaceChildren(...kids){this.kids=kids}});
  const el={tradeJournal:{open:true},journalOutput:item(),journalRefresh:item(),journalFee:{valueAsNumber:1.2}};
  const calls=[],storage=new Map();
  const invoke=async name=>{calls.push(name);return {records:[events({...ctx,basis:2,remaining:2},'Manual close')]}};
  runInNewContext(readFileSync('ui/journal.js','utf8'),{document:{getElementById:id=>el[id],createElement:item},
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},window:{__TAURI__:{core:{invoke}}}});
  await el.tradeJournal.ontoggle();
  const [,body,label]=el.journalOutput.kids[0].kids;
  const amount=label.kids[0];
  Object.assign(amount,{value:'7',valueAsNumber:7,checkValidity:()=>true});
  amount.onchange();
  assert.match(body.textContent,/Net P&L \$193.00/);
  assert.deepEqual(calls,['execution_snapshot']);
});
