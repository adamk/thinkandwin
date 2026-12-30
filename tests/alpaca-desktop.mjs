import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
const content=n=>readFileSync(`ui/alpaca/${n}`,'utf8');
test('desktop files are self-contained and reference only bundled ESM assets',()=>{
 for (const n of ['index.html','main.mjs','market.mjs','workbench.mjs','paper.mjs','style.css','demo.mjs'])
  assert(existsSync(`ui/alpaca/${n}`),n);
 assert.match(content('index.html'),/\.\/main.mjs/);
 assert.match(content('main.mjs'),/\.\/paper.mjs/);
 assert.match(content('main.mjs'),/\.\/workbench.mjs/);
 assert.match(content('index.html'),/Local Paper/);
 assert.doesNotMatch(content('main.mjs'),/\/src\/paper\.mjs|\/src\/workbench\.mjs|fetch\('\/examples/);
});
test('bundled desktop has no broker API adapter, credentials, or network proxy',()=>{
 assert.equal(existsSync('ui/alpaca/alpaca-readonly.mjs'),false);
 assert.equal(existsSync('ui/alpaca/server.mjs'),false);
 assert.equal(existsSync('ui/alpaca/.env'),false);
 assert.doesNotMatch(content('main.mjs'),/submit_order|trade_updates|ALPACA_SECRET_KEY/);
});

test('launch, demo, native quotes and feed changes stay isolated from Schwab',async()=>{
 const ids=new Map([...content('index.html').matchAll(/id="([^"]+)"/g)].map(m=>[m[1],node()]));
 function node(){return {value:'',style:{},setAttribute(){},append(){},replaceChildren(){},querySelectorAll(){return [];}};}
 for(const [k,v] of Object.entries({side:'P',width:'10',qty:'1',delta:'10',fee:'0.5',nativeFeed:'opra'})) ids.get(k).value=v;
 const entries=new Map([['thinkandwin.shadow.v1','existing']]),calls=[];
 const demo=(await import('../ui/alpaca/demo.mjs')).default;
 let respond;
 globalThis.document={getElementById:id=>ids.get(id),createElementNS:node};
 globalThis.window={localStorage:{getItem:k=>entries.get(k)??null,setItem:(k,v)=>entries.set(k,v)},
   __TAURI__:{core:{invoke:(name,args)=>{calls.push([name,args]);return new Promise(r=>respond=r);}}}};
 try{
   await import('../ui/alpaca/main.mjs');
   assert.equal(ids.get('contractCount').textContent,'14');
   assert.equal(calls.length,0);
   assert.match(ids.get('journalSource').textContent,/Synthetic/);
   const opra={...demo,broker:'alpaca',source:{provider:'Alpaca',feedRequested:'opra'},
     rows:demo.rows.map(r=>({...r,feed:'opra'}))};
   const stale=ids.get('nativeFetch').onclick();
   ids.get('nativeFeed').onchange();
   respond(opra);
   await stale;
   assert.match(ids.get('journalSource').textContent,/Synthetic/);
   const fresh=ids.get('nativeFetch').onclick();
   respond(opra);
   await fresh;
   assert.match(ids.get('journalSource').textContent,/Native/);
   assert.equal(entries.size,3);
   assert.equal(entries.get('thinkandwin.shadow.v1'),'existing');
   assert.deepEqual(calls,Array(2).fill(['alpaca_chain',{broker:'alpaca',feed:'opra'}]));
   const originalEntries=[...entries];
   const authCalls=[];
   window.__TAURI__.core.invoke=async(command,args)=>{
     authCalls.push([command,Object.keys(args).sort()]);
     assert.equal(args.broker,'alpaca');
     if(command==='alpaca_save_keys'){
       assert.equal(args.keyId,'fixture-id');
       assert.equal(args.secret,'fixture-secret');
       assert.equal(ids.get('keySecret').value,'');
     }
     return false;
   };
   const click=id=>ids.get(id).onclick();
   ids.get('connection').open=true;
   await ids.get('connection').ontoggle();
   assert.match(ids.get('keyStatus').textContent,/No paper keys/);
   await click('keySave');
   assert.equal(authCalls.length,1);
   ids.get('keyId').value='fixture-id';
   ids.get('keySecret').value='fixture-secret';
   ids.get('nativeAuto').checked=true;
   await click('keySave');
   assert.equal(ids.get('keyId').value,'');
   assert.equal(ids.get('nativeAuto').checked,false);
   assert.match(ids.get('keyStatus').textContent,/Saved locally/);
   await click('feedCheck');
   assert.match(ids.get('nativeStatus').textContent,/OPRA.*No same-day/);
   globalThis.confirm=()=>false;
   await click('keyForget');
   assert.equal(authCalls.length,3);
   globalThis.confirm=()=>true;
   await click('keyForget');
   assert.match(ids.get('keyStatus').textContent,/removed/);
   assert.deepEqual(authCalls,[
     ['alpaca_key_status',['broker']],['alpaca_save_keys',['broker','keyId','secret']],
     ['alpaca_check_feed',['broker','feed']],['alpaca_forget_keys',['broker']]
   ]);
   ids.get('keyId').value='fixture-id';
   ids.get('keySecret').value='fixture-secret';
   window.__TAURI__.core.invoke=async()=>{throw Error('fixture-secret');};
   await click('keySave');
   assert.equal(ids.get('keySecret').value,'');
   assert.doesNotMatch(ids.get('keyStatus').textContent,/fixture/);
   assert.deepEqual([...entries],originalEntries);
   window.__TAURI__.core.invoke=(cmd,args)=>{calls.push([cmd,args]);return new Promise(r=>respond=r);};
   ids.set('alpacaPaper',node());ids.set('alpacaStatus',node());
   await import('../ui/alpaca-launch.js');
   const launch=ids.get('alpacaPaper').onclick();
   respond();
   await launch;
   assert.deepEqual(calls.at(-1),['open_alpaca_paper',{}]);
 }finally{ delete globalThis.confirm;delete globalThis.document;delete globalThis.window; }
});
