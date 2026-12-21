import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=['book','costs','simulated','shadow'].map(k=>readFileSync('ui/'+k+'.js','utf8')).join('\n');
function open(data){
  const fields={},el=id=>fields[id]??={value:'1'},f=k=>el('sh'+k);
  Object.assign(f('LinkBudget'),{checked:true,defaultChecked:true});
  for(const [k,value] of Object.entries({DayLoss:'',Cap:'30000',DayTrades:'3',Qty:'10',Width:'20',Delta:'10',Strike:'',StopCap:'',Parity:'live',Take:'60',Execution:'Limit',Stop:'2'}))f(k).value=value;
  const window={};
  runInNewContext(source,{el,window,dollars:String,setTimeout(){},clearTimeout(){},
    localStorage:{getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)}});
  window.showShadow(true);
  return f;
}
test('Paper defaults survive restart without an order and exclude strike, credit and daily totals',()=>{
  const data=new Map(),a=open(data);
  assert.equal(a('DayLoss').value,'30000');
  a('Strike').value='7300';a('Price').value='0.85';a('Qty').value='12';a('Auto').checked=true;
  a('SaveDefaults').onclick();
  assert.equal(data.size,1);
  assert.equal(data.has('thinkandwin.shadow.v1'),false);
  const b=open(data);
  assert.equal(b('Qty').value,'12');assert.equal(b('Auto').checked,true);
  assert.equal(b('Strike').value,'');assert.equal(b('Price').value,'');
  b('Cap').value='25000';b('Ticket').oninput({target:b('Cap')});
  assert.equal(b('DayLoss').value,'25000');
});
test('independent daily budget survives migration and invalid edits',()=>{
  const key='thinkandwin.shadow.v1',journal=JSON.stringify({history:[],order:null,settings:{DayLoss:'1000'}});
  const data=new Map([[key,journal]]),a=open(data);
  assert.equal(a('LinkBudget').checked,false);
  assert.equal(a('DayLoss').value,'1000');
  a('DayLoss').value='900';a('SaveDefaults').onclick();
  a('DayLoss').value='';a('SaveDefaults').onclick();
  assert.equal(open(data)('DayLoss').value,'900');
  assert.equal(data.get(key),journal);
});

test('legacy flexible preferences cannot enable market orders on a new Paper ticket',()=>{
  const html=readFileSync('ui/index.html','utf8');
  assert.doesNotMatch(html,/shParity|shKind|shCloseKind|shStopCap|value="Market"/);
  const data=new Map(),a=open(data);
  a('SaveDefaults').onclick();
  const key='thinkandwin.paper.defaults.v1',saved=JSON.parse(data.get(key));
  Object.assign(saved.values,{Parity:'flex',Kind:'Market',Execution:'Market',DayTrades:''});
  data.set(key,JSON.stringify(saved));
  const b=open(data);
  assert.equal(b('Execution').value,'Limit');
  b('SaveDefaults').onclick();
  assert.match(b('DefaultsNote').textContent,/Check the risk limits/);
});

const journalKey='thinkandwin.shadow.v1';
const closed={date:'2026-12-17',phase:'Closed',qty:2,filled:2,closed:2,gross:10000,paid:7000,
  width:100000,fee:65,limit:5000,slip:0,short:'SPXW  261217P07125000',long:'SPXW  261217P07115000'};
test('reset archives the last trade and previous history, preserves defaults and persists the new balance',()=>{
  const data=new Map([['live','unchanged']]);
  const a=open(data);
  a('Funds').value='100000';a('Fee').value='0.45';a('SaveDefaults').onclick();
  const defaults=data.get('thinkandwin.paper.defaults.v1');
  data.set(journalKey,JSON.stringify({order:closed,net:-5000,history:['earlier trade'],day:{date:'2026-12-17',trades:2,pnl:-4500}}));
  const f=open(data);
  f('ResetAccount').onclick();f('NewBalance').value='30000.25';f('ConfirmReset').onclick();
  const book=JSON.parse(data.get(journalKey));
  assert.equal(book.order,null);assert.equal(book.day,null);assert.equal(book.net,0);
  assert.deepEqual(book.history,[]);assert.equal(book.archives.length,1);
  assert.match(book.archives[0],/Closed net P&L -2520/);
  assert.match(book.archives[0],/7125000/);assert.match(book.archives[0],/earlier trade/);
  assert.equal(data.get('live'),'unchanged');assert.equal(data.get('thinkandwin.paper.defaults.v1'),defaults);
  for(const b of [f,open(data)]){
    assert.equal(b('Equity').textContent,'3000025');assert.equal(b('Power').textContent,'3000025');
    assert.equal(b('Net').textContent,'0');assert.equal(b('Funds').value,'30000.25');
    assert.equal(b('Fee').value,'0.45');assert.equal(b('Entries').textContent,'0 / 3');
    assert.equal(b('BudgetBar').value,0);assert.equal(b('Submit').hidden,true);
    assert.match(b('PastHistory').textContent,/earlier trade/);
  }
  f('ResetAccount').onclick();f('NewBalance').value='50000';f('ConfirmReset').onclick();
  assert.deepEqual(JSON.parse(data.get(journalKey)).archives,book.archives);
});
test('cancel, invalid amounts, journal conflicts and failed storage preserve Paper data',()=>{
  const old=JSON.stringify({order:null,history:['keep'],net:500});
  const data=new Map([[journalKey,old]]),f=open(data);
  f('ResetAccount').onclick();f('CancelReset').onclick();f('ConfirmReset').onclick();
  assert.equal(data.get(journalKey),old);
  f('ResetAccount').onclick();
  for(const value of ['','0','-1','2.345','1e4','1000000000.01']){
    f('NewBalance').value=value;f('ConfirmReset').onclick();
    assert.equal(data.get(journalKey),old);
  }
  f('NewBalance').value='30000';
  data.set(journalKey,'changed');f('ConfirmReset').onclick();
  assert.equal(data.get(journalKey),'changed');
  data.set(journalKey,old);data.set=()=>{throw Error('full');};
  f('ConfirmReset').onclick();assert.equal(data.get(journalKey),old);
  assert.match(f('ResetNote').textContent,/failed/);assert.equal(f('Funds').value,'1');
});
test('working, open and closing orders cannot be reset',()=>{
  for(const phase of ['Working','Open','Closing']){
    const raw=JSON.stringify({order:{...closed,phase,closed:0},history:[],net:0});
    const data=new Map([[journalKey,raw]]),f=open(data);
    assert.equal(f('ResetAccount').disabled,true);
    f('ResetAccount').onclick();f('NewBalance').value='30000';f('ConfirmReset').onclick();
    assert.equal(data.get(journalKey),raw);
  }
});

test('Paper upgrades older defaults to midpoint and remembers a selected mode',()=>{
  const data=new Map(),f=open(data);
  assert.equal(f('Trigger').value,'Mid');
  f('Trigger').value='Confirmed';f('SaveDefaults').onclick();
  assert.equal(open(data)('Trigger').value,'Confirmed');
  const key='thinkandwin.paper.defaults.v1',saved=JSON.parse(data.get(key));
  delete saved.values.Trigger;saved.values.Qty='11';data.set(key,JSON.stringify(saved));
  const restored=open(data);
  assert.equal(restored('Trigger').value,'Mid');assert.equal(restored('Qty').value,'11');
});

test('Custom Paper stop survives a defaults reload without altering the journal',()=>{
  const data=new Map(),f=open(data);
  f('Stop').value='custom';
  f('StopCustom').value='2.35';
  f('SaveDefaults').onclick();
  const b=open(data);
  assert.equal(b('Stop').value,'custom');
  assert.equal(b('StopCustom').value,'2.35');
  assert.equal(b('StopCustomRow').hidden,false);
  b('StopCustom').value='1';
  b('SaveDefaults').onclick();
  assert.equal(open(data)('StopCustom').value,'2.35');
  assert.equal(data.has('thinkandwin.shadow.v1'),false);
});
