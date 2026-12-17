import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

test('manual exit marks expire, require price-bound confirmation and prevent duplicate clicks',async()=>{
  const node=()=>({children:[],append(...v){this.children.push(...v)},replaceChildren(){this.children=[]}});
  const fields={},el=id=>fields[id]??=node();
  const now=Date.now(),calls=[];
  const quotes=[6900,6880].map((strike,i)=>({symbol:'SPXW  261216P0'+strike+'000',strike,side:'P',bid:i?.20:.45,ask:i?.25:.50,time:now}));
  const fill={short:quotes[0].symbol,long:quotes[1].symbol,credit:70,width:2000};
  const invoke=async(cmd,args)=>{
    if(cmd==='schwab_snapshot')return {date:'2026-12-16',quotes};
    calls.push({cmd,args});
  };
  const window={__TAURI__:{core:{invoke}},syncMonitor:async()=>{},loadPortfolio:async()=>{}};
  let expiry;
  const ctx={window,el,document:{createElement:node},dollars:n=>String(n/100),clearTimeout(){},setTimeout(fn,ms){if(ms!==10000)expiry=fn;}};
  runInNewContext(['book','position'].map(n=>readFileSync('ui/'+n+'.js','utf8')).join('\n'),ctx);
  async function show(){
    window.renderPosition({suffix:'1234',management:{fill}},{key:'v1'});
    await new Promise(setImmediate);
    const [,stats,,form]=el('spreadPanel').children;
    assert.deepEqual(stats.children.map(col=>col.children[0].textContent),['40','57.1%','0.30']);
    const [,,label,use,,,code,send]=form.children;
    use.onclick();
    code.value='CLOSE 1234 0.30';code.oninput();
    assert.equal(send.disabled,false);
    return {send,price:label.children[0],code};
  }
  const first=await show();
  first.price.value='0.35';first.price.oninput();
  assert.equal(first.code.value,'');
  assert.equal(first.send.disabled,true);
  const second=await show();
  expiry();await second.send.onclick();
  assert.equal(calls.length,0);
  const {send}=await show();
  await Promise.all([send.onclick(),send.onclick()]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].cmd,'manual_close');
  assert.equal(calls[0].args.key,'v1');
  assert.equal(calls[0].args.limit,30);
  window.renderPosition();
  assert.equal(el('spreadPanel').hidden,true);
});

test('Live scales out only the confirmed quantity, invalidates edits and locks pending closes',async()=>{
  const node=tag=>({tag,children:[],append(...xs){this.children.push(...xs)},replaceChildren(){this.children=[]}});
  const fields={},el=id=>fields[id]??=node();
  const quotes=[6900,6890].map((strike,i)=>({symbol:'SPXW  261216P0'+strike+'000',strike,side:'P',bid:i?.20:.45,ask:i?.25:.50,time:Date.now()}));
  const fill={short:quotes[0].symbol,long:quotes[1].symbol,width:1000,credit:70,quantity:20,opened:30,gross:2115,closedDebit:350,closeRequested:30,closeFilled:10,closeId:'12'};
  const calls=[];
  const window={__TAURI__:{core:{invoke:async(cmd,args)=>{
    if(cmd==='schwab_snapshot')return {date:'2026-12-16',quotes};
    calls.push({cmd,args});
  }}},syncMonitor:async()=>{},loadPortfolio:async()=>{}};
  const ctx={window,el,document:{createElement:node},dollars:n=>String(n/100),clearTimeout(){},setTimeout(){}};
  runInNewContext(['book','position'].map(n=>readFileSync('ui/'+n+'.js','utf8')).join('\n'),ctx);
  const show=async working=>{
    window.renderPosition({suffix:'1234',management:{fill:{...fill,working}}},{});
    await new Promise(setImmediate);
    const panel=el('spreadPanel').children;
    assert.equal(panel[1].children[0].children[0].textContent,'810');
    assert.match(panel[3].textContent,/10 of 30 closed · 20 open .*355/);
    return panel.find(x=>x.tag==='details');
  };
  assert.equal(await show(true),undefined);
  const form=await show(false);
  const [,,size,,use,summary,,code,send]=form.children,count=size.children[0];
  assert.equal(count.max,'20');
  use.onclick();
  for(const n of [0,21,2.5]){
    count.value=String(n);count.oninput();code.value='CLOSE 1234 '+n+' 0.30';code.oninput();
    assert.equal(send.disabled,true);
  }
  count.value='5';count.oninput();code.value='CLOSE 1234 5 0.30';code.oninput();
  assert.equal(send.disabled,false);
  count.value='7';count.oninput();
  assert.equal(code.value,'');assert.equal(send.disabled,true);
  assert.match(summary.textContent,/Cost 210 .*283.5.*\n.*13 still open/);
  code.value='CLOSE 1234 7 0.30';code.oninput();
  await Promise.all([send.onclick(),send.onclick()]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].args.quantity,7);
  assert.equal(calls[0].args.fill.quantity,20);
});
