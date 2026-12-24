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
  code.value='ARM 1234';code.oninput();
  assert.equal(arm.disabled,false);
  const mode=grid.children[2].children[0];mode.value='1';mode.onchange();
  const cap=grid.children[3].children[0];
  cap.value='1.50';cap.oninput();
  assert.equal(arm.disabled,true);
  await arm.onclick();assert.equal(calls.length,0);
  code.value='ARM 1234';code.oninput();
  await Promise.all([arm.onclick(),arm.onclick()]);
  assert.equal(calls.length,1);assert.equal(calls[0][0],'arm_live');assert.equal(calls[0][1].cap,150);
  const [,,cancelLabel,cancel]=el('cancelPanel').children[0].children;
  const [confirm]=cancelLabel.children;
  confirm.value='CANCEL 999';confirm.oninput();await cancel.onclick();
  assert.equal(calls.length,1);
  confirm.value='CANCEL 1001';confirm.oninput();await Promise.all([cancel.onclick(),cancel.onclick()]);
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
  approval.value='UPDATE 1234';approval.oninput();
  assert.equal(update.disabled,false);
  await update.onclick();
  const [cmd,params]=calls.pop();
  assert.equal(cmd,'arm_live');
  assert.equal(params.confirmation,'UPDATE 1234');
  assert.deepEqual({...params.schedule},{day:'261224',minutes:20,cap:1995});
  assert.equal(params.cap,140,'protective stop keeps its own limit');
  approval.value='UPDATE 1234';approval.oninput();
  limit.value='1.25';limit.oninput();
  assert.equal(update.disabled,true);
  assert.match(editor.children[3].textContent,/12:40 PM ET.*1.25.*Stop/);
  time.value='0';time.onchange();
  assert.match(editor.children[3].textContent,/Hold through expiration/);
  target.value='75';target.onchange();
  const input=prompt.children[0];
  input.value='UPDATE 1234';input.oninput();await update.onclick();
  assert.equal(calls.pop()[1].take,75);
  window.manageOrders();assert.equal(el('cancelPanel').children.length,0);
  confirm.value='CANCEL 1001';confirm.oninput();await cancel.onclick();
  assert.equal(calls.length,2,'detached confirmation must not cancel an order');
});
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
  const order={id:'101',editable:true,status:'WORKING',kind:'NET_CREDIT',price:'0.7',legs:'mock'};
  const data={suffix:'1234',replacementId:'bound',replacementExpires:Date.now()+15000,complete:true,positions:[],management:{tracked:'99',cancel:[order]}};
  window.manageOrders(data);
  assert.equal(el('cancelPanel').children.length,1);
  data.management.tracked='101';window.manageOrders(data);
  const [,,,price,,code,send]=el('cancelPanel').children[1].children;
  price.value='0.66';price.oninput();
  code.value='REPLACE 101 0.66';code.oninput();assert.equal(send.disabled,true);
  price.value='0.65';price.oninput();assert.equal(code.value,'');
  code.value='REPLACE 101 0.65';code.oninput();assert.equal(send.disabled,false);
  await Promise.all([send.onclick(),send.onclick()]);
  assert.equal(calls.length,1);assert.equal(calls[0].cmd,'replace_live');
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
  const order={id:'101',editable:true,status:'WORKING',kind:'NET_CREDIT',price:'0.7',legs:'mock'};
  const data={suffix:'1234',fundingId:'ordinary',replacementId:'original',replacementExpires:now+15000,
    complete:true,positions:[],management:{tracked:'101',cancel:[order]}};
  function edit(row){
    window.manageOrders(row);
    const [,,,price,prompt,code,send]=el('cancelPanel').children[1].children;
    price.value='0.65';price.oninput();
    code.value='REPLACE 101 0.65';code.oninput();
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
  order.kind='NET_DEBIT';
  const close=edit({...data,replacementId:null});
  assert.equal(close.send.disabled,false);
  await close.send.onclick();
  assert.equal(calls[1].args.replacementId,null);
});
