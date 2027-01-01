'use strict';
(() => {
  const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
  const usd=n=>Number.isFinite(n)?money.format(n):'—';
  const et=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'});
  const time=s=>Number.isFinite(Date.parse(s))?et.format(new Date(s))+' ET':'—';
  const refresh=el('brokerRefresh'),status=el('brokerStatus');
  const allow=el('allowNonMarginable'),save=el('saveFunding'),message=el('fundingStatus');
  let generation=0,account,afterClose,alarm,edits=0;
  // Coalesce simultaneous fills and discard any dashboard request that started
  // before a new close. A hint never supplies a balance, fill or risk decision.
  function cancelAlarm(){
    if(alarm!=null)clearTimeout(alarm);
    alarm=null;
  }
  function block(reason){
    window.ticketBudget=null;
    window.budgetIssue=reason;
    window.invalidateReview?.();
  }
  function edited(){
    edits++;
    if(alarm!=null)status.textContent='Automatic recheck stopped. Refresh account.';
    cancelAlarm();
  }
  el('portfolio').addEventListener?.('input',edited,true);
  el('portfolio').addEventListener?.('click',edited,true);
  window.refreshAfterClose=ids=>{
    if(el('portfolio').hidden)return;
    afterClose={ids:new Set([...(afterClose?.ids||[]),...ids]),account,attempt:0};
    block('Close reported. Waiting for Schwab history and positions.');
    window.liveRestartBlocked=true;
    cancelAlarm();
    if(!refresh.disabled)return window.loadPortfolio();
  };
  function retryClose(job,minimum=0){
    if(job.attempt>=2||minimum>2147483647)return;
    const delay=Math.max(minimum,[3000,10000][job.attempt]);
    if(!delay||!job.account||window.liveExitPriority||document.hidden)return;
    const rev=generation;
    status.textContent+=' · Rechecking in '+delay/1000+'s';
    alarm=setTimeout(()=>{
      alarm=null;
      if(rev!==generation||job!==afterClose||el('portfolio').hidden||refresh.disabled)return;
      if(window.liveExitPriority||document.hidden||el('liveTicket').open){
        status.textContent='Close not reconciled. Refresh account.';return;
      }
      job.attempt++;
      return window.loadPortfolio({background:true});
    },delay);
  }
  function showReferenceFunds(funds){
    for(const [label,values] of [['Current',funds?.current],['Projected',funds?.projected]]){
      el('broker'+label+'Available').textContent=usd(values?.available);
      el('broker'+label+'NonMarginable').textContent=usd(values?.nonMarginable);
    }
  }
  function showFunding(data){
    const fallback=data.powerSource==='nonMarginable';
    el('brokerPowerLabel').textContent=fallback?'Buying power':'Options buying power';
    el('brokerPowerSource').textContent=fallback?'Schwab · Non-marginable':
      Number.isFinite(data.power)?'':
      Number.isFinite(data.nonMarginableReference)?'Non-marginable '+usd(data.nonMarginableReference)+' · Reference only':
      'Unavailable from Schwab';
    el('brokerPower').title=fallback?'Using Schwab non-marginable buying power. Options-specific balance unavailable.':
      'Schwab options buying power. Stock buying power is never used.';
    el('fundingSettings').hidden=!data.marginAccount&&!data.fallbackEnabled;
    allow.checked=data.fallbackEnabled===true;
    allow.disabled=typeof data.fallbackEnabled!=='boolean'||!data.fundingAccount;
    save.disabled=true;
    message.textContent=allow.disabled?'Setting unavailable. Check secure storage.':
      data.entryRestricted?'Entries restricted. Check Schwab.':'Account •••• '+data.suffix;
    const request=generation;
    allow.onchange=()=>{
      if(request!==generation||allow.disabled)return;
      window.invalidateReview?.();
      window.budgetIssue='Save funding changes or refresh account.';window.ticketBudget=null;
      save.disabled=allow.checked===data.fallbackEnabled;
      message.textContent=(save.disabled?'Refresh to restore sizing.':'Unsaved · Account •••• '+data.suffix);
    };
    save.onclick=async()=>{
      if(request!==generation||save.disabled||allow.disabled||el('portfolio').hidden)return;
      save.disabled=allow.disabled=true;
      window.invalidateReview?.();
      window.budgetIssue='Save funding changes or refresh account.';window.ticketBudget=null;
      message.textContent='Saving…';
      try{
        await window.__TAURI__.core.invoke('set_live_funding',{accountKey:data.fundingAccount,enabled:allow.checked});
        if(request===generation)await window.loadPortfolio();
      }catch{
        if(request===generation)message.textContent='Setting unverified. Refresh the account before trading.';
      }
    };
  }
  window.clearPortfolio=()=>{
    afterClose=null;account=null;clearView();
  };
  function clearView(){
    cancelAlarm();
    generation++;
    showReferenceFunds();
    allow.checked=false;
    allow.disabled=save.disabled=true;
    allow.onchange=save.onclick=null;
    message.textContent=el('brokerPowerSource').textContent='';
    el('fundingSettings').hidden=true;
    window.resetTicket?.();
    window.manageOrders?.();
    el('brokerTitle').textContent='Schwab account';
    el('brokerData').hidden=true;
    el('brokerPast').open=false;
    status.textContent='';
    for(const field of ['Equity','Cash','Power','Positions','Working','History']) el('broker'+field).replaceChildren();
    refresh.disabled=false;
  };
  function table(id,headers,rows,empty){
    const box=el(id);
    if(!rows.length){box.textContent=empty;return;}
    const grid=document.createElement('table');
    function row(values,tag){
      const tr=document.createElement('tr');
      for(const value of values){
        const cell=document.createElement(tag);
        cell.textContent=value??'—';
        tr.append(cell);
      }
      grid.append(tr);
    }
    row(headers,'th');
    for(const values of rows) row(values,'td');
    box.replaceChildren(grid);
  }
  window.loadPortfolio=async(options)=>{
    if(el('portfolio').hidden||refresh.disabled)return;
    const job=afterClose,background=options?.background===true,revision=edits;
    if(!background)clearView();
    const request=generation;
    refresh.disabled=true;
    status.textContent='Requesting Schwab snapshot…';
    try{
      const {referenceFunds,...data}=await window.__TAURI__.core.invoke('account_dashboard',{background});
      if(request!==generation||job!==afterClose)return;
      if(background&&(revision!==edits||window.liveExitPriority||document.hidden||el('liveTicket').open)){
        status.textContent='Close not reconciled. Refresh account.';return;
      }
      if(job?.account&&job.account!==data.fundingAccount){
        window.clearPortfolio();window.entryArm?.bind();
        status.textContent='Account changed. Verify the previous close at Schwab before continuing.';return;
      }
      account=data.fundingAccount;
      if(job&&!job.account)job.account=account;
      showReferenceFunds(referenceFunds);
      el('brokerTitle').textContent='Schwab •••• '+data.suffix;
      for(const key of ['Equity','Power','Cash']) el('broker'+key).textContent=usd(data[key.toLowerCase()]);
      const external=data.complete?data.daily?.external:null;
      const externalOrders=new Set(external?.orders??[]);
      table('brokerPositions',['Instrument','Qty','Market value','Unrealized P&L'],
        data.positions.map(p=>[external?.open?.[p.symbol]>0?p.symbol+' · External long':p.symbol,p.qty,usd(p.value),usd(p.pnl)]),'No positions returned.');
      el('orderWarning').hidden=data.complete;
      el('orderWarning').textContent=data.complete?'':'Orders unconfirmed · '+(data.orderIssue||'Incomplete response.')+' Verify directly with Schwab.';
      const orders=data.orders.sort((a,b)=>Date.parse(b.entered)-Date.parse(a.entered));
      function showOrders(id,list){
        table(id,['Legs','Type','Price','Status','Filled / left','Entered'],list.map(o=>[externalOrders.has(String(o.id))?'External long · '+o.legs:o.legs,o.kind,usd(o.price),o.status,(o.filled??'—')+' / '+(o.remaining??'—'),time(o.entered)]),
          data.complete?'No matching orders returned.':'Unable to confirm orders.');
      }
      const receipt=el('liveReceipt');
      const pending=/^Order #(\d+) acknowledged · Fill unconfirmed$/.exec(receipt.textContent);
      if(data.complete&&pending&&orders.some(o=>String(o.id)===pending[1]&&o.status==='FILLED'))
        receipt.textContent='';
      const working=orders.filter(o=>!['FILLED','CANCELED','REPLACED','REJECTED','EXPIRED'].includes(o.status));
      // Keep known Live exposure across tab changes until a complete refresh clears it.
      window.liveRestartBlocked=!data.complete||data.positions.length>0||working.length>0||
        !!(data.management?.tracked||data.management?.unresolved||data.management?.fill||data.management?.cancel?.length);
      showOrders('brokerWorking',working);
      const end=Date.parse(data.asOf);
      const recent=orders.filter(o=>Date.parse(o.entered)>=end-60*86400000 && Date.parse(o.entered)<=end);
      showOrders('brokerHistory',recent);
      showFunding(data);
      window.entryArm?.bind(data.fundingAccount,data.suffix);
      window.resetTicket?.(data.suffix,data.fundingId,data.fundingAccount);
      window.showLimits?.(data);
      window.manageOrders?.(data,options?.replacement);
      status.textContent='Snapshot · '+time(data.asOf)+(job?' · Post-close check':' · Manual refresh');
      if(job){
        const matched=[...job.ids].every(id=>{
          const rows=orders.filter(o=>o.id===id);
          return rows.length===1&&rows[0].status==='FILLED'&&Number.isSafeInteger(rows[0].filled)&&rows[0].filled>0;
        });
        if(account&&data.complete===true&&matched&&Number.isSafeInteger(data.daily?.pnl)&&Number.isSafeInteger(data.daily?.trades)&&(data.daily.flat===true||data.daily.reconciled===true)&&
           !data.management?.unresolved&&!data.management?.tracked){
          afterClose=null;
          status.textContent+=' · Close reconciled';
        }else{
          window.liveRestartBlocked=true;
          block('Close not reconciled. Check positions and fills at Schwab, then refresh account.');
          status.textContent+=' · '+window.budgetIssue;
          if(!working.length&&!data.management?.unresolved&&!data.management?.tracked){
            if(data.complete)retryClose(job);
            else if(data.orderIssue==='Schwab rate limit reached. Wait before checking again.')retryClose(job,60000);
          }
        }
      }
      el('brokerData').hidden=false;
      if(options?.replacement){
        const editor=el('cancelPanel').querySelector?.('.replaceEditor[open]');
        if(editor)editor.scrollIntoView?.({block:'nearest'});
        else status.textContent+=' · Replacement draft cleared. Check order status and fills.';
      }
    }catch(error){
      if(request!==generation||job!==afterClose)return;
      if(background&&revision!==edits)return;
      if(!background){clearView();window.entryArm?.bind();}
      const wait=typeof error==='string'&&/^Account cooldown\. Retry in [0-9]+ seconds\.$/.test(error);
      status.textContent=wait?error:error==='Schwab rate limit reached. Wait before checking again.'?error:
        job?'Close not reconciled. Check Schwab and refresh account.':'Account unavailable. Check Live sign-in above, then refresh.';
      if(job){
        block(status.textContent);
        if(wait)retryClose(job,Number(error.match(/[0-9]+/)[0])*1000);
        else if(error==='Schwab rate limit reached. Wait before checking again.')retryClose(job,60000);
      }
    }finally{
      if(request===generation){
        refresh.disabled=false;
        if(afterClose&&job!==afterClose&&!el('portfolio').hidden)window.loadPortfolio();
      }
    }
  };
  refresh.onclick=()=>{window.restoreOrders?.();return window.loadPortfolio();};
})();
