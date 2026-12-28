'use strict';
// Display-only SPXW benchmarks. No order, account, network or quote-fetch API.
const premiumBench = (() => {
  const deltas=[5,10,15], widths=[10,20], minimum=20;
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
    function vertical(side,target,width){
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
    // A missing wing can change the best eligible short. Select separately
    // for each width, always against the same full-chain book.
    const byWidth={};
    for(const width of widths){
      const rows=byWidth[width]={};
      for(const d of deltas){
        const p=rows['P'+d]=vertical('P',d,width),c=rows['C'+d]=vertical('C',d,width);
        const ic=p&&c&&p.credit+c.credit<width*100&&Math.max(p.last,c.last)-Math.min(p.first,c.first)<=1500;
        rows['I'+d]=ic?{credit:p.credit+c.credit,first:Math.min(p.first,c.first)}:null;
      }
    }
    const slot=minute-minute%5;
    return {day,slot,close,byWidth,rows:byWidth[20],received:data.received,spot:data.spot,
      end:data.received-data.received%60000+(close-minute)*60000};
  }
  const validCredit=(x,width)=>widths.includes(width)&&Number.isInteger(x)&&x>0&&x<width*100;
  const valid=x=>validCredit(x,20); // Legacy single-width format
  function compare(value,prior,width=20){
    const sorted=prior.filter(v=>validCredit(v,width)).sort((a,b)=>a-b),n=sorted.length;
    if(!validCredit(value,width)||n<minimum)return {n};
    const median=(sorted[(n-1)>>1]+sorted[n>>1])/2;
    const rank=Math.round(100*sorted.reduce((a,c)=>a+(c<value?1:c===value ? 0.5 : 0),0)/n);
    const band=rank<10?0:rank<25?1:rank<75?2:rank<90?3:4;
    return {n,median,rank,band,label:['Very thin','Thin','Normal','Rich','Very rich'][band]};
  }
  function credits(frame,width=20){
    const rows=frame.byWidth?.[width]??(width===20?frame.rows:null);
    return Object.fromEntries(Object.entries(rows||{}).filter(([,v])=>v).map(([k,v])=>[k,v.credit]));
  }
  // Read-only aggregate sample store. The signed resource is never written
  // into IndexedDB and can be removed by installing a build without it.
  const keys=deltas.flatMap(d=>['P'+d,'C'+d,'I'+d]);
  function reference(data){
    function check(ok){if(!ok)throw Error('Invalid premium reference.');}
    const dual=data?.schema==='spxw-10-20-natural-cents-v2';
    const layout=dual?widths:[20];
    check(data&&Object.keys(data).length===4&&(dual||data.schema==='spxw-20-natural-cents-v1')&&
      data.provider==='ThetaData'&&typeof data.sourceSha256==='string'&&/^[0-9a-f]{64}$/.test(data.sourceSha256)&&
      Array.isArray(data.rows)&&data.rows.length>0&&data.rows.length<=60*78);
    const index=new Map();
    let previous=-1;
    for(const row of data.rows){
      check(Array.isArray(row)&&row.length===2+layout.length*keys.length);
      const [date,slot,...values]=row;
      check(typeof date==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(date));
      const day=date.slice(2).replaceAll('-','');
      check(Number.isInteger(slot)&&slot>=570&&slot<960&&slot%5===0);
      const stamp=Number(day)*1000+slot;
      check(stamp>previous&&values.some(v=>v!==null));
      previous=stamp;
      if(!index.has(day)){
        check(index.size<60&&spxwClose(day)===960);
        index.set(day,new Map());
      }
      const samples={};
      for(const [i,width] of layout.entries()){
        const sample={day};
        for(const [j,key] of keys.entries()){
          const v=values[i*keys.length+j];
          check(v===null||validCredit(v,width));
          if(v!==null)sample[key]=v;
        }
        if(Object.keys(sample).length>1)samples[width]=Object.freeze(sample);
      }
      index.get(day).set(slot,samples);
    }
    let cachedDay,days;
    function lookup({day,slot,close},experiment=false,width=20){
      if(!Number.isInteger(slot)||slot%5||slot<570||slot>=close||
         (close!==960&&!(experiment&&close===780))||spxwClose(day)!==close)return [];
      if(day!==cachedDay){days=priorDays(day);cachedDay=day;}
      const equivalent=slot+960-close;
      if(!layout.includes(width))return [];
      return days.map(d=>index.get(d)?.get(equivalent)?.[width]).filter(Boolean);
    }
    return {lookup};
  }
  function rating(value,key,history,samples,width=20){
    // Each store has one row per date and slot. Drop overlapping dates
    // per series before comparing, and never pool the two providers.
    const local=history.filter(r=>validCredit(r[key],width));
    const live=compare(value,local.map(r=>r[key]),width);
    const localDays=new Set(local.map(r=>r.day));
    const prior=compare(value,samples.filter(r=>!localDays.has(r.day)).map(r=>r[key]),width);
    const counts={schwabCount:live.n,sampleCount:prior.n};
    return live.n<minimum&&prior.rank!=null ? {...prior,...counts,source:'ThetaData'} :
      {...live,...counts,source:'Schwab'};
  }
  return {measure,compare,credits,priorDays,deltas,widths,keys,valid,validCredit,minimum,reference,rating};
})();

// One observation per series per day and five-minute ET window. Only aggregate
// credits in cents are persisted. Keep the history separate from Paper journals.
function premiumStore(width=20){
  if(!premiumBench.widths.includes(width))throw Error('Invalid benchmark width');
  // Keep the original database and key shape exactly as deployed for 20pt.
  const name=width===20?'thinkandwin-premium-v1':'thinkandwin-premium-10-v1';
  let connection;
  function open(){
    if(!connection)connection=new Promise((resolve,reject)=>{
      const req=indexedDB.open(name,1);
      req.onupgradeneeded=()=>req.result.createObjectStore('credits');
      req.onerror=req.onblocked=()=>reject(Error('History unavailable'));
      req.onsuccess=()=>resolve(req.result);
    });
    return connection;
  }
  let bucket='',saved={},history=[];
  return async frame=>{
    if(frame.close!==960)return [];
    const incoming=premiumBench.credits(frame,width);
    const id=frame.day+'-'+frame.slot;
    if(id===bucket&&Object.keys(incoming).every(k=>premiumBench.validCredit(saved[k],width)))return history;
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
          if(premiumBench.validCredit(old,width))next[k]=old;
          else if(incoming[k])next[k]=incoming[k];
        }
        if(Object.keys(next).length)store.put(next,key);
      };
      tx.oncomplete=()=>{bucket=id;saved=next;history=rows;resolve(rows);};
      tx.onabort=()=>reject(Error('History unavailable'));
    });
  };
}
