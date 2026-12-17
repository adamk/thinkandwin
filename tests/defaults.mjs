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
