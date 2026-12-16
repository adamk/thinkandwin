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
