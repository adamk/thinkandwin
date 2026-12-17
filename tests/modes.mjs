import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const read=name=>readFileSync('ui/'+name,'utf8');

test('thinkandwin exposes only Paper and Live and boots in simulation',()=>{
  const html=read('index.html');
  const nav=html.match(/<nav[^>]*>([\s\S]*?)<\/nav>/)[1];
  assert.deepEqual([...nav.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(m=>m[1]),['Paper','Live']);
  assert.equal(html.match(/<main /g).length,2);
  assert.doesNotMatch(html,/practiceTab|deskTab|paperOpen|src="(?:app|picker|chain)\.js"/);
  assert.match(html,/<title>thinkandwin<\/title>/);
  assert.match(html,/<strong>thinkandwin<\/strong>/);
  assert.match(html,/Developed by .*Foxchase Trading/);
  const config=JSON.parse(readFileSync('src-tauri/tauri.conf.json','utf8'));
  assert.equal(config.productName,'thinkandwin');
  assert.equal(config.app.windows[0].title,'thinkandwin');
  assert.equal(config.identifier,'app.thinkandwin.desktop');
  assert.equal(config.bundle.publisher,'Foxchase Trading');
  const keys=[...html.matchAll(/\bid="?([\w-]+)/g)].map(m=>m[1]);
  assert.equal(new Set(keys).size,keys.length);
});

function harness(saved){
  const calls=[],fields={},savedBytes=JSON.stringify(saved);
  const el=id=>fields[id]??={value:'',setAttribute(){},replaceChildren(){},querySelector(){return el('summary');}};
  const storage=new Map([['thinkandwin.shadow.v1',savedBytes],['thinkandwin.snapshots.v1',JSON.stringify({
    version:1,position:null,closed:[{shortId:'SPXW  261216P06900000',longId:'SPXW  261216P06890000',
    width:100000,credit:10000,fee:0,opened:1,received:1,shortTime:1,longTime:1,risk:90000,target:0,stop:0,
    closed:2,reason:'Manual',debit:5000,pnl:5000}]
  })],['thinkandwin.replay.v1','untouched'],['thinkandwin.paper.v1','untouched']]);
  const before=new Map(storage);
  let finish;
  const window={scrollTo(){},__TAURI__:{core:{invoke(cmd){
    calls.push(cmd);
    if(cmd==='schwab_snapshot')return new Promise(resolve=>finish=resolve);
    throw Error('Unavailable');
  }}}};
  runInNewContext(['book','dashboard','paper','costs','simulated','shadow','portfolio','tabs'].map(n=>read(n+'.js')).join('\n'),
    {window,el,dollars:String,document:{getElementById:el},setTimeout,clearTimeout,
      localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
  return {el,window,calls,storage,before,reply:()=>finish({date:'2026-12-16',quotes:[]})};
}

test('restores both journals without migration, discards late quotes and cannot submit across modes',async()=>{
  const {el,window,calls,storage,before,reply}=harness({order:null,history:['Previous simulation']});
  assert.equal(el('portfolio').hidden,true);
  assert.equal(el('shadow').hidden,false);
  assert.equal(el('shHistory').textContent,'Previous simulation');
  assert.match(el('paperHistory').textContent,/Manual/);
  assert.equal(el('export').disabled,false);
  const pending=el('shFetch').onclick();
  el('liveTab').onclick();el('liveTab').onclick();
  assert.match(el('modeBadge').textContent,/Real Schwab/);
  assert.match(el('brokerStatus').textContent,/unavailable/);
  await el('shFetch').onclick();
  el('paperTab').onclick();
  await window.loadPortfolio();
  reply();await pending;
  assert.match(el('shStatus').textContent,/Fetch real quotes/);
  assert.deepEqual(calls,['schwab_snapshot','account_dashboard']);
  assert.deepEqual(storage,before);
});

test('unreadable Paper journal disables execution without clearing history or blocking Live',()=>{
  const {el,storage,before}=harness({order:null,history:null});
  assert.equal(el('shFetch').disabled,true);
  assert.equal(el('shSubmit').hidden,true);
  el('liveTab').onclick();
  assert.equal(el('portfolio').hidden,false);
  assert.deepEqual(storage,before);
});
