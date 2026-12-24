'use strict';
// Display-only SPXW benchmarks. No order, account, network or quote-fetch API.
const premiumBench = (() => {
  const deltas=[5,10,15], width=20, minimum=20;
  const dayMs=86400000;
  const iso=day=>'20'+day.slice(0,2)+'-'+day.slice(2,4)+'-'+day.slice(4);
  function priorDays(day){
    const days=[];
    let t=Date.parse(iso(day));
    // Exclude shortened sessions from regular-session time comparisons.
    for(let i=0;i<110&&days.length<60;i++){
      t-=dayMs;
      const d=new Date(t).toISOString().slice(2,10).replaceAll('-','');
      if(spxwClose(d)===960)days.push(d);
    }
    return days;
  }
  function measure(data,now){
    if(!data||data.targeted||!Array.isArray(data.quotes)||!Number.isFinite(data.spot)||data.spot<=0||
       !Number.isSafeInteger(data.received)||now<data.received||now-data.received>=5000)return null;
    const {day,minute}=exchangeClock(data.received),close=spxwClose(day);
    if(!close||minute<570||minute>=close||data.date!==iso(day))return null;
    const book=new Map();
    for(const q of data.quotes){
      if(!q||!['P','C'].includes(q.side)||!Number.isInteger(q.strike)||q.strike<=0||q.strike>99999)continue;
      const key=q.side+q.strike;
      if(book.has(key))return null;
      book.set(key,q);
    }
    const price=x=>Number.isFinite(x)&&x>0&&x<100000&&Math.abs(x*100-Math.round(x*100))<1e-6;
    const eligible=q=>q&&q.symbol==='SPXW  '+day+q.side+String(q.strike).padStart(5,'0')+'000'&&
      price(q.bid)&&price(q.ask)&&q.ask>=q.bid&&Number.isSafeInteger(q.time)&&
      q.time<=data.received&&now-q.time<5000;
    function vertical(side,target){
      const sign=side==='P'?-1:1;
      let best=null;
      for(const q of book.values()){
        if(q.side!==side||!Number.isFinite(q.delta)||!eligible(q))continue;
        const delta=q.delta*sign*100,dist=(q.strike-data.spot)*sign;
        const error=Math.round(Math.abs(delta-target)*1e6);
        if(error>2000000||dist<=0)continue;
        const wing=book.get(side+(q.strike+sign*width));
        if(!eligible(wing)||Math.abs(q.time-wing.time)>1500||q.bidSize===0||wing.askSize===0)continue;
        const credit=Math.round(q.bid*100)-Math.round(wing.ask*100);
        if(credit<=0||q.ask-wing.bid>=width)continue;
        if(!best||error<best.error||(error===best.error&&dist>best.dist)){
          best={credit,dist,delta,error,short:q.strike,long:wing.strike,
            first:Math.min(q.time,wing.time),last:Math.max(q.time,wing.time)};
        }
      }
      return best;
    }
    const rows={};
    for(const d of deltas){
      const p=rows['P'+d]=vertical('P',d),c=rows['C'+d]=vertical('C',d);
      const ic=p&&c&&p.credit+c.credit<width*100&&Math.max(p.last,c.last)-Math.min(p.first,c.first)<=1500;
      rows['I'+d]=ic?{credit:p.credit+c.credit,first:Math.min(p.first,c.first)}:null;
    }
    const slot=minute-minute%5;
    return {day,slot,close,rows,received:data.received,spot:data.spot,
      end:data.received-data.received%60000+(close-minute)*60000};
  }
  const valid=x=>Number.isInteger(x)&&x>0&&x<width*100;
  function compare(value,prior){
    const sorted=prior.filter(valid).sort((a,b)=>a-b),n=sorted.length;
    if(!valid(value)||n<minimum)return {n};
    const median=(sorted[(n-1)>>1]+sorted[n>>1])/2;
    const rank=Math.round(100*sorted.reduce((a,c)=>a+(c<value?1:c===value ? 0.5 : 0),0)/n);
    const band=rank<10?0:rank<25?1:rank<75?2:rank<90?3:4;
    return {n,median,rank,band,label:['Very thin','Thin','Normal','Rich','Very rich'][band]};
  }
  function credits(frame){
    return Object.fromEntries(Object.entries(frame.rows).filter(([,v])=>v).map(([k,v])=>[k,v.credit]));
  }
  // Read-only aggregate sample store. The signed resource is never written
  // into IndexedDB and can be removed by installing a build without it.
  const keys=deltas.flatMap(d=>['P'+d,'C'+d,'I'+d]);
  function reference(data){
    function check(ok){if(!ok)throw Error('Invalid premium reference.');}
    check(data&&Object.keys(data).length===4&&data.schema==='spxw-20-natural-cents-v1'&&
      data.provider==='ThetaData'&&typeof data.sourceSha256==='string'&&/^[0-9a-f]{64}$/.test(data.sourceSha256)&&
      Array.isArray(data.rows)&&data.rows.length>0&&data.rows.length<=60*78);
    const index=new Map();
    let previous=-1;
    for(const row of data.rows){
      check(Array.isArray(row)&&row.length===11);
      const [date,slot,...values]=row;
      check(typeof date==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(date));
      const day=date.slice(2).replaceAll('-','');
      check(Number.isInteger(slot)&&slot>=570&&slot<960&&slot%5===0);
      const stamp=Number(day)*1000+slot;
      check(stamp>previous&&values.some(valid)&&values.every(v=>v===null||valid(v)));
      previous=stamp;
      if(!index.has(day)){
        check(index.size<60&&spxwClose(day)===960);
        index.set(day,new Map());
      }
      const sample={day};
      values.forEach((v,i)=>{if(v!==null)sample[keys[i]]=v;});
      index.get(day).set(slot,Object.freeze(sample));
    }
    let cachedDay,days;
    function lookup({day,slot,close},experiment=false){
      if(!Number.isInteger(slot)||slot%5||slot<570||slot>=close||
         (close!==960&&!(experiment&&close===780))||spxwClose(day)!==close)return [];
      if(day!==cachedDay){days=priorDays(day);cachedDay=day;}
      const equivalent=slot+960-close;
      return days.map(d=>index.get(d)?.get(equivalent)).filter(Boolean);
    }
    return {lookup};
  }
  function rating(value,key,history,samples){
    const live=compare(value,history.map(r=>r[key]));
    if(live.n>=minimum||!samples.length)return {...live,source:'Schwab'};
    // Never pool providers or count the same date twice for a series.
    const localDays=new Set(history.filter(r=>valid(r[key])).map(r=>r.day));
    const prior=compare(value,samples.filter(r=>!localDays.has(r.day)).map(r=>r[key]));
    if(prior.rank!=null)return {...prior,source:'ThetaData'};
    return {...live,source:'Schwab',sampleCount:prior.n};
  }
  return {measure,compare,credits,priorDays,deltas,keys,valid,minimum,reference,rating};
})();

// One observation per series per day and five-minute ET window. Only aggregate
// credits in cents are persisted. Keep the history separate from Paper journals.
function premiumStore(){
  let connection;
  function open(){
    if(!connection)connection=new Promise((resolve,reject)=>{
      const req=indexedDB.open('thinkandwin-premium-v1',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('credits');
      req.onerror=req.onblocked=()=>reject(Error('History unavailable'));
      req.onsuccess=()=>resolve(req.result);
    });
    return connection;
  }
  let bucket='',saved={},history=[];
  return async frame=>{
    if(frame.close!==960)return [];
    const incoming=premiumBench.credits(frame);
    const id=frame.day+'-'+frame.slot;
    if(id===bucket&&Object.keys(incoming).every(k=>premiumBench.valid(saved[k])))return history;
    const db=await open(),days=id===bucket?[]:premiumBench.priorDays(frame.day);
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('credits','readwrite'),store=tx.objectStore('credits');
      const rows=id===bucket?history:[];
      if(days.length===60)store.delete(IDBKeyRange.upperBound([days.at(-1)],true));
      for(const day of days){
        const read=store.get([day,frame.slot]);
        read.onsuccess=()=>{if(read.result)rows.push({...read.result,day});};
      }
      const key=[frame.day,frame.slot],read=store.get(key);
      let next;
      read.onsuccess=()=>{
        next={};
        for(const d of premiumBench.deltas)for(const side of ['P','C','I']){
          const k=side+d,old=read.result?.[k];
          if(premiumBench.valid(old))next[k]=old;
          else if(incoming[k])next[k]=incoming[k];
        }
        if(Object.keys(next).length)store.put(next,key);
      };
      tx.oncomplete=()=>{bucket=id;saved=next;history=rows;resolve(rows);};
      tx.onabort=()=>reject(Error('History unavailable'));
    });
  };
}
