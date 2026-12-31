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
   const clock=Date.now;
   try{
     Date.now=()=>Date.parse(opra.capturedAt)+15000;
     ids.get('paperEntry').onclick();
     assert.match(ids.get('paperNotice').textContent,/Refresh Alpaca quotes/);
     Date.now=()=>Date.parse(opra.capturedAt);
     const failed=ids.get('nativeFetch').onclick();
     respond({...opra,broker:'schwab'});
     await failed;
     ids.get('paperEntry').onclick();
     assert.match(ids.get('paperNotice').textContent,/Refresh Alpaca quotes/);
     assert.deepEqual([...entries],originalEntries);
   }finally{Date.now=clock;}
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
   const picker={...node(),dataset:{current:'schwab'}};
   ids.set('brokerSelector',picker);ids.set('brokerSwitchStatus',node());
   ids.set('portfolio',{hidden:true});
   await import('../ui/alpaca-launch.js');
   assert.equal(picker.value,'schwab');
   picker.value='alpaca';
   const launch=picker.onchange();
   assert.equal(picker.value,'schwab');
   assert.equal(picker.disabled,true);
   respond();
   await launch;
   assert.deepEqual(calls.at(-1),['open_alpaca_paper',{}]);
   assert.equal(picker.disabled,false);
   assert.deepEqual([...entries],originalEntries);
 }finally{ delete globalThis.confirm;delete globalThis.document;delete globalThis.window; }
});

test('broker switch is focus-only, locks outgoing Live entries and recovers from errors',async()=>{
  const {runInNewContext}=await import('node:vm');
  for(const home of ['schwab','alpaca']){
    const main=home==='schwab',destination=main?'alpaca':'schwab';
    const ids={brokerSelector:{dataset:{current:home}},brokerSwitchStatus:{},portfolio:{hidden:false}};
    const picker=ids.brokerSelector,calls=[];
    let finish,locks=0;
    const window={entryArm:{lock(){locks++;}},__TAURI__:{core:{invoke(cmd,args){
      calls.push([cmd,JSON.stringify(args)]);
      return new Promise((resolve,reject)=>{finish={resolve,reject};});
    }}}};
    runInNewContext(readFileSync('ui/alpaca-launch.js','utf8'),{document:{getElementById:id=>ids[id]},window});
    const select=value=>{picker.value=value;return picker.onchange();};
    assert.equal(picker.value,home);
    await select('unknown');await select(home);
    assert.equal(calls.length,0);
    const first=select(destination);
    await select(destination);
    assert.equal(picker.disabled,true);
    assert.deepEqual(calls,[main?['open_alpaca_paper','{}']:['focus_main_window','{"broker":"alpaca"}']]);
    assert.equal(locks,main?1:0);
    finish.reject(Error('private error'));await first;
    assert.equal(picker.value,home);
    assert.equal(picker.disabled,false);
    assert.match(ids.brokerSwitchStatus.textContent,/Could not/);
    assert.doesNotMatch(ids.brokerSwitchStatus.textContent,/private error/);
    const next=select(destination);
    finish.resolve();await next;
    assert.equal(ids.brokerSwitchStatus.textContent,'');
    assert.equal(picker.value,home);
    assert.equal(calls.length,2);
    const html=main?readFileSync('ui/index.html','utf8'):content('index.html');
    assert.ok(html.includes('data-current="'+home+'"'));
    assert.match(html,/alpaca-launch\.js/);
    assert.equal((html.match(/id="brokerSelector"/g)||[]).length,1);
  }
});

test('single window keeps monitoring visible and redacts credentials during switches',async()=>{
  const {runInNewContext}=await import('node:vm');
  const picker={dataset:{current:'schwab'}},status={},body={},password={value:'fixture'};
  const alarm={hidden:false,classList:{contains:name=>name==='monitorAlarm'}};
  const ids={brokerSelector:picker,brokerSwitchStatus:status,exitBar:alarm,portfolio:{hidden:false}};
  let locks=0,invocations=0,paper=false;
  const window={entryArm:{lock(){locks++;}},paperMonitoringActive:()=>paper,
    __TAURI__:{core:{async invoke(command){
      assert.equal(body.inert,true);
      assert.equal(command,'open_alpaca_paper');
      invocations++;
      throw 'Schwab monitoring active';
    }}}};
  const document={body,getElementById:id=>ids[id],querySelectorAll:()=>[password]};
  runInNewContext(readFileSync('ui/alpaca-launch.js','utf8'),{window,document});
  const select=()=>{picker.value='alpaca';return picker.onchange();};
  await select();
  alarm.hidden=true;paper=true;await select();
  assert.equal(invocations,0);
  assert.equal(locks,0);
  paper=false;await select();
  assert.equal(locks,1);
  assert.equal(invocations,1);
  assert.equal(password.value,'');
  assert.equal(body.inert,false);
  assert.equal(picker.disabled,false);
  assert.equal(picker.value,'schwab');
  assert.match(status.textContent,/Live monitoring/);
});
