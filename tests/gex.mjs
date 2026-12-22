import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync('ui/gex.js','utf8');
const settle=()=>new Promise(r=>setImmediate(r));
function harness(){
  const fields={},calls=[],timers=new Map(),store=new Map();
  const node=()=>({children:[],hidden:false,append(x){this.children.push(x);},replaceChildren(){this.children=[];}});
  const el=id=>fields[id]??=node();
  el('portfolio').hidden=true;
  let now=Date.UTC(2026,11,17,18),provider=()=>({spot:7181,net:-12.25,positive:7200,negative:null,time:now});
  const window={__TAURI__:{core:{invoke(cmd,{index}){
    assert.equal(cmd,'local_gex');calls.push(index);return provider(index);
  }}}};
  const document={createElement:node,addEventListener(_,fn){this.change=fn;}};
  runInNewContext(source,{el,window,document,localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)},
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);},
    Date:class extends Date{static now(){return now;}}});
  return {window,el,calls,store,document,timers,provide:f=>provider=f,advance:n=>now+=n,
    open(){el('gexPanel').open=true;el('gexPanel').ontoggle();},
    toggle(value){el('gexEnable').checked=value;el('gexEnable').onchange();},
    text:()=>el('gexRows').children.flatMap(row=>row.children.map(x=>x.textContent)).join(' ')};
}
test('GEX is opt-in, labeled, hidden in Live, expires and pauses without trading calls',async()=>{
  const h=harness();h.open();assert.deepEqual(h.calls,[]);
  h.toggle(true);await settle();
  assert.deepEqual(h.calls,['SPX','NDX']);
  assert.match(h.text(),/SPX · Unverified local 7,181 -12.25 7,200 —/);
  h.el('portfolio').hidden=false;h.window.renderGex();
  assert.match(h.text(),/Unverified local data hidden in Live/);assert.doesNotMatch(h.text(),/7,181|-12\.25|7,200/);
  h.el('portfolio').hidden=true;h.window.renderGex();assert.match(h.text(),/7,181/);
  assert.ok([...h.timers.values()].includes(30000));
  h.advance(90000);h.window.renderGex();assert.doesNotMatch(h.text(),/7,181/);assert.match(h.text(),/Stale/);
  h.el('gexPanel').open=false;h.el('gexPanel').ontoggle();
  assert.equal(h.timers.size,0);assert.equal(h.text(),'');
  h.toggle(false);h.open();assert.equal(h.calls.length,2);
});
test('failed rows are isolated, demo numbers never shown on Live',async()=>{
  const h=harness();
  h.provide(index=>{
    if(index==='NDX')throw 'private provider details';
    return {spot:6000,net:32,positive:null,negative:5980,synthetic:true,time:Date.UTC(2026,11,17,18)};
  });
  h.open();h.toggle(true);await settle();
  assert.match(h.text(),/Demo · Unverified local 6,000/);assert.match(h.text(),/Unavailable/);assert.doesNotMatch(h.text(),/private/);
  h.el('portfolio').hidden=false;h.window.renderGex();
  assert.match(h.text(),/Unverified local data hidden in Live/);assert.doesNotMatch(h.text(),/6,000|\+32|5,980/);
  h.document.hidden=true;h.document.change();assert.equal(h.timers.size,0);
});
test('GEX disclosure identifies the unauthenticated local boundary',()=>{
  const html=readFileSync('ui/index.html','utf8');
  assert.match(html,/fixed local endpoint is not authenticated; values are unverified and hidden in Live/);
  assert.match(html,/Display only in Paper; hidden in Live/);
});
test('disable discards late replies and skips the second request',async()=>{
  const h=harness();let finish;
  h.provide(()=>new Promise(r=>finish=r));
  h.open();h.toggle(true);await h.el('gexRefresh').onclick();
  h.toggle(false);finish({});await settle();
  assert.deepEqual(h.calls,['SPX']);assert.equal(h.text(),'');assert.equal(h.timers.size,0);
});
