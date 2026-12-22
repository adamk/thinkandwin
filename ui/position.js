'use strict';
(() => {
  let generation=0,poll,expiry;
  const node=(tag,text='')=>{const n=document.createElement(tag);n.textContent=text;return n;};
  const pts=n=>(n/100).toFixed(2);
  const call=(name,args)=>window.__TAURI__.core.invoke(name,args);
  window.renderPosition=(data,monitor)=>{
    const request=++generation;
    clearTimeout(poll);clearTimeout(expiry);
    const panel=el('spreadPanel');
    panel.replaceChildren();panel.hidden=true;
    const fill=data?.management?.fill;
    if(!fill||(monitor.waiting&&!fill.working))return;
    const {short,long,width,quantity=1}=fill;
    const opened=fill.opened??quantity;
    const original=fill.gross??fill.credit*opened;
    const gross=original*quantity/opened;
    // Schwab execution totals use premium cents. Actual commissions are absent here.
    const ledger=mark=>spreadLedger({gross:original*100,filled:opened,closed:opened-quantity,
      paid:(fill.closedDebit??0)*100},mark);
    panel.hidden=false;
    const header=node('h2','SPXW · '+(short[12]==='P'?'Bull put':'Bear call')+' '+Number(short.slice(13))/1000+' / '+Number(long.slice(13))/1000+' · '+quantity+' × '+(gross/quantity/100).toFixed(original%opened?4:2)+' avg credit');
    const stats=node('div');stats.className='markGrid';
    const [pnl,capture,debit]=['Open gross P&L','Premium captured','Closing debit (pts)'].map(title=>{
      const box=node('div',title),value=node('strong','—');box.append(value);stats.append(box);return value;
    });
    const stamp=node('small','Checking quotes…');
    panel.append(header,stats,stamp);
    if(monitor?.rules?.id===fill.id&&monitor?.rules?.take===100)
      panel.append(node('strong',scheduleText(monitor.rules.schedule)));
    if(window.positionPayoff){
      const payoff=node('section');payoff.className='spreadVisual';
      window.positionPayoff(payoff,{short,long,qty:quantity,credit:original*100/opened});
      panel.append(payoff);
    }
    if(fill.opened){
      const closed=opened-quantity, realized=ledger().realized;
      panel.append(node('small',closed+' of '+opened+' closed · '+quantity+' open · Avg debit '+
        (fill.closedDebit/closed/100).toFixed(4)+' · Est. realized gross P&L '+dollars(realized)));
      if(fill.working)panel.append(node('small','Closing order #'+fill.closeId+' · '+(fill.closeRequested-fill.closeFilled)+' still pending. Wait for a final status before closing again.'));
      else if(!monitor.key&&!monitor.busy&&!monitor.attempted&&!data.management.tracked&&data.complete!==false)panel.append(node('small','Local exits off. Review remaining spreads or arm new exits.'));
    }else if(fill.requested)panel.append(node('small',quantity+' of '+fill.requested+' filled · '+(fill.working?'Cancel remainder to resolve entry. Exits paused.':'Remainder ended.')));
    const locked=fill.working||monitor.busy||monitor.attempted||data.complete===false||data.management.unresolved||data.management.tracked;
    if(locked&&!fill.working)panel.append(node('small','Close pending reconciliation. Check remaining exposure at Schwab.'));
    const form=node('details'),label=node('label','Maximum closing debit (pts)'),price=node('input');
    price.type='number';price.min='0.05';price.step='0.05';label.append(price);
    const use=node('button','Use natural'),summary=node('pre'),prompt=node('label'),code=node('input'),send=node('button','Send real close');
    code.autocomplete='off';code.spellcheck=false;
    const count=node('input'),countLabel=node('label','Spreads to close');
    count.type='number';count.min='1';count.max=String(quantity);count.step='1';count.value=String(quantity);
    countLabel.append(count);
    form.append(node('summary','Close spread'),node('small','Schwab •••• '+data.suffix+' · '+quantity+' open · DAY debit limit. Submitting stops all local exits, including for spreads left open.'));
    if(quantity>1)form.append(countLabel);
    form.append(label,use,summary,prompt,code,send);
    if(!locked)panel.append(form);
    let natural=null,until=0,sending=false;
    function validate(){
      const n=Number(price.value),limit=Math.round(n*100);
      const qty=Number(count.value);
      const validSize=Number.isInteger(qty)&&qty>=1&&qty<=quantity;
      const valid=validSize&&Number.isSafeInteger(limit)&&limit>=5&&limit<width&&limit%5===0&&Math.abs(n*100-limit)<1e-6;
      const phrase='CLOSE '+data.suffix+(quantity>1||fill.opened?' '+qty:'')+' '+pts(limit);
      summary.textContent=!validSize?'Choose 1–'+quantity+' whole spreads.':valid?
        'Buy to close '+qty+' '+short+'\nSell to close '+qty+' '+long+
        '\nAt limit · Cost '+dollars(limit*qty*100)+' · Est. gross P&L '+dollars(Math.round((original/opened-limit)*qty*100))+
        '\nIf filled · '+(quantity-qty)+' still open · Local exits off':
        'Enter a maximum debit in 0.05 increments below the width.';
      prompt.textContent=valid?'Type '+phrase+' to confirm':'';
      use.disabled=locked||sending||!natural||until<=Date.now();
      code.disabled=!valid||sending;
      send.disabled=use.disabled||!valid||code.value!==phrase;
      return limit;
    }
    function stale(){
      natural=null;until=0;
      pnl.textContent=capture.textContent=debit.textContent='—';
      stamp.textContent='Fresh quotes unavailable. Closing disabled.';
      code.value='';validate();
    }
    async function mark(){
      try{
        const chain=await call('monitor_pair',{short,long});
        if(request!==generation)return;
        const pair=paperPair(chain,short,long,Date.now());
        if(pair.debit<=0||pair.debit>=pair.width||pair.width!==width*100)throw Error();
        natural=pair.debit/100;
        const oldest=Math.min(pair.shortTime,pair.longTime);
        until=oldest+5000;
        if(until<=Date.now()||Math.abs(pair.shortTime-pair.longTime)>1500)throw Error();
        pnl.textContent=dollars(ledger(pair.debit).unrealized);
        capture.textContent=((gross-natural*quantity)*100/gross).toFixed(1)+'%';
        debit.textContent=pts(natural);
        stamp.textContent='Short ask − long bid · Before fees · '+new Date(oldest).toLocaleTimeString()+' · Quote age at check '+((Date.now()-oldest)/1000).toFixed(1)+'s · '+(chain.requestMs??'—')+' ms';
        clearTimeout(expiry);
        expiry=setTimeout(stale,Math.max(0,until-Date.now()));
        validate();
      }catch(error){notePairLimit(error);if(request===generation)stale();}
      if(request===generation)poll=setTimeout(mark,4000);
    }
    count.oninput=price.oninput=()=>{code.value='';validate();};
    code.oninput=validate;
    use.onclick=()=>{if(!use.disabled){price.value=pts(Math.ceil(natural/5)*5);price.oninput();}};
    send.onclick=async()=>{
      const limit=validate();
      if(el('portfolio').hidden||request!==generation||send.disabled)return;
      const confirmation=code.value;
      sending=true;count.disabled=price.disabled=true;code.value='';validate();
      const receipt=el('liveReceipt');
      receipt.textContent='Rechecking position and closing limit…';
      try{
        await call('manual_close',{fill,quantity:Number(count.value),suffix:data.suffix,limit,confirmation,key:monitor.key??null});
        receipt.textContent='';
      }catch(e){receipt.textContent=typeof e==='string'?e:'Close unconfirmed. Verify at Schwab before retrying.';}
      finally{
        await window.syncMonitor();
        if(request===generation)await window.loadPortfolio();
      }
    };
    validate();mark();
  };
})();
