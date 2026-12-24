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

test('a benchmark survives a five-minute boundary but clears at the session close',()=>{
  for(const [date,time,end] of [['2026-12-23','20:54:59','21:00:00'],['2026-12-24','17:54:59','18:00:00']]){
    const received=Date.parse(date+'T'+time+'Z');
    const frame=bench.measure({...chain(),quotes:[],date,received},received);
    assert.equal(frame.end,Date.parse(date+'T'+end+'Z'));
  }
});

function polling(){
  let at=now,allowed=true,refusal='',finish;
  const calls=[];
  const ctx={Date:class extends Date{static now(){return at;}},setTimeout:()=>{},
    window:{__TAURI__:{core:{invoke:async(cmd,args)=>{
      calls.push(args.strikes);
      if(refusal)throw refusal;
      return new Promise(resolve=>finish=()=>resolve({...chain(),received:at,targeted:!!args.strikes}));
    }}}}};
  const feed=runInNewContext(core+'\npremiumRefresh(()=>allowed())',{...ctx,allowed:()=>allowed});
  ctx.window.premiumFeed=feed;
  return {calls,feed,finish:()=>finish(),time:t=>at=now+t,
    enable:x=>allowed=x,fail:x=>refusal=x};
}
test('meter waits for a feed, reuses recent chains and never overlaps its own request',async()=>{
  const p=polling();
  p.feed.tick();assert.equal(p.calls.length,0);
  p.feed.seen(chain());
  p.time(59999);p.feed.tick();assert.equal(p.calls.length,0);
  p.time(60000);const read=p.feed.tick();
  p.time(62000);p.feed.tick();assert.deepEqual(p.calls,[null]);
  p.finish();await read;
  p.time(121999);p.feed.tick();assert.equal(p.calls.length,1);
  p.time(122000);p.enable(false);p.feed.tick();assert.equal(p.calls.length,1);
  p.enable(true);p.feed.reset();p.feed.tick();assert.equal(p.calls.length,1);
});
test('targeted quotes start the meter but never renew its full-chain clock',async()=>{
  const p=polling();
  p.feed.seen({...chain(),targeted:true});
  p.time(1000);const read=p.feed.tick();assert.equal(p.calls.length,1);p.finish();await read;
  p.time(60000);p.feed.seen({...chain(),targeted:true});p.feed.tick();
  assert.equal(p.calls.length,1);
  p.time(61000);const next=p.feed.tick();assert.equal(p.calls.length,2);p.finish();await next;
});
test('premium polling respects shared 429 cooldown and recovery, and the trading session',async()=>{
  const p=polling();
  p.feed.seen(chain());p.fail('Rate limited. Schwab. Retry in 75 seconds.');
  p.time(60000);await p.feed.tick();assert.equal(p.calls.length,1);
  for(const t of [120000,134999,135000,434999]){p.time(t);p.feed.tick();assert.equal(p.calls.length,1);}
  p.time(435000);await p.feed.tick();assert.equal(p.calls.length,2);
  p.time(6*3600000);p.feed.tick();assert.equal(p.calls.length,2);
});

test('age label and retained values survive expiry, missing data and slot changes until close',async()=>{
  let at=now,tick;
  const nodes=new Map();
  function node(){
    return {dataset:{},children:[],setAttribute(){},toggleAttribute(k,on){this[k]=on;},
      replaceChildren(){this.children=[];},append(...items){this.children.push(...items);}};
  }
  const el=id=>{
    if(!nodes.has(id))nodes.set(id,node());
    return nodes.get(id);
  };
  el('premiumDelta').value='10';
  const window={};
  runInNewContext(core+'\n'+read('premium-view'),{
    window,el,document:{createElement:node,addEventListener(){}},clearTimeout(){},setTimeout:f=>tick=f,
    Date:class extends Date{static now(){return at;}}
  });
  const brief=el('premiumBrief'),panel=el('premiumPanel'),cards=el('premiumCards');
  await window.observePremium(chain());
  const displayed=cards.children;
  for(const age of [5000,42000,119999,120000,151000]){
    at=now+age;tick();
    assert.match(brief.textContent,new RegExp('Updated '+Math.floor(age/1000)+'s ago'));
    assert.equal(panel['data-expired'],age>=120000);
    await window.observePremium({...chain(),received:at,quotes:[]});
    await window.observePremium({...chain(),received:at,targeted:true});
    assert.equal(cards.children,displayed);
  }
  assert.match(brief.textContent,/Stale/);
  await window.observePremium({...chain(),received:at,quotes:chain().quotes.map(q=>({...q,time:at-100}))});
  assert.match(brief.textContent,/Updated 0s ago/);
  assert.equal(panel['data-expired'],false);
  at=Date.parse('2026-12-23T21:00:00Z');tick();
  assert.match(brief.textContent,/Waiting/);
  assert.equal(brief.textContent.includes('Updated'),false);
});

test('a pending meter chain cannot supply or delay a four-leg order request',async()=>{
  const calls=[],resolve=[];
  const window={__TAURI__:{core:{invoke:(cmd,args)=>new Promise(done=>{
    calls.push(args.strikes);resolve.push(done);
  })}}};
  const request=runInNewContext(core+'\nrequestEntryChain',{
    window,Date:class extends Date{static now(){return now;}}
  });
  const meter=request(null,true),strikes=[7220,7240,7360,7380],ticket=request(strikes);
  assert.deepEqual(calls,[null,strikes]);
  resolve[1]({targeted:true});assert.equal((await ticket).targeted,true);
  resolve[0](chain());assert.equal((await meter).spot,7301.5);
});

test('compact meters show five relative bands, never a false low when history is unavailable',async()=>{
  const fields=new Map(),window={};
  function element(tag){
    return {tag,dataset:{},children:[],setAttribute(k,v){this[k]=v;},toggleAttribute(k,v){this[k]=v;},
      replaceChildren(){this.children=[];},append(...values){this.children.push(...values);}};
  }
  function el(id){
    if(!fields.has(id))fields.set(id,element('div'));
    return fields.get(id);
  }
  let at=now,days=20,below=0;
  el('premiumDelta').value='10';
  runInNewContext(core+'\npremiumStore=()=>samples;\n'+read('premium-view'),{
    window,el,document:{createElement:element,addEventListener(){}},clearTimeout(){},setTimeout(){},
    Date:class extends Date{static now(){return at;}},
    samples:async()=>Array.from({length:days},(_,i)=>({P10:i<below?100:150,C10:40,I10:190}))
  });
  const cards=el('premiumCards'),details=el('premiumStats');
  for(const [band,n] of [0,2,5,15,18].entries()){
    below=n;await window.observePremium(chain());
    const [put,call,ic]=cards.children;
    assert.equal(put.dataset.band,String(band));
    assert.equal(put.children[1].children.filter(s=>s.className==='pcLit').length,band+1);
    assert.equal(put.children[1]['aria-valuenow'],String(n*5));
    assert.equal(call.dataset.band,'4');
    assert.equal(ic.dataset.band,'2');
    assert.match(details.children[0].textContent,/Median/);
  }
  days=19;await window.observePremium(chain());
  assert.match(el('premiumReason').textContent,/19.*20/);
  assert.ok(cards.children.every(c=>c.dataset.band==null));
  const half=chain();
  at+=86400000;half.date='2026-12-24';half.received=at;
  for(const q of half.quotes){q.time+=86400000;q.symbol=q.symbol.replace('261223','261224');}
  days=0;await window.observePremium(half);
  assert.match(el('premiumReason').textContent,/Early close/);
  assert.ok(cards.children.every(c=>c.dataset.band==null));
});

function referenceRows(dates,slot=600){
  return dates.map(d=>['20'+d.slice(0,2)+'-'+d.slice(2,4)+'-'+d.slice(4),slot,
    25,30,55,50,75,125,115,110,225]).reverse();
}
function archive(rows){
  return {schema:'spxw-20-natural-cents-v1',provider:'ThetaData',sourceSha256:'a'.repeat(64),rows};
}
test('historical references require canonical dates, session windows, unique rows and integer cents',()=>{
  const row=referenceRows(['261218'])[0];
  assert.doesNotThrow(()=>bench.reference(archive([row])));
  for(const patch of [{rows:[]},{schema:'unknown'},{sourceSha256:'bad'},{provider:'other'},{extra:'field'},
     {rows:[row,row]},{rows:[row,row.slice(0,8)]},{rows:[row,['2026-12-17',...row.slice(1)]]}]){
    assert.throws(()=>bench.reference({...archive([row]),...patch}));
  }
  for(const [i,bad] of [[0,'2026-02-30'],[0,'2026-12-24'],[0,'2026-12-26'],[0,'2026-12-25'],
    [1,565],[1,572],[1,960],[1,'600'],[2,0],[3,0.5],[5,'1'],[9,2000],[10,-5]]){
    const copy=[...row];copy[i]=bad;
    assert.throws(()=>bench.reference(archive([copy])));
  }
  assert.throws(()=>bench.reference(archive([[...row.slice(0,2),...Array(9).fill(null)]])));
});
test('display-only references use the previous 60 full sessions, matching slot and no current or future dates',()=>{
  const frame=bench.measure(chain(),now),days=bench.priorDays(frame.day);
  const dates=['261228','261223',...days.slice(0,20),bench.priorDays(days.at(-1))[0]];
  const rows=referenceRows(dates);
  rows[1][4]=null;
  const ref=bench.reference(archive(rows));
  assert.equal(ref.lookup(frame).length,20);
  assert.equal(ref.lookup({...frame,slot:605}).length,0);
  assert.equal(ref.lookup({...frame,day:'261224',close:780}).length,0);
  assert.equal(ref.lookup({...frame,day:'261224',close:780,slot:420},true).length,0);
  assert.equal(bench.rating(190,'I5',[],ref.lookup(frame)).rank,undefined);
  assert.equal(bench.rating(190,'I10',[],ref.lookup(frame)).source,'ThetaData');
});
test('Schwab takes precedence per series without pooling the two distributions',()=>{
  const frame=bench.measure(chain(),now),days=bench.priorDays(frame.day);
  const ref=bench.reference(archive(referenceRows(days.slice(0,40)))).lookup(frame);
  const live=days.slice(0,19).map(day=>({day,P10:150}));
  const a=bench.rating(135,'P10',live,ref);
  assert.equal(a.source,'ThetaData');assert.equal(a.n,21);assert.equal(a.rank,100);
  assert.equal(bench.rating(135,'P10',live,ref.slice(0,12)).rank,undefined);
  live.push({day:days[19],P10:150});
  const b=bench.rating(135,'P10',live,ref);
  assert.equal(b.source,'Schwab');assert.equal(b.n,20);assert.equal(b.rank,0);
  assert.equal(bench.rating(55,'C10',live,ref).n,40);
  assert.equal(bench.rating(undefined,'C10',live,ref).rank,undefined);
});
test('early-close time matching requires explicit experimental selection and uses the equivalent regular slot',()=>{
  const short={day:'261224',close:780,slot:590};
  const dates=bench.priorDays(short.day).slice(0,20);
  const ref=bench.reference(archive(referenceRows(dates,770)));
  assert.equal(ref.lookup(short).length,0);
  assert.equal(ref.lookup(short,true).length,20);
  assert.equal(ref.lookup({...short,slot:595},true).length,0);
  assert.equal(ref.lookup({...short,slot:780},true).length,0);
  assert.equal(ref.lookup({...short,slot:590,close:960},true).length,0);
});

test('offline preparation verifies the original digest, calendar coverage and exclusive output',async t=>{
  const {spawnSync}=await import('node:child_process');
  const {mkdtempSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {createHash}=await import('node:crypto');
  const dir=mkdtempSync(join(tmpdir(),'aggregate-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'rows.json'),out=join(dir,'out.json');
  const digest=b=>createHash('sha256').update(b).digest('hex');
  const rows=referenceRows(bench.priorDays('261223').slice(0,20));
  writeFileSync(file,JSON.stringify(rows));
  const pin=digest(readFileSync(file));
  function run(hash,date='2026-12-23'){
    return spawnSync(process.execPath,['tools/prepare-premium.mjs',file,hash,file,out,date],{encoding:'utf8'});
  }
  assert.equal(run('a'.repeat(64)).status,1);
  assert.equal(run(pin,'2026-12-22').status,1);
  const result=run(pin);assert.equal(result.status,0,result.stderr);
  const receipt=JSON.parse(result.stdout);
  assert.equal(receipt.sha256,digest(readFileSync(out)));
  assert.equal(receipt.eligible,9);assert.equal(receipt.usable,180);
  assert.equal(receipt.buckets,702);assert.equal(receipt.sessions,20);
  assert.equal(run(pin).status,1);
});

test('managed meters label samples, prefer qualified local series and require early-close opt-in',async()=>{
  let at=now,local=[],requests=0;
  const days=bench.priorDays('261223').slice(0,40);
  const rows=referenceRows(days).flatMap(row=>[row,[row[0],780,...row.slice(2)]]);
  const fields={},el=id=>fields[id]??=node();
  function node(){
    return {dataset:{},children:[],setAttribute(k,v){this[k]=v;},toggleAttribute(k,v){this[k]=v;},
      replaceChildren(){this.children=[];},append(...values){this.children.push(...values);}};
  }
  const window={__TAURI__:{core:{invoke:async cmd=>{
    requests++;assert.equal(cmd,'premium_reference');return JSON.stringify(archive(rows));
  }}}};
  el('premiumDelta').value='10';
  runInNewContext(core+'\npremiumStore=()=>samples;\n'+read('premium-view'),{
    window,el,document:{createElement:node,addEventListener(){}},clearTimeout(){},setTimeout(){},
    Date:class extends Date{static now(){return at;}},samples:async()=>local
  });
  await window.loadPremiumReference();assert.equal(requests,0);
  await window.observePremium(chain());
  assert.match(el('premiumReason').textContent,/Building history/);
  window.managedEdition=true;await window.loadPremiumReference();await window.loadPremiumReference();
  assert.equal(requests,1);
  assert.ok(el('premiumStats').children.every(c=>c.textContent.includes('ThetaData')));
  assert.match(el('premiumReason').textContent,/Historical reference/);
  local=days.slice(0,20).map(day=>({day,P10:150}));
  await window.observePremium(chain());
  assert.match(el('premiumStats').children[0].textContent,/Schwab/);
  assert.match(el('premiumStats').children[1].textContent,/ThetaData/);
  local=[];
  const half=chain();at+=86400000;half.date='2026-12-24';half.received=at;
  for(const q of half.quotes){q.time+=86400000;q.symbol=q.symbol.replace('261223','261224');}
  await window.observePremium(half);
  assert.match(el('premiumReason').textContent,/Early close/);
  assert.equal(el('premiumExperiment').hidden,false);
  el('premiumMatch').checked=true;el('premiumMatch').onchange();
  assert.match(el('premiumReason').textContent,/Experimental.*13:00/);
  assert.equal(el('premiumCards').children[0].dataset.band,'4');
  el('premiumMatch').checked=false;el('premiumMatch').onchange();
  assert.equal(el('premiumCards').children[0].dataset.band,undefined);
  assert.equal(requests,1);
});
