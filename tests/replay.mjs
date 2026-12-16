import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
test('offline demo from cap rejection through winning put and losing call',()=>{
  const ui={};
  const read = name => readFileSync('ui/'+name,'utf8');
  for(const [,id] of read('replay.html').matchAll(/id="(\w+)"/g)) ui[id]={setAttribute(){}};
  for(const [id,value] of Object.entries({side:'P',width:'20',cap:'100',fees:'2.50',take:'0',multiple:'2'}))
    ui[id].value=value;
  runInNewContext(read('book.js')+'\n'+read('dashboard.js')+'\n'+read('replay.js'),{document:{getElementById:id=>ui[id]}});
  assert.equal(ui.enter.disabled,true);
  ui.cap.value='2000';
  ui.cap.oninput();
  assert.equal(ui.enter.disabled,false);
  ui.enter.onclick();
  assert.equal(ui.exit.disabled,true);
  ui.better.onclick();
  ui.better.onclick();
  assert.equal(ui.exit.disabled,false);
  ui.exit.onclick();
  assert.match(ui.history.textContent,/\$27.50/);
  ui.side.value='C';
  ui.side.oninput();
  ui.enter.onclick();
  ui.worse.onclick();
  ui.exit.onclick();
  assert.match(ui.history.textContent,/-\$47.50/);
});

test('persistent replay dashboard and CSV agree after an automated exit',()=>{
  const store=new Map();
  function load(){
    const ui={};
    const read=name=>readFileSync('ui/'+name,'utf8');
    for(const [,id] of read('replay.html').matchAll(/id="(\w+)"/g)) ui[id]={setAttribute(){}};
    for(const [id,value] of Object.entries({side:'C',width:'20',cap:'2000',fees:'2.50',take:'50',multiple:'2'}))
      ui[id].value=value;
    const ctx={document:{getElementById:id=>ui[id]},localStorage:{
      getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)}};
    runInNewContext(['book.js','dashboard.js','replay.js'].map(read).join('\n'),ctx);
    return {ui,ctx};
  }
  let {ui}=load();
  ui.enter.onclick();
  ui=load().ui;
  assert.equal(ui.enter.disabled,true);
  for(let i=0;i<3;i++) ui.better.onclick();
  const restored=load();
  assert.equal(restored.ui.realized.textContent,'$52.50');
  assert.equal(restored.ui.winRate.textContent,'100.0%');
  assert.equal(restored.ui.tradeCount.textContent,1);
  const csv=restored.ctx.journalCSV(JSON.parse([...store.values()][0]).closed);
  assert.match(csv,/Target,,52.50/);
});
