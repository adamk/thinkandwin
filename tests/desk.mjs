import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('snapshot desk only polls on request and stops after one target fill',async()=>{
  const read=name=>readFileSync('ui/'+name,'utf8');
  const fields={};
  function node(){return {value:'',setAttribute(){},append(){},replaceChildren(){this.value='';}};}
  for(const [,id] of read('index.html').matchAll(/\bid="?([\w-]+)/g)) fields[id]=node();
  for(const [id,v] of Object.entries({paperFee:'2.50',paperCap:'2000',take:'50',multiple:'2'}))
    fields[id].value=v;
  const el=id=>fields[id];
  let poll,requests=0;
  const storage=new Map();
  const ids=['SPXW  261216P06800000','SPXW  261216P06780000'];
  let now=1797436800000;
  class Clock extends Date {static now(){return now;}}
  async function invoke(name){
    assert.equal(name,'schwab_snapshot');
    requests++;
    return {date:'2026-12-16',received:now,quotes:ids.map((symbol,i)=>{
      const bid=i?1:requests===1?2:1.3;
      return {symbol,side:'P',strike:i?6780:6800,bid,ask:bid+.1,time:now};
    })};
  }
  const ctx={el,window:{__TAURI__:{core:{invoke}}},dollars:c=>String(c/100),
    Date:Clock,Option:class{},document:{getElementById:el,createElement:node},
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
    setInterval:(fn,ms)=>{assert.equal(ms,10000);poll=fn;return 1;},
    clearInterval:()=>{poll=null;},setTimeout(){},clearTimeout(){}};
  runInNewContext(['book.js','dashboard.js','market.js','paper.js'].map(read).join('\n'),ctx);
  assert.equal(requests,0);
  await fields.fetchChain.onclick();
  fields.paperShort.value=ids[0];
  fields.paperShort.onchange();
  fields.paperLong.value=ids[1];
  fields.paperLong.onchange();
  fields.paperOpen.onclick();
  assert.equal(fields.watch.disabled,false);
  assert.ok(!poll);
  fields.watch.checked=true;
  fields.watch.onchange();
  now+=10000;
  fields.fetchChain.click=fields.fetchChain.onclick;
  poll();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests,2);
  assert.equal(poll,null);
  assert.equal(fields.watch.checked,false);
  assert.equal(fields.tradeCount.textContent,1);
  assert.equal(fields.realized.textContent,'47.5');
  assert.match(fields.paperHistory.textContent,/Target/);
});
