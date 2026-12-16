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
