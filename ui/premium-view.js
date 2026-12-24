'use strict';
(()=>{
  const panel=el('premiumPanel'),choice=el('premiumDelta'),cards=el('premiumCards'),body=el('premiumRows');
  const store=premiumStore(),names={P:'Bull put',C:'Bear call',I:'Iron condor'};
  const clock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit'});
  const fmt=n=>n==null?'—':(n/100).toFixed(n%1?3:2);
  const node=(tag,text,cls)=>{
    const item=document.createElement(tag);
    if(text!=null)item.textContent=text;
    if(cls)item.className=cls;
    return item;
  };
  let frame=null,history=[],failure=false,timer;
  const enabled=()=>!document.hidden&&el(el('shadow').hidden?'ltAuto':'shAuto').checked;
  const feed=window.premiumFeed=premiumRefresh(enabled);
  function age(){
    const now=Date.now();
    if(frame&&(now>=frame.end||now<frame.received)){
      frame=null;history=[];failure=false;draw();return;
    }
    const seconds=frame?Math.floor((now-frame.received)/1000):0;
    const stale=seconds>=120;
    panel.toggleAttribute('data-expired',stale);
    const elapsed=seconds<180?seconds+'s':Math.floor(seconds/60)+'m';
    el('premiumBrief').textContent=frame?(stale?'Stale · ':'')+'Updated '+elapsed+' ago':
      'Waiting for quotes';
    const paused=entryWait()||now<entrySlowUntil;
    const refresh=!enabled()?'Meter auto-refresh off.':paused?'Meter refresh paused during quote recovery.':
      'Uses full chains from the desk or refreshes every 60s.';
    el('premiumInfo').textContent=(stale?'Stale · Last valid reading for reference only. ':'')+refresh+' '+
      (!frame?'Fetch quotes to start.':frame.close!==960?'Shortened session · Historical ranks paused.':
       failure?'Local history unavailable · Current observations only.':
       'P75 = 75th percentile. Same five-minute ET window over the last 60 regular sessions, with at least 20 matches.');
  }
  function tick(){
    clearTimeout(timer);
    age();
    if(document.hidden)return;
    feed.tick();
    // Update only the age label between snapshots, without rebuilding the meters.
    timer=setTimeout(tick,frame?1000-(Date.now()-frame.received)%1000:1000);
  }
  function draw(){
    const d=choice.value,rows=frame?.rows||{};
    el('premiumStamp').textContent=' · 20-point wings'+(frame?' · SPX '+frame.spot.toFixed(2)+' · '+clock.format(frame.received)+' ET':'');
    const detail=el('premiumStats'),reason=el('premiumReason');
    el('premiumTarget').textContent=d+'Δ';
    cards.replaceChildren();detail.replaceChildren();
    cards.hidden=!frame;
    const counts=[];
    let rated=0;
    for(const [side,title] of Object.entries(names)){
      const key=side+d,q=rows[key];
      const stats=premiumBench.compare(q?.credit,history.map(row=>row[key]));
      const card=node('span',null,'pcCard'),label=node('span',null,'pcLabel');
      const hasRank=stats.rank!=null;
      label.append(node('span',title),node('b',hasRank?stats.label:fmt(q?.credit)));
      card.append(label);
      if(hasRank){
        rated++;
        card.dataset.band=String(stats.band);
        const bar=node('span',null,'pcBar');
        bar.setAttribute('role','meter');
        bar.setAttribute('aria-label',title+' premium percentile');
        bar.setAttribute('aria-valuenow',String(stats.rank));
        bar.setAttribute('aria-valuetext',stats.label+', percentile '+stats.rank);
        for(let i=0;i<5;i++)bar.append(node('span',null,i<=stats.band?'pcLit':'pcDim'));
        card.append(bar);
        detail.append(node('span',title+' · P'+stats.rank+' · Median '+fmt(stats.median)+' · n='+stats.n));
      }else if(q&&frame.close===960&&!failure){
        counts.push(stats.n);
        detail.append(node('span',title+' · '+stats.n+' / '+premiumBench.minimum+' sessions'));
      }
      cards.append(card);
    }
    detail.hidden=!detail.children.length;
    const progress=counts.length&&counts.every(n=>n===counts[0])?' · '+counts[0]+' / '+premiumBench.minimum:'';
    reason.textContent=!frame?'':frame.close!==960?'Early close · Credits only':
      failure?'History unavailable · Credits only':counts.length?
      (rated?'Unrated spreads show credit':'Building history'+progress+' · Credits only'):'';
    reason.hidden=!reason.textContent;
    age();
    body.replaceChildren();
    for(const delta of premiumBench.deltas){
      const row=node('tr'),p=rows['P'+delta],c=rows['C'+delta],ic=rows['I'+delta];
      if(String(delta)===d)row.className='pcSelected';
      const label=node('th',delta+'Δ');label.scope='row';row.append(label);
      for(const leg of [p,c]){
        const cell=node('td',fmt(leg?.credit));
        if(leg)cell.title=leg.short+' / '+leg.long+' · '+leg.delta.toFixed(1)+'Δ';
        row.append(cell,node('td',leg?leg.dist.toFixed(1):'—'));
      }
      row.append(node('td',fmt(ic?.credit)));body.append(row);
    }
  }
  window.observePremium=async data=>{
    if(!data||data.targeted||frame&&data.received<frame.received)return;
    const next=premiumBench.measure(data,Date.now());
    if(!next||next.end<=Date.now()||!Object.values(next.rows).some(Boolean)){age();return;}
    if(frame?.day!==next.day||frame.slot!==next.slot)history=[];
    frame=next;failure=false;
    draw();tick();
    try{
      const result=await store(next);
      if(next!==frame)return;
      history=result;
    }catch{
      if(next!==frame)return;
      failure=true;
    }
    draw();
  };
  choice.onchange=draw;
  panel.ontoggle=age;
  document.addEventListener('visibilitychange',tick);
  draw();tick();
})();
