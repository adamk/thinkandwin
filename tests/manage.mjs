import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
test('exit and cancellation confirmations are separate, reset on edit, and submit once',async()=>{
  let monitor={armed:false,message:""};
  const fields={},calls=[];
  class Element {
    constructor(tag,value){this.tag=tag;this.children=[];this.value=value??'';}
    append(...items){
      this.children.push(...items);
      for(const item of items)item.parentElement=this;
      if(this.tag==='select'&&this.children.length===1)this.value=items[0].value;
    }
    replaceChildren(){this.children=[];}
  }
  const el=id=>fields[id]??=new Element('div');
  const invoke=async(name,args)=>{
    if(name==='monitor_status')return monitor;
    calls.push([name,args]);return 'Confirmed';
  };
  const window={__TAURI__:{core:{invoke}},loadPortfolio:async()=>{}};
  runInNewContext(readFileSync('ui/costs.js','utf8')+'\n'+readFileSync('ui/manage.js','utf8'),{el,window,document:{createElement:t=>new Element(t)},Option:Element,setTimeout(){},clearTimeout(){},dollars:String});
  const order={id:'1001',legs:'SELL_TO_OPEN 1 XYZ',kind:'LIMIT',status:'WORKING'};
  const fill={short:'short',long:'long',credit:70,width:2000};
  window.manageOrders({management:{cancel:[order],fill},suffix:'1234',positions:[{},{}]});
  const [box]=el('exitPanel').children;
  const [,,grid,summary,label,arm]=box.children;
  assert.match(summary.textContent,/0.35.*1.40/);
  const [code]=label.children;
  code.checked=true;code.oninput();
  assert.equal(arm.disabled,false);
  const mode=grid.children[2].children[0];mode.value='1';mode.onchange();
  const cap=grid.children[3].children[0];
  cap.value='1.50';cap.oninput();
  assert.equal(arm.disabled,true);
  await arm.onclick();assert.equal(calls.length,0);
  code.checked=true;code.oninput();
  await Promise.all([arm.onclick(),arm.onclick()]);
  assert.equal(calls.length,1);assert.equal(calls[0][0],'arm_live');assert.equal(calls[0][1].cap,150);
  const [,,cancelLabel,cancel]=el('cancelPanel').children[0].children;
  const [confirm]=cancelLabel.children;
  confirm.checked=false;confirm.oninput();await cancel.onclick();
  assert.equal(calls.length,1);
  confirm.checked=true;confirm.oninput();await Promise.all([cancel.onclick(),cancel.onclick()]);
  assert.equal(calls.length,2);assert.equal(calls[1][0],'cancel_live');
  monitor={armed:true,key:'old',rules:{id:'42',take:60,multiple:20,cap:140}};
  fill.id='42';
  await window.syncMonitor();
  const editor=el('exitPanel').children[0];
  assert.equal(editor.open,true);
  const [,,controls,,prompt,update]=editor.children;
  const target=controls.children[0].children[0];
  assert.equal(target.value,'60');
  fill.day='261224';
  target.value='100';target.onchange();
  const time=controls.children[4].children[0],limit=controls.children[5].children[0];
  assert.equal(time.value,'20');
  assert.equal(limit.value,'');
  assert.equal(limit.placeholder,'Auto');
  assert.match(editor.children[3].textContent,/12:40 PM ET.*Auto limit.*19[.]95.*Stop/);
  const approval=prompt.children[0];
  approval.checked=true;approval.oninput();
  assert.equal(update.disabled,false);
  await update.onclick();
  const [cmd,params]=calls.pop();
  assert.equal(cmd,'arm_live');
  assert.equal(params.confirmation,'UPDATE 1234');
  assert.deepEqual({...params.schedule},{day:'261224',minutes:20,cap:1995});
  assert.equal(params.cap,140,'protective stop keeps its own limit');
  approval.checked=true;approval.oninput();
  limit.value='1.25';limit.oninput();
  assert.equal(update.disabled,true);
  assert.match(editor.children[3].textContent,/12:40 PM ET.*1.25.*Stop/);
  time.value='0';time.onchange();
  assert.match(editor.children[3].textContent,/Hold through expiration/);
  target.value='75';target.onchange();
  const input=prompt.children[0];
  input.checked=true;input.oninput();await update.onclick();
  assert.equal(calls.pop()[1].take,75);
  window.manageOrders();assert.equal(el('cancelPanel').children.length,0);
  confirm.checked=true;confirm.oninput();await cancel.onclick();
  assert.equal(calls.length,2,'detached confirmation must not cancel an order');
});
const shortSymbol='SPXW  261230P07370000',longSymbol='SPXW  261230P07360000';
function workingVertical(){
  return {id:'101',editable:true,status:'WORKING',kind:'NET_CREDIT',price:'0.7',remaining:'4',
    legs:'SELL_TO_OPEN 4 '+shortSymbol+' · BUY_TO_OPEN 4 '+longSymbol};
}
function editor(el){
  const box=el('cancelPanel').children[1];
  const [,,refresh,quote,,row,total,prompt,review,summary,send]=box.children;
  const [minus10,minus,price,plus,plus10]=row.children;
  return {box,refresh,quote,minus10,minus,price,plus,plus10,total,prompt,review,summary,send};
}
test('replace limit is limited to tracked working orders and binds confirmation to the price',async()=>{
  const nodes={},calls=[];
  const node=()=>({children:[],append(...v){this.children.push(...v);},replaceChildren(){this.children=[];}});
  const el=id=>nodes[id]??=node();
  const invoke=async(cmd,args)=>{
    if(cmd==='monitor_status')return {armed:false,busy:false};
    calls.push({cmd,args});return 'Acknowledged';
  };
  const window={__TAURI__:{core:{invoke}},loadPortfolio:async()=>{}};
  runInNewContext(readFileSync('ui/costs.js','utf8')+'\n'+readFileSync('ui/manage.js','utf8'),{el,window,document:{createElement:node},setTimeout(){},clearTimeout(){}});
  const order=workingVertical();
  const data={suffix:'1234',replacementId:'bound',replacementExpires:Date.now()+15000,complete:true,positions:[],management:{tracked:'99',cancel:[order]}};
  window.manageOrders(data);
  assert.equal(el('cancelPanel').children.length,1);
  data.management.tracked='101';window.manageOrders(data);
  const {box,price,review,send,total,summary,minus,plus}=editor(el);
  box.open=true;
  assert.equal(price.value,'0.70');assert.equal(review.disabled,true);
  minus.onclick();assert.equal(price.value,'0.65');assert.match(total.textContent,/\$260.00/);
  plus.onclick();assert.equal(price.value,'0.70');
  for(const invalid of ['','0','-1','0.66','0.6501','10','15']){
    price.value=invalid;price.oninput();review.onclick();await send.onclick();
    assert.equal(send.disabled,true);
  }
  price.value='0.65';price.oninput();await send.onclick();
  review.onclick();assert.equal(send.disabled,false);
  assert.match(summary.textContent,/1234.*101.*4 ×.*0.70 → 0.65/);
  price.value='0.60';await send.onclick();assert.equal(send.disabled,true);
  price.value='0.65';price.oninput();review.onclick();minus.onclick();
  assert.equal(send.disabled,true);plus.onclick();review.onclick();
  assert.equal(calls.length,0);
  await Promise.all([send.onclick(),send.onclick()]);
  assert.equal(calls.length,1);assert.equal(calls[0].cmd,'replace_live');
  assert.equal(calls[0].args.confirmation,'REPLACE 101 0.65');
  assert.equal(calls[0].args.limit,65);assert.equal(calls[0].args.replacementId,'bound');
  order.status='PARTIALLY_FILLED';window.manageOrders(data);
  assert.equal(el('cancelPanel').children.length,1);
});
test('startup requests recovery once and does not send a broker write',async()=>{
  const nodes={},calls=[];
  const el=id=>nodes[id]??={};
  const window={__TAURI__:{core:{invoke:async name=>{
    calls.push(name);
    if(name==='monitor_status')return {message:'Restored',armed:true,key:'plan'};
  }}}};
  runInNewContext(readFileSync('ui/costs.js','utf8')+'\n'+readFileSync('ui/manage.js','utf8'),{el,window,document:{addEventListener(){}},clearTimeout(){},setTimeout(){}});
  await new Promise(setImmediate);
  assert.deepEqual(calls,['restore_orders','monitor_status']);
  assert.equal(el('exitState').textContent,'Restored');
  assert.equal(el('disarmLive').hidden,false);
  const main=readFileSync('src-tauri/src/main.rs','utf8');
  for(const cmd of ['restore_orders','replace_live'])assert.ok(main.includes('auth::manage::recovery::'+cmd));
});

test('opening replacements use a single dashboard authorization, independent of quote age',async()=>{
  const nodes={},calls=[];
  let now=1750000000000;
  const node=()=>({children:[],append(...v){this.children.push(...v);},replaceChildren(){this.children=[];}});
  const el=id=>nodes[id]??=node();
  const window={__TAURI__:{core:{invoke:async(cmd,args)=>{
    if(cmd==='monitor_status')return {};
    calls.push({cmd,args});
  }}},loadPortfolio:async()=>{}};
  runInNewContext(readFileSync('ui/costs.js','utf8')+'\n'+readFileSync('ui/manage.js','utf8'),
    {el,window,document:{createElement:node},Date:class extends Date{static now(){return now;}},setTimeout(){},clearTimeout(){}});
  const order=workingVertical();
  const data={suffix:'1234',fundingId:'ordinary',replacementId:'original',replacementExpires:now+15000,
    complete:true,positions:[],management:{tracked:'101',cancel:[order]}};
  function edit(row){
    window.manageOrders(row);
    const {box,price,prompt,review,send}=editor(el);box.open=true;
    price.value='0.65';price.oninput();
    review.onclick();
    return {prompt,send};
  }
  const first=edit(data);
  now+=14999;
  assert.equal(first.send.disabled,false);
  now++;
  await first.send.onclick();
  assert.equal(calls.length,0);
  assert.match(first.prompt.textContent,/refresh/i);
  now+=1000;
  assert.equal(edit(data).send.disabled,true);
  const fresh=edit({...data,replacementId:'new',replacementExpires:now+15000});
  assert.equal(fresh.send.disabled,false);
  await first.send.onclick();assert.equal(calls.length,0);
  await fresh.send.onclick();
  assert.equal(calls[0].args.replacementId,'new');
  assert.equal(edit({...data,replacementId:null,replacementExpires:now+5000}).send.disabled,true);
  order.kind='NET_DEBIT';order.legs='SELL_TO_CLOSE 4 '+longSymbol+' · BUY_TO_CLOSE 4 '+shortSymbol;
  const close=edit({...data,replacementId:null});
  assert.equal(close.send.disabled,false);
  await close.send.onclick();
  assert.equal(calls[1].args.replacementId,null);
});

function desk(){
  let now=Date.parse('2026-12-30T15:00:00Z');
  const nodes={},calls=[],timers=[];
  const node=()=>({children:[],append(...v){this.children.push(...v);},replaceChildren(){this.children=[];}});
  const el=id=>nodes[id]??=node();
  const order=workingVertical();order.price='1.45';
  const data={suffix:'5551',fundingAccount:'first',replacementId:'a',replacementExpires:now+15000,
    complete:true,positions:[],management:{tracked:order.id,cancel:[order]}};
  const quotes=[shortSymbol,longSymbol].map((symbol,i)=>({symbol,side:'P',strike:7370-i*10,
    time:now,bid:i?0.50:1.90,ask:i?0.55:2}));
  const window={__TAURI__:{core:{invoke:async(cmd,args)=>{
    if(cmd==='monitor_status')return {};
    calls.push({cmd,args});
    if(cmd==='monitor_pair')return {date:'2026-12-30',quotes};
  }}},loadPortfolio:async()=>{}};
  runInNewContext(['book','costs','manage'].map(name=>readFileSync('ui/'+name+'.js','utf8')).join('\n'),
    {el,window,document:{createElement:node},Date:class extends Date{static now(){return now;}},
      setTimeout(fn,ms){timers.push({fn,ms});},clearTimeout(){}});
  window.manageOrders(data);
  const e=editor(el);e.box.open=true;
  return {window,el,calls,timers,quotes,data,e,advance:ms=>now+=ms};
}

test('reference pair shows exact spread prices, expires, and never authorizes a replacement',async()=>{
  const {calls,timers,e}=desk();
  await e.box.ontoggle();
  assert.equal(calls.length,1);
  assert.equal(calls[0].cmd,'monitor_pair');
  assert.equal(calls[0].args.short,shortSymbol);
  assert.equal(calls[0].args.long,longSymbol);
  assert.match(e.quote.textContent,/bid 1.35 · Mid 1.425 · Ask 1.50/);
  assert.match(e.total.textContent,/\$580\.00/);
  timers.find(t=>t.ms===5000).fn();
  assert.match(e.quote.textContent,/stale/);
  assert.equal(e.send.disabled,true);
});

test('stale, skewed, or wrong-contract quotes have no displayed price',async()=>{
  for(const change of [q=>q[0].time-=1501,q=>q.forEach(r=>r.time-=5000),q=>q[1].symbol=shortSymbol]){
    const {e,quotes}=desk();change(quotes);
    await e.box.ontoggle();assert.match(e.quote.textContent,/unavailable/);
  }
});

test('inline refresh retains a draft only on the identical account and working order',async()=>{
  for(const action of ['same','changed','account','filled','incomplete']){
    const {e,window,el,calls,data,advance}=desk();
    e.minus.onclick();e.review.onclick();advance(15000);
    const next=structuredClone(data);next.replacementId='b';next.replacementExpires+=15000;
    if(action==='changed')next.management.cancel[0].price='1.55';
    if(action==='account')next.fundingAccount='other';
    if(action==='filled')next.management.cancel=[];
    if(action==='incomplete')next.complete=false;
    window.loadPortfolio=async({replacement}={})=>{
      window.manageOrders();window.manageOrders(next,replacement);
    };
    await e.refresh.onclick();await e.send.onclick();assert.equal(calls.length,0);
    if(action==='filled'||action==='incomplete'){
      assert.ok(el('cancelPanel').children.length<2);continue;
    }
    const fresh=editor(el);
    assert.equal(!!fresh.box.open,action==='same');
    assert.equal(fresh.send.disabled,true);
    assert.equal(fresh.price.value,action==='same'?'1.40':action==='changed'?'1.55':'1.45');
    if(action==='same'){
      fresh.review.onclick();await fresh.send.onclick();
      assert.equal(calls.length,1);assert.equal(calls[0].args.replacementId,'b');
    }
  }
});

test('closing the editor, re-rendering, losing disclosure or leaving Live invalidates review',async()=>{
  for(const action of ['close','render','disclosure','tab','mutated']){
    const {data,window,el,calls,e}=desk();
    e.minus.onclick();e.review.onclick();
    if(action==='close'){e.box.open=false;await e.box.ontoggle();e.box.open=true;}
    if(action==='render')window.manageOrders(data);
    if(action==='disclosure'){el('liveTicket').hidden=true;el('riskSummaryText').focus=()=>{};}
    if(action==='tab')el('portfolio').hidden=true;
    if(action==='mutated')data.management.cancel[0].status='FILLED';
    await e.send.onclick();assert.equal(calls.length,0);
  }
});

test('inline recheck uses the account dashboard and cannot send after a failed refresh',async()=>{
  const {e,window,el,data,advance}=desk();
  const calls=[];
  const next={...data,orders:[],replacementId:'renewed',asOf:'2026-12-30T15:00:16Z',replacementExpires:data.replacementExpires+16000};
  window.__TAURI__.core.invoke=async command=>{
    calls.push(command);
    if(calls.length>1)throw Error('offline');
    return next;
  };
  runInNewContext(readFileSync('ui/portfolio.js','utf8'),{window,el});
  e.minus.onclick();advance(16000);
  await e.refresh.onclick();
  const fresh=editor(el);
  assert.equal(fresh.price.value,'1.40');
  assert.equal(fresh.box.open,true);
  assert.equal(fresh.send.disabled,true);
  fresh.review.onclick();
  assert.equal(fresh.send.disabled,false);
  await fresh.refresh.onclick();
  await fresh.send.onclick();
  assert.deepEqual(calls,['account_dashboard','account_dashboard']);
  assert.match(el('brokerStatus').textContent,/unavailable/);
  assert.equal(el('cancelPanel').children.length,0);
});

test('ten-cent edits show the total difference and cancel confirmation without submitting',async()=>{
  const {e,calls}=desk();
  e.minus10.onclick();
  assert.equal(e.price.value,'1.35');
  assert.match(e.total.textContent,/\$40.00 less credit/);
  e.review.onclick();assert.equal(e.send.disabled,false);
  e.plus10.onclick();await e.send.onclick();
  assert.equal(e.price.value,'1.45');assert.equal(calls.length,0);
  e.price.value='0.10';e.price.oninput();e.minus10.onclick();
  assert.equal(e.price.value,'0.10');
  e.price.value='9.90';e.price.oninput();e.plus10.onclick();
  assert.equal(e.price.value,'9.90');
});

test('replacement quote polling never walks the draft and stops when closed',async()=>{
  const {window,el,data,timers,calls,advance,quotes}=desk();
  data.orders=[{id:'101',entered:'2026-12-30T14:58:57Z'}];
  window.manageOrders(data);
  const e=editor(el);e.box.open=true;await e.box.ontoggle();
  assert.match(e.box.children.at(-1).textContent,/1m 3s/);
  e.minus10.onclick();advance(5000);
  quotes.forEach(q=>q.time+=5000);
  await timers.at(-1).fn();
  assert.equal(calls.length,2);
  assert.ok(calls.every(c=>c.cmd==='monitor_pair'));
  assert.equal(e.price.value,'1.35');assert.equal(e.send.disabled,true);
  e.box.open=false;await e.box.ontoggle();await timers.at(-1).fn();
  assert.equal(calls.length,2);
});

test('reconcile targets one canceled entry, ignores stale UI and never invokes a broker write',async()=>{
  const {window,el,data,calls}=desk();
  const item={id:'101',slot:2,verifiable:true};
  data.management={cancel:[],pending:[item],tracked:item.id};
  data.orders=[{id:item.id,status:'CANCELED',filled:0}];
  const draw=()=>{
    window.manageOrders(data);
    return el('reconcilePanel').children[0]?.children.at(-1);
  };
  const old=draw();data.positions=[{}];assert.equal(draw().disabled,true);
  data.positions=[];data.complete=false;assert.equal(draw().disabled,true);
  data.complete=true;data.orders[0].filled=1;assert.equal(draw(),undefined);
  data.orders[0].filled=0;item.verifiable=false;assert.equal(draw(),undefined);
  item.verifiable=true;data.orders[0].status='WORKING';assert.equal(draw(),undefined);
  data.orders[0].status='CANCELED';const button=draw();
  await old.onclick();assert.equal(calls.length,0);
  let refreshed=0;window.loadPortfolio=async()=>{refreshed++;};
  await Promise.all([button.onclick(),button.onclick()]);
  assert.deepEqual(calls.map(c=>c.cmd),['verify_cancellation']);
  assert.deepEqual({...calls[0].args},{index:2,id:'101',suffix:'5551'});
  assert.equal(refreshed,1);
});

test('failed cancellation verification preserves restart guard and reports broker disagreement',async()=>{
  const {window,el,data}=desk();
  const item={id:'101',slot:1,verifiable:true};
  data.management={cancel:[],pending:[item],tracked:item.id};
  data.orders=[{id:item.id,status:'CANCELED',filled:0}];
  window.liveRestartBlocked=true;
  window.__TAURI__.core.invoke=async name=>{
    if(name==='monitor_status')return {};
    assert.equal(name,'verify_cancellation');
    throw 'Entry remains locked.';
  };
  window.manageOrders(data);
  await el('reconcilePanel').children[0].children.at(-1).onclick();
  assert.equal(el('liveReceipt').textContent,'Entry remains locked.');
  assert.equal(window.liveRestartBlocked,true);
  assert.equal(data.management.tracked,'101');
});
