import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
test('risk controls invalidate review, pause entries and require explicit resume',async()=>{
  const fields={},el=id=>fields[id]??={value:''},calls=[];
  let invalidated=0;
  const window={invalidateReview(){invalidated++;},loadPortfolio:async()=>{},__TAURI__:{core:{invoke:async(cmd,args)=>calls.push({cmd,args})}}};
  runInNewContext(readFileSync('ui/limits.js','utf8'),{window,el,dollars:String});
  window.showLimits({limits:{loss:200000,trades:3,paused:false},daily:{pnl:-5000,trades:1,flat:true},complete:true});
  assert.match(el('brokerBudgetStatus').textContent,/195000 remaining/);
  await el('pauseEntries').onclick();
  assert.equal(calls[0].cmd,'pause_entries');
  assert.equal(invalidated,1);
  el('resumeCode').value='wrong';await el('saveLimits').onclick();assert.equal(calls.length,1);
  el('resumeCode').value='RESUME';await el('saveLimits').onclick();
  assert.equal(calls[1].args.resume,true);assert.equal(calls[1].args.loss,200000);
  assert.equal(calls[1].args.trades,3);
  window.riskActions({management:{cancel:[{}],fill:{}}},{});
  assert.equal(el('quickCancel').hidden,false);
  assert.equal(el('quickClose').hidden,false);
});

test('Live risk display follows saved limits and confirmed snapshots only',()=>{
  const fields={},el=id=>fields[id]??={value:''};
  const window={invalidateReview(){}};
  runInNewContext(readFileSync('ui/limits.js','utf8'),{window,el,dollars:String});
  const limits={loss:10000,trades:2},daily={pnl:-2500,trades:1,flat:true};
  const show=changes=>window.showLimits({limits,daily,complete:true,power:500,equity:500,...changes});
  const bar=el('brokerBudgetBar'),label=el('brokerBudgetStatus'),count=el('brokerEntries');
  show();
  assert.equal(count.textContent,'1 / 2');
  assert.equal(label.textContent,'2500 used of 10000 · 7500 remaining');
  assert.equal(bar.value,2500);
  assert.equal(bar.max,10000);
  assert.equal(bar.hidden,false);
  assert.equal(window.ticketBudget.daily,7500);
  el('dayLoss').value='900';el('dayLoss').oninput();
  assert.equal(bar.max,10000);
  assert.equal(window.ticketBudget,null);
  show({daily:{...daily,pnl:-12000,trades:2}});
  assert.equal(label.textContent,'12000 used of 10000 · 0 remaining');
  assert.equal(bar.value,10000);
  assert.equal(count.className,'loss');
  show({limits:{...limits,paused:true},daily:{...daily,pnl:5000}});
  assert.equal(label.textContent,'0 used of 10000 · 10000 remaining');
  assert.equal(window.ticketBudget,null);
  show({daily:{...daily,flat:false}});
  assert.equal(count.textContent,'1 / 2');
  assert.equal(bar.hidden,true);
  assert.match(label.textContent,/when flat/);
  assert.equal(window.ticketBudget,null);
  show({limits:{loss:0,trades:0}});
  assert.equal(count.textContent,'1 used');
  assert.match(label.textContent,/Set daily limits/);
  show({complete:false});
  assert.equal(count.textContent,'—');
  assert.equal(bar.hidden,true);
  assert.match(label.textContent,/history unavailable/);
  show({daily:null});
  assert.equal(count.textContent,'—');
  assert.equal(bar.hidden,true);
});

test('outside longs use separate loss and reserve, clear stale detail and never enable incomplete entries',()=>{
  const fields={},el=id=>fields[id]??={value:''},window={};
  runInNewContext(readFileSync('ui/limits.js','utf8'),{window,el,dollars:String});
  const daily={pnl:5000,trades:2,flat:false,reconciled:true,reserved:12000,lossUsed:3000,
    external:{entries:1,pnl:-3000,reserve:12000}};
  const show=(d,complete=true)=>window.showLimits({limits:{loss:25000,trades:4},daily:d,complete,power:500,equity:500});
  show(daily);
  assert.equal(window.ticketBudget.daily,10000);
  assert.equal(window.ticketBudget.trades,2);
  assert.match(el('brokerBudgetStatus').textContent,/15000 used/);
  assert.match(el('outsideLongs').textContent,/External SPXW longs.*-3000.*12000.*No local exits/);
  for(const bad of [{...daily,lossUsed:undefined},{...daily,lossUsed:0},{...daily,reconciled:false},{...daily,reserved:100}]){
    show(bad);assert.equal(window.ticketBudget,null);
  }
  show(daily,false);assert.equal(window.ticketBudget,null);
  assert.equal(el('outsideLongs').textContent,'');
  show({pnl:0,trades:0,flat:true});assert.equal(el('outsideLongs').hidden,true);
});
