'use strict';
(() => {
  const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
  const usd=n=>Number.isFinite(n)?money.format(n):'—';
  const et=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit'});
  const time=s=>Number.isFinite(Date.parse(s))?et.format(new Date(s))+' ET':'—';
  const refresh=el('brokerRefresh'),status=el('brokerStatus');
  const allow=el('allowNonMarginable'),save=el('saveFunding'),message=el('fundingStatus');
  let generation=0;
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
      window.ticketBudget=null;
      save.disabled=allow.checked===data.fallbackEnabled;
      message.textContent=(save.disabled?'Refresh to restore sizing.':'Unsaved · Account •••• '+data.suffix);
    };
    save.onclick=async()=>{
      if(request!==generation||save.disabled||allow.disabled||el('portfolio').hidden)return;
      save.disabled=allow.disabled=true;
      window.invalidateReview?.();
      window.ticketBudget=null;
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
    window.clearPortfolio();
    const request=generation;
    refresh.disabled=true;
    status.textContent='Requesting Schwab snapshot…';
    try{
      const {referenceFunds,...data}=await window.__TAURI__.core.invoke('account_dashboard');
      if(request!==generation)return;
      showReferenceFunds(referenceFunds);
      el('brokerTitle').textContent='Schwab •••• '+data.suffix;
      for(const key of ['Equity','Power','Cash']) el('broker'+key).textContent=usd(data[key.toLowerCase()]);
      table('brokerPositions',['Instrument','Qty','Market value','Unrealized P&L'],
        data.positions.map(p=>[p.symbol,p.qty,usd(p.value),usd(p.pnl)]),'No positions returned.');
      el('orderWarning').hidden=data.complete;
      el('orderWarning').textContent=data.complete?'':'Orders unconfirmed · '+(data.orderIssue||'Incomplete response.')+' Verify directly with Schwab.';
      const orders=data.orders.sort((a,b)=>Date.parse(b.entered)-Date.parse(a.entered));
      function showOrders(id,list){
        table(id,['Legs','Type','Price','Status','Filled / left','Entered'],list.map(o=>[o.legs,o.kind,usd(o.price),o.status,(o.filled??'—')+' / '+(o.remaining??'—'),time(o.entered)]),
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
      window.resetTicket?.(data.suffix,data.fundingId);
      window.showLimits?.(data);
      window.manageOrders?.(data,options?.replacement);
      status.textContent='Snapshot · '+time(data.asOf)+' · Manual refresh';
      el('brokerData').hidden=false;
      if(options?.replacement){
        const editor=el('cancelPanel').querySelector?.('.replaceEditor[open]');
        if(editor)editor.scrollIntoView?.({block:'nearest'});
        else status.textContent+=' · Replacement draft cleared. Check order status and fills.';
      }
    }catch{
      if(request!==generation)return;
      window.clearPortfolio();
      window.entryArm?.bind();
      status.textContent='Account unavailable. Check Live sign-in above, then refresh.';
    }finally{
      if(request===generation)refresh.disabled=false;
    }
  };
  refresh.onclick=()=>{window.restoreOrders?.();return window.loadPortfolio();};
})();
