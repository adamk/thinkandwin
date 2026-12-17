'use strict';
(() => {
  const call=(name,args)=>window.__TAURI__.core.invoke(name,args);
  const loss=el('dayLoss'),trades=el('dayTrades'),code=el('resumeCode'),status=el('pauseStatus');
  let paused=false;
  function displayPause(value){
    paused=value;
    code.value='';
    el('resumeLabel').hidden=!value;
    el('pauseEntries').disabled=value;
    status.textContent=value?'Entries paused · Working orders and exits remain active.':'';
  }
  window.showLimits=({limits,daily,complete,power,equity})=>{
    window.ticketBudget=limits?.loss&&limits.trades&&daily?.flat&&complete&&!limits.paused&&[power,equity].every(Number.isFinite)?{daily:limits.loss+Math.min(0,daily.pnl),power:Math.floor(Math.min(power,equity)*100),trades:limits.trades-daily.trades}:null;
    loss.value=limits?.loss?String(limits.loss/100):'';
    trades.value=limits?.trades?String(limits.trades):'';
    displayPause(!!limits?.paused);
    const configured=limits?.loss&&limits?.trades;
    const numbers=daily&&complete?daily.trades+' / '+limits?.trades+' entries · '+(daily.flat?
      dollars(daily.pnl)+' gross · '+dollars(Math.max(0,limits?.loss+Math.min(0,daily.pnl)))+' remaining':'Open exposure · Budget checked when flat'):'Fill history unavailable';
    el('riskSummary').textContent='Risk Settings · '+(configured?numbers:'Set limits to enable entries');
  };
  for(const field of [loss,trades])field.oninput=()=>{
    window.ticketBudget=null;window.invalidateReview();
    status.textContent='Save daily limits or refresh before reviewing a trade.';
  };
  el('pauseEntries').onclick=async()=>{
    if(el('portfolio').hidden)return;
    window.invalidateReview();
    window.ticketBudget=null;displayPause(true);
    status.textContent='Pausing entries…';
    try{await call('pause_entries');displayPause(true);el('dailyLimits').open=true;}
    catch{status.textContent='Pause not verified. Check Schwab immediately.';el('pauseEntries').disabled=false;}
  };
  el('saveLimits').onclick=async()=>{
    if(el('portfolio').hidden)return;
    const n=Number(trades.value),x=Number(loss.value)*100;
    if(!Number.isSafeInteger(n)||n<=0||x<=0||!Number.isFinite(x)||Math.abs(x-Math.round(x))>1e-6){
      status.textContent='Enter a positive dollar amount and whole trade count.';return;
    }
    if(paused&&code.value&&code.value!=='RESUME'){status.textContent='Type RESUME exactly or leave blank to stay paused.';return;}
    window.invalidateReview();
    try{
      await call('set_limits',{loss:Math.round(x),trades:n,resume:paused&&code.value==='RESUME',confirmation:code.value});
      code.value='';
      await window.loadPortfolio();
    }catch{status.textContent='Limits not saved. Check values and secure storage.';}
  };
  window.riskActions=(data,monitor)=>{
    el('quickCancel').hidden=!data?.management?.cancel?.length;
    el('quickClose').hidden=Boolean(!data?.management?.fill||data.management.fill.working||data.complete===false||data.management.tracked||data.management.unresolved||monitor.busy||monitor.attempted||monitor.waiting);
  };
  el('quickCancel').onclick=()=>{
    const panel=el('cancelPanel');
    if(panel.querySelectorAll('details').length===1)panel.querySelector('details').open=true;
    panel.scrollIntoView({block:'center'});
  };
  el('quickClose').onclick=()=>{
    const form=el('spreadPanel').querySelector('details');
    if(form){form.open=true;form.scrollIntoView({block:'center'});}
  };
})();
