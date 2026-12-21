import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
test('account check requires a click, wipes inputs and returns only a count',async()=>{
  const fields={}, calls=[];
  const el=id=>fields[id]??={value:''};
  let fail=false;
  const invoke=async name=>{
    calls.push(name);
    if(fail) throw 'https://127.0.0.1:8182/?code=fixture';
    return 2;
  };
  runInNewContext(readFileSync('ui/accounts.js','utf8'),{el,window:{__TAURI__:{core:{invoke}}}});
  assert.equal(calls.length,0);
  el('accountId').value='demo';el('accountSecret').value='fixture';
  await el('accountBegin').onclick();
  assert.equal(el('accountSecret').value,'');
  assert.equal(el('accountId').value,'');
  assert.equal(el('accountReturn').hidden,false);
  el('accountCallback').value='demo';
  await el('accountFinish').onclick();
  assert.equal(el('accountCallback').value,'');
  assert.match(el('accountStatus').textContent,/2 linked accounts/);
  await el('accountForget').onclick();
  assert.deepEqual(calls,['account_begin','account_finish','account_check','account_forget']);
  fail=true;
  await el('accountCheck').onclick();
  assert.doesNotMatch(el('accountStatus').textContent,/fixture/);
});

test('Live isolates account snapshots and ignores replies after leaving',async()=>{
  const fields={};
  const node=()=>({children:[],append(child){this.children.push(child);},
    replaceChildren(...items){this.children=items;this.textContent='';},setAttribute(){}});
  const el=id=>fields[id]??=node();
  const data={suffix:'4321',equity:1000,cash:null,power:450,asOf:'2026-12-16T16:30:00Z',
    positions:[{symbol:'XYZ',qty:-2,pnl:-5,value:-100}],complete:true,
    orders:['WORKING','FILLED','CANCELED'].map((status,i)=>({status,legs:'BUY 1 XYZ',entered:['2026-09-25T12:00:00Z','2026-12-15T10:00:00Z','2026-10-17T16:30:00Z'][i]}))};
  let calls=0,reply=()=>data;
  const invoke=async name=>{calls++;assert.equal(name,'account_dashboard');return reply();};
  const window={scrollTo(){},__TAURI__:{core:{invoke}}};
  runInNewContext(['portfolio','tabs'].map(n=>readFileSync('ui/'+n+'.js','utf8')).join('\n'),
    {el,window,document:{createElement:node}});
  assert.equal(calls,0);
  el('liveTab').onclick();
  await new Promise(setImmediate);
  assert.equal(el('shadow').hidden,true);
  assert.equal(el('brokerEquity').textContent,'$1,000.00');
  assert.equal(el('brokerCash').textContent,'—');
  assert.equal(el('brokerWorking').children[0].children.length,2);
  assert.equal(el('brokerHistory').children[0].children.length,3);
  assert.equal(window.liveRestartBlocked,true);
  for(const [positions,orders,blocked] of [[data.positions,[],true],[[],data.orders,true],[[],[],false]]){
    reply=()=>({...data,positions,orders});
    await el('brokerRefresh').onclick();
    assert.equal(window.liveRestartBlocked,blocked);
  }
  reply=()=>({...data,complete:false,positions:[],orders:[]});
  await el('brokerRefresh').onclick();
  assert.equal(el('orderWarning').hidden,false);
  let resolve;
  reply=()=>new Promise(r=>resolve=r);
  const pending=el('brokerRefresh').onclick();
  el('paperTab').onclick();
  resolve(data);
  await pending;
  assert.equal(el('brokerData').hidden,true);
  assert.equal(el('brokerEquity').textContent,'');
  assert.equal(el('shadow').hidden,false);
  assert.equal(window.liveRestartBlocked,true);
});

test('Live balance label identifies options buying power, not stock buying power',()=>{
  const html=readFileSync('ui/index.html','utf8');
  assert.match(html,/>Options buying power<strong id="brokerPower"/);
  assert.doesNotMatch(html,/>Buying power<strong id="brokerPower"/);
});
