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
