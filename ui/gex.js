'use strict';
(() => {
  const panel=el('gexPanel'),enable=el('gexEnable'),button=el('gexRefresh');
  const key='thinkandwin.localGex.enabled',symbols=['SPX','NDX'];
  const clock=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
  const day=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York'});
  const format=new Intl.NumberFormat('en-US',{maximumFractionDigits:4});
  const cells=new Map();
  let epoch=0,next,expiry,busy=false;
  const active=()=>panel.open&&enable.checked&&!document.hidden;
  const live=()=>!el('portfolio').hidden;
  function cell(row,text,style=''){
    const item=document.createElement('td');
    item.textContent=text;item.className=style;row.append(item);
    return item;
  }
  function render(){
    clearTimeout(expiry);
    const rows=el('gexRows');
    rows.replaceChildren();
    button.hidden=el('gexResults').hidden=!active();
    button.disabled=busy;
    el('gexState').textContent=!enable.checked?'Off':!active()?'Paused':live()?'Unverified · Hidden in Live':busy?'Unverified · Refreshing…':'Unverified local · 30s';
    if(!active())return;
    let wait=Infinity;
    for(const index of symbols){
      const row=document.createElement('tr'),frame=cells.get(index);
      rows.append(row);
      const demo=frame?.synthetic;
      cell(row,index+(demo?' · Demo':'')+' · Unverified local',demo?'demo':'');
      const age=Date.now()-frame?.time;
      const problem=live()?'Unverified local data hidden in Live':
        !frame?'Connecting…':frame.error?frame.error:
        !(age>=0&&age<90000)||day.format(Date.now())!==day.format(frame.time)?'Stale · Waiting for fresh data':'';
      if(problem){cell(row,problem).colSpan=5;continue;}
      wait=Math.min(wait,90000-age);
      cell(row,format.format(frame.spot));
      cell(row,(frame.net>0?'+':'')+format.format(frame.net),frame.net>0?'positive':frame.net<0?'negative':'');
      for(const strike of [frame.positive,frame.negative])cell(row,strike==null?'—':format.format(strike));
      cell(row,clock.format(frame.time));
    }
    if(Number.isFinite(wait))expiry=setTimeout(render,Math.min(wait,1000));
  }
  async function refresh(){
    if(!active()||busy)return;
    clearTimeout(next);
    const token=epoch;
    busy=true;render();
    try{
      // Keep the two dashboard requests sequential and independent of spread monitoring.
      for(const index of symbols){
        let frame;
        try{frame=await window.__TAURI__.core.invoke('local_gex',{index});}
        catch(e){frame={error:['Stale or wrong session','Incompatible GEX data'].includes(e)?e:'Unavailable · Check local dashboard'};}
        if(token!==epoch||!active())return;
        cells.set(index,frame);render();
      }
    }finally{
      busy=false;render();
      if(active())next=setTimeout(refresh,token===epoch?30000:0);
    }
  }
  function sync(){
    epoch++;clearTimeout(next);cells.clear();render();
    if(active())void refresh();
  }
  try{enable.checked=localStorage.getItem(key)==='yes';}catch{enable.checked=false;}
  enable.onchange=()=>{
    try{localStorage.setItem(key,enable.checked?'yes':'no');}
    catch{el('gexHint').textContent='Preference applies only until restart. Local storage unavailable.';}
    sync();
  };
  window.renderGex=render;
  button.onclick=refresh;
  panel.ontoggle=sync;
  document.addEventListener('visibilitychange',sync);
  sync();
})();
