import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read=k=>readFileSync('ui/'+k+'.js','utf8');
const ctx={};
runInNewContext([read('book'),read('costs'),read('simulated'),read('shadow').split('(() => {')[0]].join('\n'),ctx);
const date='2026-12-23';
const position=(f={})=>({date,qty:2,phase:'Open',short:'A',long:'B',filled:2,closed:0,
  gross:18000,paid:0,slip:100,fee:65,entryFees:260,take:0,width:100000,...f});
const ticket=(f={})=>position({qty:1,filled:0,phase:'Working',gross:0,slip:0,entryFees:0,limit:8500,
  feeReserve:260,cap:500000,parity:true,dayLoss:500000,dayTrades:5,...f});

test('separate positions reserve open risk and count daily entries across partial closes',()=>{
  const book={day:{date,trades:1,pnl:-1000}};
  const x=ctx.paperExposure(book,date,[position(),position({short:'C',long:'D',closed:1,paid:14000})]);
  assert.equal(x.trades,3);assert.equal(x.realized,-6000);
  assert.equal(x.reserve,273000);assert.equal(x.pnl,-279000);
  assert.equal(x.closed,-5260);
  assert.throws(()=>ctx.paperEntryGuard(ticket({dayLoss:370759}),x),/remaining/);
  ctx.paperEntryGuard(ticket({dayLoss:370760}),x);
  assert.throws(()=>ctx.paperEntryGuard(ticket({dayTrades:3}),x),/entry limit/i);
  assert.equal(ctx.paperExposure({day:{date,trades:1,pnl:99999}},date,[position()]).pnl,-182000);
});

test('identical scale-ins aggregate actual fills while unfilled or repeated checks cannot count twice',()=>{
  const p=position({quoteLog:[{action:'Entry'}]});
  const o=ticket({qty:2});
  assert.equal(ctx.paperAddition(o,[p]),p);
  const result=ctx.paperIncrease(o,p);
  assert.equal(result.qty,4);assert.equal(result.filled,2);assert.equal(result.entryFees,260);
  assert.equal(result.quoteLog.length,1);
  ctx.countAddition(result);assert.equal(result.entries,1);
  result.gross+=8600; result.filled++;
  ctx.countAddition(result);ctx.countAddition(result);assert.equal(result.entries,2);
  assert.equal(ctx.paperEntriesUsed(null,result,date),2);
  assert.equal(ctx.paperDay(null,{...result,closed:3,paid:10000}).trades,2);
  assert.equal(ctx.paperDay(null,{...result,closed:3,paid:10000}).pnl,16600);
  assert.equal(p.gross,18000);
});

test('overlap, working orders, size, existing exits and combined cap block only invalid additions',()=>{
  const p=position(),o=ticket();
  assert.equal(ctx.paperAddition(ticket({short:'D',long:'C'}),[position({take:60})]),null);
  assert.throws(()=>ctx.paperAddition(ticket({long:'C'}),[p]),/Shared legs/);
  assert.throws(()=>ctx.paperAddition(ticket({short:'B',long:'A'}),[p]),/Shared legs/);
  assert.throws(()=>ctx.paperAddition(o,[position({phase:'Closing'})]),/working/);
  assert.throws(()=>ctx.paperAddition(o,[position({closed:1})]),/before any close/);
  assert.throws(()=>ctx.paperAddition(o,[position({take:60})]),/manual exits/);
  assert.throws(()=>ctx.paperAddition(ticket({qty:29}),[p]),/30 total/);
  assert.throws(()=>ctx.paperAddition(ticket({cap:274279}),[p]),/Combined/);
  assert.equal(ctx.paperAddition(ticket({cap:274280}),[p]),p);
});

for(const kind of ['IC','RIC'])test(kind+' binds all four legs, risk direction and saved fees',()=>{
  const sign=kind==='RIC'?-1:1;
  const v={kind,legs:['L','M','N','O'],plan:{minutes:0,stop:null,target:null,sideStop:null},
    exchange:0,regulatory:0,saleFee:0};
  const p=position({...v,gross:sign*40000,entryFees:520,log:[{}]});
  const add=ticket({...v,limit:20000});
  assert.equal(ctx.paperAddition(add,[p]),p);
  assert.throws(()=>ctx.paperAddition({...add,kind:kind==='IC'?'RIC':'IC'},[p]),/Shared legs/);
  assert.throws(()=>ctx.paperAddition({...add,legs:['Q','M','N','O']},[p]),/Shared legs/);
  const next=ctx.paperIncrease(add,p);
  assert.equal(next.log.length,1);assert.equal(next.entryFees,520);
  assert.equal(ctx.paperExposure({},date,[next]).reserve,sign>0?240000:60000);
});

test('Live switches the selected position without moving exit keys or changing other authorizations',async()=>{
  class Node {
    constructor(tag,value){this.tag=tag;this.children=[];this.value=value??'';}
    append(...items){for(const item of items){item.parentElement=this;this.children.push(item);}}
    replaceChildren(){this.children=[];}
  }
  const fields={},el=id=>fields[id]??=new Node('div');
  const calls=[],renders=[];
  const fills=['11','22'].map((id,i)=>({id,short:'SPXW  261223C073'+i+'0000',long:'SPXW  261223C074'+i+'0000',quantity:1,credit:80,width:10000}));
  const slots=fills.map(({id},slot)=>({slot,armed:true,key:'key'+id,rules:{id,take:50,multiple:20,cap:160},message:'Monitoring'}));
  const window={renderPosition:(a,m)=>renders.push([a.management.fill.id,m.key]),
    __TAURI__:{core:{invoke:async(name,args)=>{
      if(name==='monitor_status')return {armed:true,slots};
      calls.push([name,args]);return '';
    }}}};
  runInNewContext(read('costs')+'\n'+read('manage'),{window,el,Option:Node,dollars:String,document:{createElement:t=>new Node(t)},setTimeout(){},clearTimeout(){}});
  await window.syncMonitor();
  window.manageOrders({suffix:'1234',management:{fill:fills[0],fills,cancel:[],pending:[]},complete:true,positions:[]});
  assert.deepEqual(renders.at(-1),['11','key11']);
  el('livePositions').children.find(n=>n.textContent.startsWith('#22')).onclick();
  assert.deepEqual(renders.at(-1),['22','key22']);
  el('exitState').children[1].children[0].onclick();
  assert.equal(calls.length,1);assert.equal(calls[0][0],'disarm_live');
  assert.equal(calls[0][1].index,1);assert.equal(calls[0][1].key,'key22');
});

test('edited condor exits use weighted premium instead of the last add limit',()=>{
  const api={};runInNewContext(read('condor')+'\nthis.plan=condor.plan;',api);
  for(const kind of ['IC','RIC']){
    const o={kind,date,entries:2,filled:3,gross:kind==='IC'?60000:-60000,limit:25000,width:100000,
      plan:{minutes:0,sideStop:null,target:kind==='IC'?19000:21000,stop:kind==='IC'?21000:19000}};
    assert.doesNotThrow(()=>api.plan(o));
    assert.throws(()=>api.plan({...o,plan:{...o.plan,target:kind==='IC'?20500:19500}}));
  }
});
