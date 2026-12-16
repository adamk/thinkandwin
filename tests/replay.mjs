import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
test('offline demo from cap rejection through winning put and losing call',()=>{
  const ui={};
  const read = name => readFileSync('ui/'+name,'utf8');
  for(const [,id] of read('replay.html').matchAll(/id="(\w+)"/g)) ui[id]={};
  for(const [id,value] of Object.entries({side:'P',width:'20',cap:'100',fees:'2.50'}))
    ui[id].value=value;
  runInNewContext(read('book.js')+'\n'+read('replay.js'),{document:{getElementById:id=>ui[id]}});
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
