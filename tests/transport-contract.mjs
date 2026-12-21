// Structural regression tests. Network use and latency require separate measurements.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = path => readFileSync('src-tauri/src/'+path+'.rs','utf8');
const body = (path,name) => {
  const match=read(path).match(new RegExp('\\bfn '+name+'\\b[^]*?\\n}'));
  assert.ok(match,'missing '+name);
  return match[0].replace(/^\s*\/\/.*$/gm,'').replace(/\s/g,'');
};
test('separate reusable transports with redirects off and mutation retries disabled',()=>{
  const shared=body('http','pooled');
  for(const part of ['staticREAD:OnceLock<Client>', 'staticWRITE:OnceLock<Client>',
    'ifwrite{&WRITE}else{&READ}', 'slot.get_or_init(', 'Policy::none()',
    'ifwrite{builder=builder.timeout(std::time::Duration::from_secs(12)).retry(reqwest::retry::never())'])
    assert.ok(shared.includes(part),part);
  assert.ok(body('market/monitor','direct').includes('staticHTTP:OnceLock<reqwest::Client>'));
});
test('account, token and chain paths retain the shared read pool',()=>{
  for(const [path,name] of [['auth','account_get'],['auth','exchange'],['market','snapshot']]){
    const method=body(path,name);
    assert.ok(method.includes('http::pooled(false)'),name);
    assert.doesNotMatch(method,/Client::(new|builder|default)/);
  }
});
test('entry, cancel, close and replace use the write pool and retain order guards',()=>{
  assert.ok(body('auth/manage','client').includes('http::pooled(true)'));
  for(const [path,name,client,verb] of [
    ['auth/ticket','send_vertical','http::pooled(true)','.post('],
    ['auth/manage','cancel_live','client()?','.delete('],
    ['auth/manage','submit_close','client()?','.post('],
    ['auth/manage/recovery','replace_live','client()?','.put(']]){
    const method=body(path,name);
    assert.doesNotMatch(method,/Client::(new|builder|default)/);
    assert.ok(method.includes(client)&&method.indexOf(client)<method.indexOf(verb), name);
    assert.equal(method.split('.send()').length,2,name);
    if(name==='send_vertical'||name==='replace_live')assert.ok(method.includes('disclosure::require_entry()?'));
    if(name!=='cancel_live')assert.ok(method.includes('.dispatch(')&&method.indexOf('.dispatch(')<method.indexOf(verb));
  }
});
test('Tauri, Cargo, lockfile and visible release identify the same version',()=>{
  const conf=JSON.parse(readFileSync('src-tauri/tauri.conf.json','utf8'));
  const packageVersion=file=>readFileSync('src-tauri/'+file,'utf8')
    .match(/name = "thinkandwin"\s+version = "([^"]+)"/)?.[1];
  for(const file of ['Cargo.toml','Cargo.lock'])assert.equal(packageVersion(file),conf.version);
  assert.ok(readFileSync('ui/index.html','utf8').includes('Version '+conf.version+' · '));
});
