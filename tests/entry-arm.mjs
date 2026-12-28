import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function setup(){
  const fields={},el=id=>fields[id]??={value:''},calls=[];
  let now=Date.parse('2026-12-28T15:00:00Z'),resolve;
  const window={__TAURI__:{core:{invoke:async(name,args)=>{
    calls.push([name,args]);
    if(name==='arm_entries')return new Promise(done=>resolve=done);
  }}}};
  runInNewContext(readFileSync('ui/entry-arm.js','utf8'),{el,window,setInterval(){},
    Date:class extends Date{constructor(){super(now);}}});
  const arm=window.entryArm;
  arm.bind('first','1234');
  const type=value=>{el('armPhrase').value=value;el('armPhrase').oninput();};
  return {arm,calls,type,click:el('armButton').onclick,finish:()=>resolve('token'),next:()=>now+=86400000};
}

test('one exact phrase arms a Live session, refresh retains it and day rollover locks it',async()=>{
  const {arm,calls,type,click,finish,next}=setup();
  type('SEND 0000');await click();assert.equal(calls.length,0);
  type('SEND 1234');const pending=click();await click();
  assert.equal(calls.length,1);assert.equal(calls[0][1].accountKey,'first');
  assert.equal(calls[0][1].confirmation,'SEND 1234');
  finish();await pending;arm.bind('first','1234');
  assert.equal(arm.current(),'token');
  next();assert.equal(arm.current(),null);assert.equal(calls[1][0],'disarm_entries');
});
for(const change of ['same suffix, new account','leave Live','manual lock']){
  test(change+' revokes entry authority, including late replies',async()=>{
    for(const late of [true,false]){
      const {arm,type,click,finish,calls}=setup();
      type('SEND 1234');const pending=click();
      if(!late){finish();await pending;}
      if(change==='manual lock')arm.lock();
      else if(change==='leave Live')arm.bind();
      else arm.bind('second','1234');
      if(late){finish();await pending;}
      assert.equal(arm.current(),null);assert.equal(calls[1][0],'disarm_entries');
    }
  });
}
