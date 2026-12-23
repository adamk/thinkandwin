'use strict';
(()=>{
  const panel=el('premiumPanel'),choice=el('premiumDelta'),cards=el('premiumCards'),body=el('premiumRows');
  const store=premiumStore(),names={P:'Put credit',C:'Call credit',I:'Iron condor'};
  const clock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',second:'2-digit'});
  const fmt=n=>n==null?'—':(n/100).toFixed(n%1?3:2);
  const node=(tag,text,cls)=>{
    const item=document.createElement(tag);
    if(text!=null)item.textContent=text;
    if(cls)item.className=cls;
    return item;
  };
  let frame=null,history=[],failure=false,timer;
  function draw(){
    const now=Date.now(),d=choice.value;
    clearTimeout(timer);
    if(frame&&(now>=frame.end||now<frame.received))frame=null;
    const rows=frame?.rows||{},values=Object.values(rows).filter(Boolean);
    const first=values.length?Math.min(...values.map(v=>v.first)):0;
    const fresh=first&&now<first+5000;
    const stamp=frame?clock.format(frame.received)+' ET':'';
    if(frame)timer=setTimeout(draw,Math.max(1,(fresh?Math.min(first+5000,frame.end):frame.end)-now));
    panel.toggleAttribute('data-expired',Boolean(first&&!fresh));
    const brief=el('premiumBrief');
    brief.textContent=frame?(fresh?'':first?'Last full chain · ':'No matches · ')+stamp:'Waiting for a current full chain';
    el('premiumStamp').textContent=' · 20-point wings'+(frame?' · SPX '+frame.spot.toFixed(2):'');
    const info=el('premiumInfo');
    info.textContent=!frame?'Uses existing full-chain snapshots only. Targeted quotes do not refresh this panel.':
      frame.close!==960?'Shortened session · Historical ranks paused.':
      failure?'Local history unavailable · Current observations only.':
      'P75 = 75th percentile. Same five-minute ET window over the last 60 regular sessions, with at least 20 matches.';
    if(frame&&!first)info.textContent='No fresh matching spreads. '+info.textContent;
    if(first&&!fresh)info.textContent='Full chain expired · Reference only. Four-contract updates refresh the ticket separately. '+info.textContent;
    const short=[];
    cards.replaceChildren();
    for(const [side,title] of Object.entries(names)){
      const key=side+d,q=rows[key];
      const stats=premiumBench.compare(q?.credit,history.map(row=>row[key]));
      const card=node('div',null,'pcCard');
      const label=node('div',null,'pcLabel');
      label.append(node('span',title),node('strong',fmt(q?.credit)));
      const meter=node('meter');
      meter.min=0;meter.max=100;
      meter.setAttribute('aria-label',title+' premium percentile');
      const foot=node('div',null,'pcFoot');
      if(stats.rank!=null){
        card.dataset.band=stats.band;
        meter.value=stats.rank;
        meter.setAttribute('aria-valuetext','Percentile '+stats.rank);
        const rank='P'+stats.rank;
        foot.append(node('b',stats.label+' · '+rank),node('span','Median '+fmt(stats.median)+' · n='+stats.n));
        short.push((side==='I'?'IC':side==='P'?'Put':'Call')+' '+rank);
      }else{
        meter.hidden=true;
        foot.append(node('span',!q?'No matched quotes':failure||frame.close!==960?'No comparison':'Building history · '+stats.n+' / '+premiumBench.minimum));
      }
      card.append(label,meter,foot);cards.append(card);
    }
    if(short.length)brief.textContent=d+'Δ · '+short.join('  /  ')+' · '+brief.textContent;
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
    frame=next;history=[];failure=false;
    if(!next){draw();return;}
    // Current credits are independent of history availability.
    draw();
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
  panel.ontoggle=draw;
  document.addEventListener('visibilitychange',draw);
  draw();
})();
