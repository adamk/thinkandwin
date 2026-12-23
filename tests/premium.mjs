import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read=file=>readFileSync('ui/'+file+'.js','utf8');
const core=read('costs')+'\n'+read('premium');
const bench=runInNewContext(core+'\npremiumBench');
const now=Date.parse('2026-12-23T15:02:30Z');
function quote(side,strike,delta,bid,time=now-250){
  return {side,strike,delta,bid,ask:bid+.05,time,symbol:'SPXW  261223'+side+String(strike*1000).padStart(8,'0')};
}
function chain(){
  return {date:'2026-12-23',received:now,spot:7301.5,quotes:[
    quote('P',7240,-.10,2),quote('P',7220,-.06,.6),
    quote('C',7360,.102,1),quote('C',7380,.052,.4)
  ]};
}
test('natural credits, actual distances and matched 20-point IC from one chain',()=>{
  const data=chain(),before=structuredClone(data),frame=bench.measure(data,now);
  assert.equal(frame.slot,600);
  assert.equal(frame.rows.P10.credit,135);
  assert.equal(frame.rows.C10.credit,55);
  assert.equal(frame.rows.I10.credit,190);
  assert.equal(frame.rows.P10.dist,61.5);
  assert.equal(frame.rows.C10.dist,58.5);
  assert.equal(frame.rows.I5,null);
  assert.deepEqual(JSON.parse(JSON.stringify(bench.credits(frame))),{P10:135,C10:55,I10:190});
  assert.deepEqual(data,before);
});
test('no book reconstruction from targeted replies, missing spot or wrong ET session',()=>{
  for(const patch of [{targeted:true},{spot:null},{date:'2026-12-22'},{received:now+1},{received:now-5000}]){
    assert.equal(bench.measure({...chain(),...patch},now),null);
  }
  const duplicate=chain();duplicate.quotes.push(duplicate.quotes[0]);
  assert.equal(bench.measure(duplicate,now),null);
  for(const hour of [14,21]){
    const t=Date.UTC(2026,11,23,hour);
    assert.equal(bench.measure({...chain(),received:t},t),null);
  }
});
test('ineligible legs leave a gap instead of a false zero',()=>{
  for(const patch of [{time:now-5000},{time:now+1},{time:now-1751},{symbol:'SPXW  261224P07220000'},
    {ask:.15},{askSize:0},{ask:2},{bid:0},{ask:1.123}]){
    const data=chain();Object.assign(data.quotes[1],patch);
    const rows=bench.measure(data,now).rows;
    assert.equal(rows.P10,null);
    assert.equal(rows.I10,null);
    assert.equal(rows.C10.credit,55);
  }
});
test('two fresh verticals do not guarantee a synchronous package',()=>{
  const data=chain();
  data.quotes[0].time=data.quotes[1].time=now-1751;
  const r=bench.measure(data,now).rows;
  assert.ok(r.P10&&r.C10);
  assert.equal(r.I10,null);
  data.quotes[0].time=data.quotes[1].time=now-1750;
  assert.equal(bench.measure(data,now).rows.I10.credit,190);
});
test('nearest OTM short within two delta points, ties go farther out',()=>{
  const data=chain();
  data.quotes[0].delta=-.079;
  assert.equal(bench.measure(data,now).rows.P10,null);
  data.quotes[0].delta=-.08;
  data.quotes.push(quote('P',7245,-.12,3),quote('P',7225,-.04,.9));
  assert.equal(bench.measure(data,now).rows.P10.short,7240);
  data.quotes[2].delta=-.1;
  assert.equal(bench.measure(data,now).rows.C10,null);
  data.quotes[4].delta=-.101;
  assert.equal(bench.measure(data,now).rows.P10.short,7245);
  data.spot=7239;
  assert.equal(bench.measure(data,now).rows.P10,null);
});
test('60 prior full trading days, no same-day or early-close observations',()=>{
  const prior=bench.priorDays('261228');
  assert.equal(prior.length,60);
  assert.equal(new Set(prior).size,60);
  assert.equal(prior[0],'261223');
  assert.ok(!prior.includes('261127'));
  assert.ok(prior.every(d=>d<'261228'));
});
test('minimum history, ties, even median and independent percentile buckets',()=>{
  const values=Array.from({length:20},(_,i)=>10+i*10);
  assert.equal(bench.compare(12,[...values.slice(1),null,-2,'100',2000]).rank,undefined);
  assert.equal(bench.compare(105,values).median,105);
  assert.equal(bench.compare(100,Array(20).fill(100)).rank,50);
  for(const [value,label] of [[5,'Very thin'],[25,'Thin'],[55,'Normal'],[155,'Rich'],[185,'Very rich']])
    assert.equal(bench.compare(value,values).label,label);
  assert.equal(bench.compare(null,values).rank,undefined);
});
test('observation is deferred, shared across concurrent callers and never requests another chain',async()=>{
  const tasks=[],data=chain(),seen=[];
  let calls=0;
  const env={window:{observePremium:d=>seen.push(d),__TAURI__:{core:{invoke:async()=>{calls++;return data;}}}},
    setTimeout:f=>tasks.push(f)};
  const request=runInNewContext(core+'\nrequestEntryChain',env);
  const [a,b]=await Promise.all([request(),request([7220,7240,7360,7380])]);
  assert.equal(a,data);assert.equal(b,data);assert.equal(calls,1);
  assert.equal(seen.length,0);
  tasks.shift()();assert.equal(seen.length,1);assert.equal(calls,1);
  data.targeted=true;await request([7220,7240,7360,7380]);
  assert.equal(tasks.length,0);
  assert.equal(calls,2);
});
