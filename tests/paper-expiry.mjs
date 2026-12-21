import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=['book','costs','simulated','shadow'].map(k=>readFileSync('ui/'+k+'.js','utf8')).join('\n');
const order={date:'2026-12-17',phase:'Open',short:'SPXW  261217C07200000',long:'SPXW  261217C07210000',
  qty:4,filled:4,closed:0,gross:60000,paid:0,limit:15000,fee:45,slip:0,width:100000,stop:2,take:100};
function desk(at,initial=order){
  const node=()=>({children:[],value:'',textContent:'',querySelector(){},setAttribute(){},
    append(n){this.children.push(n);},replaceChildren(){this.children=[];},
    text(){return [this.textContent,...this.children.map(n=>n.text())].join(' ');}});
  const key='thinkandwin.shadow.v1',fields={},el=k=>fields[k]??=node();
  let raw=JSON.stringify({order:initial,net:-5000,history:[],startingFunds:10000000}),calls=0;
  const window={__TAURI__:{core:{invoke:async()=>{calls++;throw Error('offline');}}}};
  const ctx={window,el,document:{createElement:node},dollars:String,Date:class extends Date{static now(){return Date.parse(at);}},
    localStorage:{getItem:k=>k===key?raw:null,setItem:(k,v)=>{assert.equal(k,key);raw=v;}},
    setTimeout(){},clearTimeout(){}};
  runInNewContext(source,ctx);
  window.showShadow(true);
  return {f:k=>el('sh'+k),ctx,book:()=>JSON.parse(raw),calls:()=>calls};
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
