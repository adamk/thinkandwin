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
  data.orders.find(o=>o.status==='FILLED').id='42';
  for(const [id,complete,clear] of [['41',true,false],['42',false,false],['42',true,true]]){
    const text='Order #'+id+' acknowledged · Fill unconfirmed';
    el('liveReceipt').textContent=text;
    reply=()=>({...data,complete});
    await el('brokerRefresh').onclick();
    assert.equal(el('liveReceipt').textContent,clear?'':text);
  }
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
  assert.match(html,/>Options buying power<\/span><strong id="brokerPower"/);
  assert.doesNotMatch(html,/>Buying power<strong id="brokerPower"/);
});

test('Live funding opt-in is explicit, bound to the snapshot and cleared on departure',async()=>{
  const fields={},el=id=>fields[id]??={replaceChildren(){this.textContent='';}};
  const data={suffix:'1234',equity:4000,power:null,powerSource:'unavailable',marginAccount:true,
    fundingAccount:'account-a',fundingId:'off',fallbackEnabled:false,positions:[],orders:[],complete:true,
    limits:{loss:500000,trades:3},daily:{pnl:0,trades:0,flat:true}};
  let invalidations=0,fail=false,accountFail=false;
  const calls=[];
  const invoke=async(cmd,args)=>{
    calls.push([cmd,args]);
    if(cmd==='account_dashboard'){
      if(accountFail)throw Error('429');
      return {...data};
    }
    if(fail)throw Error('Account changed');
    assert.equal(cmd,'set_live_funding');
    assert.equal(args.accountKey,'account-a');
    assert.equal(args.enabled,true);
    Object.assign(data,{fallbackEnabled:true,power:4000,powerSource:'nonMarginable',fundingId:'on'});
  };
  const window={__TAURI__:{core:{invoke}},invalidateReview(){invalidations++;},resetTicket(){this.ticketBudget=null;}};
  runInNewContext(['portfolio','limits'].map(n=>readFileSync('ui/'+n+'.js','utf8')).join('\n'),{window,el,dollars:String});
  const allow=el('allowNonMarginable'),save=el('saveFunding');
  await window.loadPortfolio();
  assert.equal(allow.checked,false);
  assert.equal(window.ticketBudget,null);
  assert.equal(el('brokerPower').textContent,'—');
  allow.checked=true;allow.onchange();
  assert.ok(invalidations>0);
  assert.equal(calls.length,1);
  await Promise.all([save.onclick(),save.onclick()]);
  assert.deepEqual(calls.map(c=>c[0]),['account_dashboard','set_live_funding','account_dashboard']);
  assert.equal(allow.checked,true);
  assert.equal(el('brokerPower').textContent,'$4,000.00');
  assert.match(el('brokerPowerSource').textContent,/Non-marginable/);
  assert.equal(window.ticketBudget.power,400000);
  Object.assign(data,{power:0,powerSource:'options'});
  await window.loadPortfolio();
  assert.equal(el('brokerPowerLabel').textContent,'Options buying power');
  assert.equal(el('brokerPowerSource').textContent,'');
  assert.equal(window.ticketBudget.power,0);
  fail=true;allow.checked=false;allow.onchange();await save.onclick();
  assert.equal(window.ticketBudget,null);
  assert.match(el('fundingStatus').textContent,/unverified/);
  const late=save.onclick;
  accountFail=true;await window.loadPortfolio();
  assert.equal(el('brokerData').hidden,true);
  assert.equal(allow.checked,false);
  assert.equal(window.ticketBudget,null);
  const n=calls.length;
  await late();assert.equal(calls.length,n);
});

test('a reference-only balance cannot size Live entries or hide zero options power',async()=>{
  const fields={},el=id=>fields[id]??={replaceChildren(){this.textContent='';}};
  const row={fundingAccount:'mock',marginAccount:true,suffix:'0000',fallbackEnabled:false,
    equity:4000,power:null,powerSource:'unavailable',nonMarginableReference:4000,
    limits:{loss:500000,trades:3},daily:{pnl:0,trades:0,flat:true},positions:[],orders:[],complete:true};
  const window={__TAURI__:{core:{invoke:async()=>({...row})}}};
  runInNewContext(['portfolio','limits'].map(n=>readFileSync('ui/'+n+'.js','utf8')).join('\n'),{window,el,dollars:String});
  await window.loadPortfolio();
  assert.match(el('brokerPowerSource').textContent,/Non-marginable \$4,000.00 · Reference only/);
  assert.equal(el('brokerPower').textContent,'—');
  assert.equal(window.ticketBudget,null);
  row.power=0;row.powerSource='options';
  await window.loadPortfolio();
  assert.equal(el('brokerPowerSource').textContent,'');
  assert.equal(window.ticketBudget.power,0);
  row.power=4000;row.entryRestricted=true;
  await window.loadPortfolio();
  assert.equal(window.ticketBudget,null);
});

test('Live available funds refresh independently and cannot change ticket funding',async()=>{
  const html=readFileSync('ui/index.html','utf8');
  const fields={},el=id=>fields[id]??={replaceChildren(){this.textContent='';}};
  const ids=['CurrentAvailable','ProjectedAvailable','CurrentNonMarginable','ProjectedNonMarginable'];
  const values=()=>ids.map(k=>el('broker'+k).textContent);
  for(const k of ids){
    const id='id="broker'+k+'"';
    assert.equal(html.split(id).length,2);
    assert.ok(html.indexOf(id)>html.indexOf('id="brokerData"'));
  }
  const data={suffix:'1234',equity:4000,power:null,powerSource:'unavailable',fundingId:'unchanged',
    positions:[],orders:[],complete:true,limits:{loss:500000,trades:3},daily:{pnl:0,trades:0,flat:true},
    referenceFunds:{current:{available:2000.25,nonMarginable:1500},projected:{available:0,nonMarginable:-75}}};
  let calls=0,fail=false,review,managed;
  const window={__TAURI__:{core:{invoke:async name=>{
    assert.equal(name,'account_dashboard');calls++;if(fail)throw Error();return data;
  }}},resetTicket(suffix,id){review=id;this.ticketBudget=null;},manageOrders(snapshot){managed=snapshot;}};
  runInNewContext(['portfolio','limits'].map(n=>readFileSync('ui/'+n+'.js','utf8')).join('\n'),{window,el,dollars:String});
  await window.loadPortfolio();
  assert.equal(calls,1);
  assert.deepEqual(values(),['$2,000.25','$0.00','$1,500.00','-$75.00']);
  assert.equal(window.ticketBudget,null);
  assert.equal(review,'unchanged');
  assert.ok(!('referenceFunds' in managed));
  Object.assign(data,{power:4000,powerSource:'options'});
  await window.loadPortfolio();
  assert.equal(window.ticketBudget.power,400000);
  data.referenceFunds={current:{available:null},projected:{available:90000,nonMarginable:'99'}};
  await window.loadPortfolio();
  assert.deepEqual(values(),['—','$90,000.00','—','—']);
  assert.equal(window.ticketBudget.power,400000);
  assert.equal(review,'unchanged');
  fail=true;
  await window.loadPortfolio();
  assert.deepEqual(values(),['—','—','—','—']);
  assert.equal(window.ticketBudget,null);
  assert.equal(calls,4);
});

test('standalone long labels require a complete broker refresh and preserve restart protection',async()=>{
  const fields={},node=()=>({children:[],append(child){this.children.push(child);},
    replaceChildren(...items){this.children=items;this.textContent='';},setAttribute(){}});
  const el=id=>fields[id]??=node(),symbol='SPXW  261216C07000000';
  const data={suffix:'1234',complete:true,asOf:'2026-12-16T16:30:00Z',
    positions:[{symbol,qty:1}],daily:{external:{orders:['77'],open:{[symbol]:1}}},
    orders:[{id:'77',legs:'BUY_TO_OPEN 1 '+symbol,status:'FILLED',entered:'2026-12-16T15:00:00Z'}]};
  const window={__TAURI__:{core:{invoke:async cmd=>{assert.equal(cmd,'account_dashboard');return data;}}}};
  runInNewContext(readFileSync('ui/portfolio.js','utf8'),{el,window,document:{createElement:node}});
  const first=id=>el(id).children[0].children[1].children[0].textContent;
  await window.loadPortfolio();
  assert.equal(window.liveRestartBlocked,true);
  assert.match(first('brokerPositions'),/External long/);
  assert.match(first('brokerHistory'),/External long/);
  data.complete=false;
  await window.loadPortfolio();
  assert.equal(window.liveRestartBlocked,true);
  assert.equal(first('brokerPositions'),symbol);
  assert.equal(first('brokerHistory'),data.orders[0].legs);
});
