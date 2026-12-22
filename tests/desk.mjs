import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

for(const side of ['P','C']) test(side+' ticket pairs exact wing, previews and monitors until target',async()=>{
  const read=name=>readFileSync('ui/'+name,'utf8');
  const fields={};
  function node(){return {value:'',setAttribute(){},append(){},replaceChildren(){this.value='';}};}
  for(const [,id] of readFileSync('tests/fixtures/legacy.html','utf8').matchAll(/\bid="?([\w-]+)/g)) fields[id]=node();
  for(const [id,v] of Object.entries({paperSide:side,spreadWidth:'20',paperFee:'2.50',paperCap:'2000',take:'50',multiple:'2'}))
    fields[id].value=v;
  const el=id=>fields[id];
  let poll,requests=0,expire;
  const storage=new Map();
  const wing=side==='P'?6780:6820;
  const ids=[6800,wing].map(k=>'SPXW  261216'+side+'0'+k+'000');
  let now=1797436800000;
  class Clock extends Date {static now(){return now;}}
  async function invoke(name){
    assert.equal(name,'schwab_snapshot');
    requests++;
    return {date:'2026-12-16',received:now,quotes:ids.map((symbol,i)=>{
      const bid=i?1:requests===1?2:requests===2?1.7:1.3;
      return {symbol,side,delta:(side==='P'?-1:1)*.10,strike:i?wing:6800,bid,ask:bid+.1,time:now};
    })};
  }
  const ctx={el,window:{scrollTo(){},__TAURI__:{core:{invoke}}},dollars:c=>String(c/100),
    Date:Clock,Option:class{},document:{getElementById:el,createElement:node},
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
    setInterval:(fn,ms)=>{assert.equal(ms,10000);poll=fn;return 1;},
    clearInterval:()=>{poll=null;},setTimeout(fn,ms){if(ms===15000)expire=fn;},clearTimeout(){}};
  runInNewContext(['book.js','dashboard.js','costs.js','market.js','paper.js'].map(name=>name==='paper.js'?read(name).split('(() => {')[0]:read(name)).concat(readFileSync('tests/fixtures/legacy-desk.js','utf8'),readFileSync('tests/fixtures/legacy-tabs.js','utf8')).join('\n'),ctx);
  assert.equal(requests,0);
  fields.practiceTab.onclick();
  assert.equal(fields.market.hidden,true);
  assert.equal(fields.practice.hidden,false);
  assert.equal(fields.replayLink.hidden,false);
  fields.deskTab.onclick();
  assert.equal(fields.entryPanel.hidden,false);
  fields.fetchChain.click=fields.fetchChain.onclick;
  fields.pick10.onclick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests,1);
  assert.equal(fields.paperShort.value,'6800');
  assert.match(fields.deltaInfo.textContent,/Selected for 10/);
  assert.equal(fields.paperLong.value,String(wing));
  assert.equal(fields.netCredit.textContent,'0.90');
  assert.equal(fields.maxRisk.textContent,'1912.5');
  assert.equal(fields.maxRoc.textContent,'4.58%');
  assert.equal(fields.targetDebit.textContent,'0.45');
  assert.equal(fields.stopDebit.textContent,'1.80');
  assert.equal(storage.size,0);
  fields.spreadWidth.value='10'; fields.spreadWidth.oninput();
  assert.equal(fields.paperOpen.disabled,true);
  assert.match(fields.pairInfo.textContent,/No matching/);
  fields.spreadWidth.value='20'; fields.spreadWidth.oninput();
  fields.paperCap.value='1900'; fields.paperCap.oninput();
  assert.equal(fields.paperOpen.disabled,true);
  assert.equal(fields.maxRisk.textContent,'1912.5');
  fields.paperCap.value='2000'; fields.paperCap.oninput();
  assert.equal(fields.paperOpen.disabled,false);
  fields.watch.checked=false;
  fields.watch.onchange();
  assert.ok(!poll);
  fields.paperOpen.onclick();
  assert.equal(fields.paperClose.hidden,false);
  assert.equal(fields.entryPanel.hidden,true);
  fields.practiceTab.onclick();
  assert.equal(fields.replayLink.hidden,true);
  assert.match(fields.practiceNotice.textContent,/Monitoring continues/);
  assert.equal(fields.watch.checked,true);
  assert.ok(poll);
  now+=10000;
  fields.fetchChain.click=fields.fetchChain.onclick;
  poll();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests,2);
  assert.equal(fields.fillModel.disabled,true);
  assert.equal(fields.closeDebit.textContent,'0.80');
  assert.equal(fields.openNet.textContent,'7.5');
  assert.equal(fields.captured.textContent,'11.1%');
  assert.equal(fields.liveMark.hidden,false);
  now+=15000;
  expire();
  assert.equal(fields.openNet.textContent,'—');
  assert.equal(fields.captured.textContent,'—');
  assert.equal(fields.closeDebit.textContent,'—');
  assert.equal(fields.paperClose.disabled,true);
  poll();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests,3);
  assert.equal(fields.replayLink.hidden,false);
  fields.deskTab.onclick();
  assert.equal(fields.market.hidden,false);
  assert.equal(fields.entryPanel.hidden,false);
  assert.equal(fields.paperClose.hidden,true);
  assert.equal(fields.liveMark.hidden,true);
  assert.equal(fields.openNet.textContent,'—');
  assert.equal(poll,null);
  assert.equal(fields.watch.checked,false);
  assert.equal(fields.tradeCount.textContent,1);
  assert.equal(fields.realized.textContent,'47.5');
  assert.match(fields.paperHistory.textContent,/Target/);
});

test('TP and SL show premium points and signed P&L after fees',()=>{
  const summary=runInNewContext(readFileSync('ui/dashboard.js','utf8')+'\nexitSummary');
  const fmt=c=>(c/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
  const p={credit:7000,target:1750,stop:14000,fee:0};
  assert.equal(summary(p,fmt),'TP 0.175 (+$52.50) · SL 1.40 (-$70.00)');
  assert.equal(summary({...p,fee:250},fmt),'TP 0.175 (+$50.00) · SL 1.40 (-$72.50)');
  assert.equal(summary({...p,target:1875,stop:10000},fmt),'TP 0.1875 (+$51.25) · SL 1.00 (-$30.00)');
  assert.equal(summary({...p,stop:0},fmt),'Open · Manual exit');
});
