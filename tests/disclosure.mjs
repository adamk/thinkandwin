import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=path=>readFileSync(path,'utf8');
test('Live displays the complete bundled disclosure before assent',()=>{
  const html=read('ui/index.html').split('id="riskDisclosure"')[1].split('</details>')[0];
  for(const paragraph of read('DISCLAIMER.md').trim().replace(/^# /,'').split(/\r?\n\r?\n/))assert.ok(html.includes(paragraph));
  assert.equal(html.match(/type="checkbox"/g).length,3);
  assert.match(read('ui/index.html'),/id="liveTicket" hidden/);
});
test('new entries need three checks and saved receipt, fail closed, and restore on return',async()=>{
  const fields={},el=id=>fields[id]??={};
  let saved=null,writes=0,fail=false;
  const window={__TAURI__:{core:{invoke:async(cmd,args)=>{
    if(fail)throw Error();
    if(cmd==='live_disclosure')return saved;
    assert.equal(cmd,'accept_disclosure');
    assert.deepEqual(Array.from(args.answers),[true,true,true]);
    writes++;
    return saved=Date.now();
  }}}};
  runInNewContext(read('ui/disclosure.js'),{el,window});
  await window.checkDisclosure();
  assert.equal(el('liveTicket').hidden,true);
  for(const id of ['realMoney','ownRisk','exitRisk']){
    await el('acceptRisk').onclick();assert.equal(writes,0);
    el(id).checked=true;el(id).onchange();
  }
  fail=true;await el('acceptRisk').onclick();assert.equal(el('liveTicket').hidden,true);
  fail=false;await Promise.all([el('acceptRisk').onclick(),el('acceptRisk').onclick()]);
  assert.equal(writes,1);assert.equal(el('liveTicket').hidden,false);
  await window.checkDisclosure();assert.equal(el('riskAnswers').hidden,true);
  fail=true;await window.checkDisclosure();assert.equal(el('liveTicket').hidden,true);
  assert.equal(el('riskAnswers').hidden,false);
  assert.equal(el('acceptRisk').disabled,true);
});
test('native controls protect opening orders and leave exit paths independent',()=>{
  const auth='src-tauri/src/auth/';
  assert.match(read(auth+'ticket.rs'),/fn send_vertical[^{}]+\{\s*super::disclosure::require_entry/);
  assert.match(read(auth+'manage/recovery.rs'),/fn replace_live[\s\S]*?if o.fill.is_none\(\) \{\s*crate::auth::disclosure::require_entry/);
  assert.doesNotMatch(read(auth+'manage.rs'),/require_entry/);
});
