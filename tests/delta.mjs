import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const load=name=>readFileSync('ui/'+name+'.js','utf8');
const match=runInNewContext(load('book')+'\n'+load('paper').split('(() => {')[0]+'\nmatchDelta');
for(const side of ['C','P']) test(side+' nearest absolute delta needs exact fresh wing and valid sign',()=>{
  const d=side==='P'?-1:1;
  const quotes=[.16,.14,.11,.09,.05].map((delta,i)=>{
    const strike=6900+d*5*(i+1);
    return {side,strike,delta:d*delta,time:99000,bid:2-i*.2,ask:2.1-i*.2,
      symbol:'SPXW  261216'+side+'0'+strike+'000'};
  });
  const find=()=>match({spot:6900,date:'2026-12-16',quotes},side,5,10,100000)?.strike;
  assert.equal(find(),6900+d*20);
  quotes[4].time=80000;
  assert.equal(find(),6900+d*15);
  quotes[2].delta=-d*.1;
  assert.equal(find(),undefined);
  quotes[2].delta=null;
  assert.equal(find(),undefined);
});

test('Paper midpoint skips zero credit, stays within tolerance and refuses unusable pairs',()=>{
 const q=(strike,delta,bid,ask)=>({side:'P',strike,delta,time:99000,bid,ask,symbol:'SPXW  261216P0'+strike+'000'});
 const quotes=[q(6900,-.10,.05,.10),q(6890,-.04,.05,.10),q(6905,-.12,.50,.55),q(6895,-.06,.20,.25)];
 const find=()=>match({date:'2026-12-16',quotes},'P',10,10,100000,'Mid')?.strike;
 assert.equal(find(),6905);
 quotes[2].delta=-.14;
 assert.equal(find(),undefined);
 quotes[0].bid=.20;quotes[0].ask=.25;
 assert.equal(find(),6900);
});

for(const side of ['P','C'])test(side+' manual strike identifies each missing leg without substituting another pair',()=>{
 const resolve=runInNewContext(load('book')+'\nticketLegs');
 const d=side==='P'?-1:1;
 const quotes=[0,5,15].map((x,i)=>{
   const strike=6900+d*x;
   return {side,strike,symbol:'SPXW  261216'+side+'0'+strike+'000',bid:2-i*.25,ask:2.05-i*.25,time:99000};
 });
 const find=(k,t=100000)=>resolve({date:'2026-12-16',quotes},side,k,10,t);
 assert.throws(()=>find(6900),e=>e.message.includes('long '+(6900+d*10))&&e.message.includes((6900+d*5)+' / '+(6900+d*15)));
 assert.throws(()=>find(6900-d*5),/No quote for short/);
 assert.throws(()=>find(6900,120000),e=>!e.message.includes('Nearby'));
 assert.throws(()=>find(0),/Enter a whole-number/);
 assert.equal(find(6900+d*5).long,quotes[2].symbol);
});
