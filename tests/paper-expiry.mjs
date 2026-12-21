import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=['book','costs','simulated','shadow'].map(k=>readFileSync('ui/'+k+'.js','utf8')).join('\n');
const order={date:'2026-12-17',phase:'Open',short:'SPXW  261217C07200000',long:'SPXW  261217C07210000',
  qty:4,filled:4,closed:0,gross:60000,paid:0,limit:15000,fee:45,slip:0,width:100000,stop:2,take:100};
function desk(at,initial=order,lookup=async()=>null){
  const node=()=>({children:[],value:'',textContent:'',querySelector(){},setAttribute(){},
    append(n){this.children.push(n);},replaceChildren(){this.children=[];},
    text(){return [this.textContent,...this.children.map(n=>n.text())].join(' ');}});
  const key='thinkandwin.shadow.v1',fields={},el=k=>fields[k]??=node();
  let raw=JSON.stringify({order:initial,net:-5000,history:[],startingFunds:10000000}),calls=0;
  const requests=[],timers=new Map();
  const window={__TAURI__:{core:{invoke:async(cmd,args)=>{
    if(cmd==='paper_spx_close'){requests.push(args);return lookup(args);}
    calls++;throw Error('offline');
  }}}};
  const ctx={window,el,document:{createElement:node},dollars:String,Date:class extends Date{static now(){return Date.parse(at);}},
    localStorage:{getItem:k=>k===key?raw:null,setItem:(k,v)=>{assert.equal(k,key);raw=v;}},
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);}};
  runInNewContext(source,ctx);
  window.showShadow(true);
  return {f:k=>el('sh'+k),ctx,book:()=>JSON.parse(raw),calls:()=>calls,requests,timers,
    changeJournal:()=>{raw=JSON.stringify({...JSON.parse(raw),net:15});}};
}
test('at the ET close a restored Paper spread waits for an explicit level and archives once',()=>{
  const {f,book,calls}=desk('2026-12-17T21:00Z');
  assert.equal(calls(),0);
  assert.match(f('Position').text(),/Expired · 4 awaiting settlement/);
  assert.doesNotMatch(f('Position').text(),/Waiting for fresh quotes|Stop ≥/);
  assert.equal(f('SettlementDate').textContent,order.date);
  assert.equal(f('Settlement').hidden,false);
  assert.equal(f('ClosePanel').hidden,true);
  assert.equal(f('Exits').hidden,true);
  assert.equal(f('Reset').hidden,true);
  assert.equal(f('Equity').textContent,'—');
  assert.equal(f('Net').textContent,'-5000');
  f('Settle').onclick();
  assert.deepEqual(book().order,order);
  f('Level').value='7199.99';
  f('Settle').onclick();
  assert.equal(book().order.phase,'Closed');
  assert.match(f('Position').text(),/Premium captured +100.0%/);
  assert.equal(f('Net').textContent,'54640');
  assert.equal(f('Equity').textContent,'10054640');
  assert.equal(f('Power').textContent,'10054640');
  assert.equal(f('Settlement').hidden,true);
  assert.equal(f('Reset').hidden,false);
  f('Reset').onclick();
  f('Reset').onclick();
  assert.equal(book().history.length,1);
  assert.match(book().history[0],/Cash settlement at 7199.99/);
  assert.equal(book().net,54640);
  assert.equal(book().day.pnl,60000);
  assert.equal(f('Net').textContent,'54640');
});
test('settlement respects regular, summer and short sessions and rejects repeat settlement',()=>{
  const {ctx}=desk('2026-12-17T21:00Z');
  for(const end of ['2026-12-17T21:00Z','2026-06-18T20:00Z','2026-12-24T18:00Z']){
    const o={...order,date:end.slice(0,10),phase:'Closing',closed:1,paid:7000,exitFees:90};
    const close=Date.parse(end);
    assert.throws(()=>ctx.settlePaper(o,720125,close-1));
    assert.throws(()=>ctx.settlePaper(o,NaN,close));
    ctx.settlePaper(o,720125,close);
    assert.equal(o.paid,44500);
    assert.equal(ctx.paperTotals(o).net,15050);
    assert.throws(()=>ctx.settlePaper(o,720125,close));
  }
});
test('unfilled DAY remainder can be archived at session close without settlement',()=>{
  const {f,book}=desk('2026-12-17T21:01Z',{...order,phase:'Working',filled:0,gross:0});
  assert.equal(f('Settlement').hidden,true);
  assert.equal(f('Reset').hidden,false);
  f('Reset').onclick();
  assert.equal(book().order,null);
  assert.equal(book().net,-5000);
  assert.match(book().history[0],/DAY remainder expired/);
});
test('unknown session calendar waits until the next ET date',()=>{
  const future={...order,date:'2028-01-03'};
  const {ctx,f}=desk('2028-01-03T23:00Z',future);
  assert.equal(f('Settlement').hidden,true);
  assert.throws(()=>ctx.settlePaper(future,720000,Date.parse('2028-01-04T04:59:59Z')));
  ctx.settlePaper(future,720000,Date.parse('2028-01-04T05:00Z'));
  assert.equal(future.phase,'Closed');
});
test('a monitoring failure crossing the close switches to settlement without a retry or fill',async()=>{
  const {ctx,f,book,calls}=desk('2026-12-17T20:59:59Z');
  assert.equal(f('Settlement').hidden,true);
  ctx.Date.now=()=>Date.parse('2026-12-17T21:00Z');
  await new Promise(setImmediate);
  assert.equal(calls(),1);
  assert.equal(f('Settlement').hidden,false);
  assert.match(f('Status').textContent,/DAY expired/);
  assert.deepEqual(book().order,order);
});
test('only filled spreads reserve funds and settle after a partial DAY entry',()=>{
  const {f,book}=desk('2026-12-17T21:01Z',{...order,phase:'Working',filled:2,gross:30000});
  assert.equal(f('Power').textContent,'9824820');
  assert.equal(f('Reset').hidden,true);
  f('Level').value='7212.00';
  f('Settle').onclick();
  assert.equal(book().order.closed,2);
  assert.equal(book().order.paid,200000);
  assert.equal(f('Equity').textContent,'9824820');
});

const flush=()=>new Promise(setImmediate);
const atClose='2026-12-17T21:00Z';
const result={date:order.date,hundredths:719999};
test('published SPX close settles once, releases reserves and archives with its source',async()=>{
  const {f,book,requests,calls}=desk(atClose,order,async()=>result);
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(requests)),[{date:order.date}]);
  assert.equal(calls(),0);
  assert.equal(book().order.phase,'Closed');
  assert.match(f('Position').text(),/Cash settlement at 7199.99.*Cboe/);
  assert.equal(f('Power').textContent,'10054640');
  assert.equal(f('Equity').textContent,'10054640');
  assert.equal(f('Net').textContent,'54640');
  assert.equal(f('Settlement').hidden,true);
  f('Reset').onclick();
  assert.match(book().history[0],/Cboe/);
  assert.equal(book().day.trades,1);
  assert.equal(book().net,54640);
});
test('reopening later settles remaining puts only, preserving past exit fees',async()=>{
  const put={...order,short:'SPXW  261217P07200000',long:'SPXW  261217P07190000',
    phase:'Closing',closed:1,paid:7000,exitFees:90};
  const {book,f}=desk('2026-12-28T14:00Z',put,async()=>({...result,hundredths:719875}));
  await flush();
  assert.equal(book().order.paid,44500);
  assert.equal(book().order.closed,4);
  assert.equal(f('Net').textContent,'10050');
});
test('no requests before expiration, without fills, or for incompatible contracts',async()=>{
  for(const [when,o] of [['2026-12-17T20:59:00Z',order],[atClose,{...order,filled:0,phase:'Working'}],
    [atClose,{...order,long:'SPXW  261218C07210000'}],[atClose,{...order,width:150000}],
    [atClose,{...order,short:'SPX   261217C07200000'}],[atClose,{...order,long:'SPXW  261217P07210000'}],
    [atClose,{...order,phase:'Closed',closed:4}]]){
    const {requests}=desk(when,o,async()=>result);
    await flush();
    assert.equal(requests.length,0);
  }
});
test('late publication retries in the background without overwriting manual input',async()=>{
  let attempt=0;
  const {ctx,book,f,timers,requests}=desk(atClose,order,async()=>{
    if(++attempt===1)throw Error('offline');
    if(attempt===2)return null;
    return result;
  });
  f('Level').value='7200';
  ctx.window.showShadow(false);
  for(let i=0;i<2;i++){
    await flush();
    assert.equal(book().order.phase,'Open');
    assert.equal(f('Level').value,'7200');
    assert.equal(f('Settlement').hidden,false);
    const [timer,ms]=[...timers].find(([,ms])=>ms>=60000);
    timers.delete(timer);timer();
  }
  await flush();
  assert.equal(requests.length,3);
  assert.equal(book().order.phase,'Closed');
  assert.equal(book().order.paid,0);
});
test('manual entry wins over in-flight lookup and prevents any second settlement',async()=>{
  let resolve;
  const {f,requests,book}=desk(atClose,order,()=>new Promise(r=>resolve=r));
  f('Fetch').onclick();
  assert.equal(requests.length,1);
  f('Level').value='7202';
  f('Settle').onclick();
  f('Reset').onclick();
  resolve(result);
  await flush();
  assert.equal(book().order,null);
  assert.equal(book().history.length,1);
  assert.match(book().history[0],/7202.00.*[Mm]anual/);
  assert.equal(book().net,-25360);
});
test('journal conflicts and invalid replies never mutate saved positions',async()=>{
  for(const response of [{...result,date:'2026-12-16'},...['719999',0,0.5,10000000].map(hundredths=>({...result,hundredths})),result]){
    const {book,changeJournal,f}=desk(atClose,order,async()=>response);
    if(response===result)changeJournal();
    await flush();
    assert.deepEqual(book().order,order);
    assert.equal(book().net,response===result?15:-5000);
    assert.equal(f('Settlement').hidden,false);
  }
});
