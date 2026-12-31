import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=k=>readFileSync('ui/'+k+'.js','utf8');
const turn=()=>new Promise(setImmediate);
const good=()=>({fundingAccount:'A',suffix:'1234',equity:800,power:800,asOf:'2026-12-31T16:31:00Z',
  complete:true,limits:{loss:100000,trades:5},daily:{flat:true,reconciled:true,trades:1,pnl:21000},
  positions:[],orders:[{id:'42',status:'FILLED',filled:3}],management:{cancel:[]}});
function setup(){
  const fields={},events={},queue=[],timers=new Map(),calls=[];
  const node=()=>({replaceChildren(){},append(){},addEventListener(k,f){events[k]=f;}});
  const el=k=>fields[k]??=node();
  const window={invalidateReview(){},resetTicket(){window.ticketBudget=null;},
    __TAURI__:{core:{invoke:async(cmd,args)=>{
      calls.push([cmd,args?.background]);assert.equal(cmd,'account_dashboard');
      assert.ok(queue.length);return await queue.shift()();
    }}}};
  runInNewContext(['limits','portfolio'].map(read).join('\n'),{window,el,dollars:String,
    document:{createElement:node},setTimeout(f,ms){timers.set(f,ms);return f;},clearTimeout(f){timers.delete(f);}});
  const tick=async ms=>{
    assert.deepEqual([...timers.values()],[ms]);
    const [f]=timers.keys();timers.delete(f);await f();
  };
  return {el,window,calls,events,queue,timers,tick};
}
test('close arriving during a stale refresh forces a trailing read and waits for position agreement',async()=>{
  const {window:w,calls,queue,tick,timers,el}=setup();
  let reply;
  queue.push(()=>new Promise(r=>reply=r),()=>({...good(),daily:null,dailyIssue:'positions'}),good);
  const waiting=w.loadPortfolio();
  w.refreshAfterClose(['42']);reply(good());await waiting;await turn();
  assert.equal(w.ticketBudget,null);assert.equal(w.liveRestartBlocked,true);
  assert.match(el('brokerBudgetStatus').textContent,/disagree/);
  await tick(3000);
  assert.equal(w.ticketBudget.trades,4);assert.equal(w.ticketBudget.daily,100000);
  assert.equal(w.liveRestartBlocked,false);assert.equal(timers.size,0);
  assert.deepEqual(calls.map(c=>c[1]),[false,false,true]);
});
test('missing, duplicate and partial closes never release sizing and retries end',async()=>{
  const {window:w,queue,tick,timers,calls}=setup();
  queue.push(()=>({...good(),orders:[]}),()=>({...good(),orders:[...good().orders,...good().orders]}),
    ()=>({...good(),orders:[{id:'42',status:'PARTIALLY_FILLED',filled:1}]}));
  await w.refreshAfterClose(['42']);await tick(3000);await tick(10000);
  assert.equal(timers.size,0);assert.equal(w.ticketBudget,null);assert.equal(w.liveRestartBlocked,true);
  assert.equal(calls.length,3);
});
test('account cooldown and edits prevent automatic polling storms',async()=>{
  const {window:w,queue,timers,tick,events}=setup();
  queue.push(()=>({...good(),complete:false,orderIssue:'Schwab rate limit reached. Wait before checking again.'}),
    ()=>{throw 'Account cooldown. Retry in 82 seconds.';});
  await w.refreshAfterClose(['42']);await tick(60000);
  assert.deepEqual([...timers.values()],[82000]);
  events.input();assert.equal(timers.size,0);assert.equal(w.ticketBudget,null);
});
test('stale automatic response cannot cross accounts or replace a new edit',async()=>{
  for(const edit of [true,false]){
    const {window:w,queue,tick,events,el}=setup();
    queue.push(()=>({...good(),daily:null}),()=>{if(edit)events.click();return {...good(),fundingAccount:'B'};});
    await w.refreshAfterClose(['42']);await tick(3000);
    assert.equal(w.ticketBudget,null);assert.ok(w.liveRestartBlocked);
    assert.match(el('brokerStatus').textContent,edit?/not reconciled/:/Account changed/);
  }
});
test('monitors and leaving Live suppress scheduled rechecks',async()=>{
  for(const leave of [true,false]){
    const {window:w,queue,tick,timers,calls}=setup();
    queue.push(()=>({...good(),daily:null}));
    await w.refreshAfterClose(['42']);
    if(leave)w.clearPortfolio();else{w.liveExitPriority=true;await tick(3000);}
    assert.equal(timers.size,0);assert.equal(calls.length,1);
  }
});

test('native close hints refresh once per slot even without a busy transition. Display text has no authority',async()=>{
  const fields={},el=k=>fields[k]??={append(){},replaceChildren(){}};
  const calls=[],ids=[];
  let slots=[{slot:0,message:'Close #41 · FILLED'}];
  const window={refreshAfterClose:v=>ids.push(...v),__TAURI__:{core:{invoke:async cmd=>{
    calls.push(cmd);return {slots};
  }}}};
  runInNewContext(read('manage'),{el,window,document:{createElement:()=>({append(){}})},clearTimeout(){},setTimeout(){}});
  await window.syncMonitor();assert.deepEqual(ids,[]);
  slots=[{slot:0,lastFullClose:'42'},{slot:1,lastFullClose:'43'}];
  await window.syncMonitor();await window.syncMonitor();
  assert.deepEqual(ids,['42','43']);
  assert.deepEqual(calls,['monitor_status','monitor_status','monitor_status']);
});

test('protective checks preempt optional polling. Fresh explicit reads remain available',async()=>{
  const window={liveExitPriority:true};
  const fields={Auto:{checked:true},Age:{dataset:{}},Cadence:{}};
  const ctx={window,setTimeout(){},clearTimeout(){}};
  runInNewContext(read('costs'),ctx);
  let count=0;
  const refresh=ctx.entryRefresh(k=>fields[k],()=>true,async()=>count++);
  await refresh.run(true);
  assert.equal(count,0);assert.match(fields.Age.textContent,/priority/);
  await refresh.run();assert.equal(count,1);
  window.liveExitPriority=false;await refresh.run(true);assert.equal(count,2);
});

test('protected vertical display uses no second request and cannot enable a manual close',async()=>{
  const node=()=>({children:[],append(...v){this.children.push(...v);},replaceChildren(){this.children=[];}});
  const fields={},el=k=>fields[k]??=node(),calls=[];
  const window={__TAURI__:{core:{invoke:async cmd=>{calls.push(cmd);throw Error();}}}};
  const ctx={el,window,document:{createElement:node},clearTimeout(){},setTimeout(){},dollars:n=>String(n/100)};
  runInNewContext(['book','costs','position'].map(read).join('\n'),ctx);
  const short='SPXW  261231P07230000',long='SPXW  261231P07220000';
  const fill={id:'55',short,long,width:1000,quantity:1,credit:120};
  const health={key:'p',oldest:Date.now(),displayMark:{debit:80,short,long}};
  const monitor={armed:true,key:'p',rules:{id:'55'},health};
  window.renderPosition({management:{fill}},monitor);
  const [,stats,,form]=el('spreadPanel').children;
  const debit=stats.children[2].children[0],use=form.children[3],send=form.children.at(-1);
  assert.equal(debit.textContent,'0.80');assert.equal(stats.children[0].children[0].textContent,'40');
  assert.ok(use.disabled&&send.disabled);assert.deepEqual(calls,[]);
  for(const change of [{error:'paused'},{oldest:Date.now()-5000},{key:'other'},{displayMark:{short,long:'bad',debit:80}}]){
    window.updateMonitorMark({...monitor,health:{...health,...change}});
    assert.equal(debit.textContent,'—');assert.ok(use.disabled&&send.disabled);
  }
  form.open=true;form.ontoggle();await turn();
  assert.deepEqual(calls,['monitor_pair']);assert.ok(use.disabled&&send.disabled);
});

test('entry budget failures explain which evidence is missing',async()=>{
  const {window:w,queue}=setup();
  for(const [patch,reason] of [
    [{complete:false},/history incomplete/],[{daily:null},/fills and positions/],
    [{daily:null,dailyIssue:'positions'},/disagree/],[{power:null},/Buying power/],
    [{limits:null},/limits unavailable/],[{limits:{loss:1,trades:3,paused:true}},/paused/],
    [{entryRestricted:true},/restricted/],[{equity:null},/equity/]
  ]){
    queue.push(()=>({...good(),...patch}));await w.loadPortfolio();
    assert.equal(w.ticketBudget,null);assert.match(w.budgetIssue,reason);
  }
});
