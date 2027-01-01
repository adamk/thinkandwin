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
  window.showLimits=({limits,daily,complete,power,equity,entryRestricted,dailyIssue})=>{
    const outside=daily?.external;
    const losses=outside?daily.lossUsed:Math.max(0,-daily?.pnl);
    const valid=complete===true&&Number.isSafeInteger(daily?.trades)&&daily.trades>=0&&
      typeof daily.flat==='boolean'&&Number.isSafeInteger(daily.pnl)&&
      Number.isSafeInteger(losses)&&losses>=Math.max(0,-daily.pnl)&&
      (!outside||(daily.reconciled===true&&Number.isSafeInteger(outside.entries)&&outside.entries>0&&
        outside.entries<=daily.trades&&Number.isSafeInteger(outside.pnl)&&Number.isSafeInteger(outside.reserve)&&
        outside.reserve>=0&&outside.reserve<=daily.reserved&&
        losses===Math.max(0,-outside.pnl)+Math.max(0,outside.pnl-daily.pnl)))&&
      Number.isSafeInteger(daily.reserved??0)&&(daily.reserved??0)>=0;
    window.budgetIssue=!complete?'Order history incomplete. Check Schwab and refresh account.':
      !valid?'Today’s fills and positions could not be reconciled. Check Schwab and refresh account.':
      !limits?'Saved daily limits unavailable. Refresh account.':
      !limits.loss||!limits.trades?'Set and save daily limits in Risk Settings.':
      limits.paused?'New entries paused. Check Risk Settings.':
      entryRestricted?'Account restricted. Check Schwab.':
      !daily.flat&&daily.reconciled!==true?'Open exposure not reconciled. Check positions at Schwab.':
      !Number.isFinite(power)||power<0?'Buying power unavailable. Refresh account and check funding settings.':
      !Number.isFinite(equity)||equity<0?'Account equity unavailable. Refresh account.':'';
    window.ticketBudget=valid&&!window.budgetIssue?{daily:Math.max(0,limits.loss-losses-(daily.reserved??0)),power:Math.floor(power*100),equity:Math.floor(equity*100),trades:limits.trades-daily.trades}:null;
    loss.value=limits?.loss?String(limits.loss/100):'';
    trades.value=limits?.trades?String(limits.trades):'';
    displayPause(!!limits?.paused);
    const entries=el('brokerEntries'),bar=el('brokerBudgetBar'),label=el('brokerBudgetStatus');
    const configured=limits?.loss>0&&limits?.trades>0;
    const known=valid;
    const detail=el('outsideLongs');
    detail.hidden=!valid||!outside;
    detail.textContent=detail.hidden?'':'External SPXW longs · Entries '+outside.entries+
      ' · Gross realized P&L '+dollars(outside.pnl)+' (FIFO) · Open cost '+dollars(outside.reserve)+
      ' · Manage at Schwab. No local exits. Spread and single-leg losses count separately.';
    entries.textContent=known?daily.trades+(configured?' / '+limits.trades:' used'):'—';
    entries.className=known&&configured&&daily.trades>=limits.trades?'loss':'';
    bar.hidden=true;
    bar.className=label.className='';
    el('riskSummary').textContent='Risk Settings'+(configured?'':' · Set limits to enable entries');
    if(!known||typeof daily.flat!=='boolean'||!Number.isSafeInteger(daily.pnl)){
      if(complete&&dailyIssue==='positions')window.budgetIssue='Positions and SPXW fills disagree. Check all legs at Schwab and refresh account.';
      label.textContent='Fill history unavailable · '+window.budgetIssue;
    }else if(!configured){
      label.textContent=limits?'Set daily limits in Risk Settings':'Saved limits unavailable · Refresh account';
    }else if(!daily.flat&&!daily.reconciled){
      label.textContent='Open exposure · Refresh account when flat';
    }else{
      const used=losses+(daily.reserved??0),remaining=Math.max(0,limits.loss-used);
      label.textContent=(daily.reserved?dollars(daily.reserved)+' open risk included · ':'')+dollars(used)+' used of '+dollars(limits.loss)+' · '+dollars(remaining)+' remaining';
      if(!remaining)label.className=bar.className='loss';
      bar.max=limits.loss;
      bar.value=Math.min(used,limits.loss);
      bar.hidden=false;
      el('riskSummary').textContent+=' · Gross P&L today '+dollars(daily.pnl);
    }
  };
  for(const field of [loss,trades])field.oninput=()=>{
    window.budgetIssue='Save changes to daily limits or refresh account.';window.ticketBudget=null;window.invalidateReview();
    status.textContent='Save daily limits or refresh before reviewing a trade.';
  };
  el('pauseEntries').onclick=async()=>{
    if(el('portfolio').hidden)return;
    window.invalidateReview();
    window.budgetIssue='Entries paused. Refresh account.';window.ticketBudget=null;displayPause(true);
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
