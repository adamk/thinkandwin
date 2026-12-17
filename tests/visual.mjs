import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
class Element{
  children=[];
  append(...items){this.children.push(...items);}
  replaceChildren(){this.children=[];}
  setAttribute(k,v){this[k]=v;}
}
for(const side of ['P','C'])test('spread visual and blocked wide quotes '+side,()=>{
  let expire;
  const box=new Element(),ctx={window:{},document:{createElement:()=>new Element(),createElementNS:()=>new Element()},clearTimeout(){},setTimeout(fn){expire=fn;}};
  runInNewContext(['common','costs','book','payoff','spread-visual'].map(f=>readFileSync('ui/'+f+'.js','utf8')).join('\n'),ctx);
  const leg=(strike,bid,ask)=>({strike,bid,ask,side,time:1000,symbol:'SPXW  261217'+side+String(strike*1000).padStart(8,'0')});
  const a=leg(7300,50,57.8),b=leg(side==='P'?7290:7310,40,44.4);
  const chain={date:'2026-12-17',quotes:[a,b]};
  const p=ctx.paperPair(chain,a.symbol,b.symbol,1000);
  assert.match(ctx.quoteIssue(p),/17.80.*10.00/);
  ctx.window.spreadVisual(()=>box,chain,p,1,p.credit,true);
  const [info,chart]=box.children;
  assert.match(info.children.map(e=>e.textContent).join(' '),/5.60.*17.80.*11.700.*12.20.*Blocked/);
  const [label,,slider]=chart.children;
  assert.match(label.textContent,/\$0\.00/);
  slider.value=b.strike;slider.oninput();assert.match(label.textContent,/-\$440\.00/);
  slider.value=a.strike;slider.oninput();assert.match(label.textContent,/\$560\.00/);
  expire();assert.ok(box.hidden);
  const position={short:a.symbol,long:b.symbol,qty:10,credit:1000,pending:true};
  ctx.window.positionPayoff(box,position);
  assert.match(box.children[0].children[1].textContent,/hypothetical/);
  position.pending=false;position.qty=5;position.credit=1500;
  ctx.window.positionPayoff(box,position);
  const [title,,control]=box.children[1].children;
  control.value=a.strike;control.oninput();
  assert.match(title.textContent,/\$75\.00/);
  ctx.window.positionPayoff(box,position);
  assert.equal(box.children[1].children[2],control);
  ctx.window.positionPayoff(box,null);
  assert.ok(box.hidden);assert.equal(box.children.length,0);
});
