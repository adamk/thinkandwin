import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('sign-in is explicit, clears input before IPC, and never echoes a failed URL', async () => {
  const fields = {};
  const el = id => fields[id] ??= {};
  const calls = [];
  const invoke = async (name, args) => {
    calls.push(name);
    assert.equal(el('callback').value,'');
    if (name === 'finish_login') throw args.callback;
  };
  runInNewContext(readFileSync('ui/auth.js','utf8'),{
    el, window:{clearMarket(){},__TAURI__:{core:{invoke}}}
  });
  assert.equal(calls.length,0);
  await el('login').onclick();
  assert.equal(el('callback').disabled,false);
  el('callback').value = 'https://127.0.0.1:8182/?code=fixture';
  await el('finish').onclick();
  assert.doesNotMatch(el('authStatus').textContent,/fixture/);
  assert.equal(el('callback').disabled,true);
  await el('forget').onclick();
  assert.deepEqual(calls,['begin_login','finish_login','forget_login']);
});

test('market secrets are sent only to begin_login and cleared before IPC',async()=>{
  const fields={},el=k=>fields[k]??={value:''};
  const calls=[];
  const invoke=async(name,args)=>{
    assert.equal(el('marketClient').value+el('marketSecret').value,'');
    calls.push([name,JSON.stringify(args)]);
  };
  runInNewContext(readFileSync('ui/auth.js','utf8'),{el,window:{clearMarket(){},__TAURI__:{core:{invoke}}}});
  el('marketClient').value='test-client';
  el('marketSecret').value='test-secret';
  await el('login').onclick();
  assert.equal(calls[0][0],'begin_login');
  assert.deepEqual(JSON.parse(calls[0][1]),{client:'test-client',secret:'test-secret'});
  el('marketSecret').value='unsaved';
  await el('forget').onclick();
  assert.deepEqual(calls[1],['forget_login','{}']);
  assert.doesNotMatch(el('authStatus').textContent,/test-secret|unsaved/);
});
