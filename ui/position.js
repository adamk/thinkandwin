'use strict';
(() => {
  let generation=0,poll,expiry;
  const node=(tag,text='')=>{const n=document.createElement(tag);n.textContent=text;return n;};
  const pts=n=>(n/100).toFixed(2);
  const call=(name,args)=>window.__TAURI__.core.invoke(name,args);
  window.renderPosition=(data,monitor)=>{
    const request=++generation;
    window.updateMonitorMark=null;
    clearTimeout(poll);clearTimeout(expiry);
    const panel=el('spreadPanel');
    panel.replaceChildren();panel.hidden=true;
    const fill=data?.management?.fill;
    const protectedAdd=monitor?.waiting&&data?.management?.pending?.some(o=>o.slot===monitor.slot&&o.protected);
    if(!fill||(monitor.waiting&&!fill.working&&!protectedAdd))return;
    const {short,long,width,quantity=1}=fill;
    const four=!!fill.kind,reverse=fill.kind==='RIC',sign=reverse?-1:1;
    const unit=reverse?'credit':'debit';
    const packageData=four?{...fill,date:'20'+fill.day.slice(0,2)+'-'+fill.day.slice(2,4)+'-'+fill.day.slice(4),
      strikes:fill.legs.map(id=>Number(id.slice(13))/1000),width:width*100}:null;
    if(four&&!condor.valid(packageData))return;
    const opened=fill.opened??quantity;
    const original=fill.gross??fill.credit*opened;
    const gross=original*quantity/opened;
    // Schwab execution totals use premium cents. Actual commissions are absent here.
    const ledger=mark=>spreadLedger({gross:sign*original*100,filled:opened,closed:opened-quantity,
      paid:sign*(fill.closedDebit??0)*100},mark==null?null:sign*mark);
    panel.hidden=false;
    const header=node('h2',four?'SPXW · '+(reverse?'Reverse iron condor':'Iron condor')+' · '+
      packageData.strikes.join(' / ')+' · '+quantity+' × '+(original/opened/100).toFixed(4)+' avg '+(reverse?'debit':'credit'):
      'SPXW · '+(short[12]==='P'?'Bull put':'Bear call')+' '+Number(short.slice(13))/1000+' / '+Number(long.slice(13))/1000+' · '+quantity+' × '+(gross/quantity/100).toFixed(original%opened?4:2)+' avg credit');
    const stats=node('div');stats.className='markGrid';
    const [pnl,capture,debit]=['Open gross P&L',reverse?'Return on debit':'Premium captured','Closing '+unit+' (pts)'].map(title=>{
      const box=node('div',title),value=node('strong','—');box.append(value);stats.append(box);return value;
    });
    const stamp=node('small','Checking quotes…');
    panel.append(header,stats,stamp);
    if(monitor?.rules?.id===fill.id&&monitor?.rules?.take===100)
      panel.append(node('strong',scheduleText(monitor.rules.schedule)));
    if(four){
      panel.append(node('small',fill.legs.map((id,i)=>(condor.buys(fill,i)?'Long ':'Short ')+id).join(' · ')));
      const levels=monitor.rules?.id===fill.id&&monitor.key&&monitor.rules.package;
      panel.append(node('strong',levels?'Local exits armed · '+condorView.liveSummary(fill.kind,fill.day,levels):
        protectedAdd?'Inherited exits · Check scale-in monitor above':monitor.waiting?'Waiting for entry completion · Exits paused':
        monitor.busy||monitor.attempted?'Verify closing fills at Schwab.':'No automatic exits armed.'));
    }else if(window.positionPayoff){
      const payoff=node('section');payoff.className='spreadVisual';
      window.positionPayoff(payoff,{short,long,qty:quantity,credit:original*100/opened});
      panel.append(payoff);
    }
    if(fill.opened){
      const closed=opened-quantity, realized=ledger().realized;
      panel.append(node('small',closed+' of '+opened+' closed · '+quantity+ ' open · Avg '+unit+' '+
        (fill.closedDebit/closed/100).toFixed(4)+' · Est. realized gross P&L '+dollars(realized)));
      if(fill.working)panel.append(node('small','Closing order #'+fill.closeId+' · '+(fill.closeRequested-fill.closeFilled)+' still pending. Wait for a final status before closing again.'));
      else if(!four&&!monitor.key&&!monitor.busy&&!monitor.attempted&&!data.management.tracked&&data.complete!==false)panel.append(node('small','Local exits off. Review remaining spreads or arm new exits.'));
    }else if(fill.requested)panel.append(node('small',quantity+' of '+fill.requested+' filled · '+(protectedAdd?'See scale-in monitor.':fill.working?'Cancel remainder to resolve entry. Exits paused.':'Remainder ended.')));
    const locked=fill.working||monitor.busy||monitor.attempted||data.complete===false||data.management.unresolved||data.management.tracked;
    if(protectedAdd)panel.append(node('small','Scale-in pending · Confirmed fills determine the closing quantity. Check monitoring status.'));
    else if(locked&&!fill.working)panel.append(node('small','Close pending reconciliation. Check remaining exposure at Schwab.'));
    const form=node('details'),label=node('label',reverse?'Minimum closing credit (pts)':'Maximum closing debit (pts)'),price=node('input');
    price.type='number';price.min='0.05';price.step='0.05';label.append(price);
    const use=node('button','Use natural'),summary=node('pre'),prompt=node('label'),code=node('input'),send=node('button','Send real close');
    code.type='checkbox';code.id='confirmClose';prompt.htmlFor=code.id;
    const count=node('input'),countLabel=node('label','Spreads to close');
    count.type='number';count.min='1';count.max=String(quantity);count.step='1';count.value=String(quantity);
    countLabel.append(count);
    form.append(node('summary',four?'Close condor':'Close spread'),node('small','Schwab •••• '+data.suffix+' · '+quantity+' open · DAY '+unit+' limit.'+
      (four?' All four legs together. A manual submission turns off local exits for the remainder. Verify execution at Schwab.':' Submitting stops local exits for this position, including its remaining spreads.')));
    if(quantity>1)form.append(countLabel);
    form.append(label,use,summary,prompt,code,send);
    if(!locked)panel.append(form);
    let natural=null,until=0,sending=false;
    let confirmed,requested;
    function validate(){
      const n=Number(price.value),limit=Math.round(n*100);
      const qty=Number(count.value);
      const validSize=Number.isInteger(qty)&&qty>=1&&qty<=quantity;
      const valid=validSize&&Number.isSafeInteger(limit)&&limit>=5&&limit<width&&limit%5===0&&Math.abs(n*100-limit)<1e-6;
      const phrase=four?'CLOSE '+fill.kind+' '+data.suffix+' '+qty+' '+pts(limit):'CLOSE '+data.suffix+(quantity>1||fill.opened?' '+qty:'')+' '+pts(limit);
      requested=phrase;
      summary.textContent=!validSize?'Choose 1–'+quantity+' whole spreads.':valid?
        (four?fill.legs.map((id,i)=>(condor.buys(fill,i)?'Sell':'Buy')+' to close '+qty+' '+id).join('\n'):
        'Buy to close '+qty+' '+short+'\nSell to close '+qty+' '+long)+
        '\nAt limit · '+(reverse?'Proceeds ':'Cost ')+dollars(limit*qty*100)+' · Est. gross P&L '+dollars(Math.round(sign*(original/opened-limit)*qty*100))+
        '\nIf filled · '+(quantity-qty)+' still open · Local exits off':
        'Enter a '+(reverse?'minimum credit':'maximum debit')+' in 0.05 increments below the width.';
      prompt.textContent=valid?'Confirm close · '+qty+' × '+pts(limit)+' '+unit+' · •••• '+data.suffix:'';
      use.disabled=locked||sending||!natural||until<=Date.now();
      code.disabled=!valid||sending;
      send.disabled=use.disabled||!valid||!code.checked||confirmed!==phrase;
      return limit;
    }
    function stale(reason='Quote expired.'){
      if(request!==generation)return;
      clearTimeout(expiry);
      natural=null;until=0;
      pnl.textContent=capture.textContent=debit.textContent='—';
      stamp.textContent=reason+' Closing disabled until fresh quotes arrive. Check Schwab for urgent exits.';
      const lost=code.checked&&!sending;
      code.checked=false;confirmed=null;validate();
      if(lost)stamp.textContent+=' Confirmation cleared. No close sent from this form.';
    }
    let markVersion=0;
    async function mark(){
      const cycle=++markVersion;
      if(request!==generation||sending||cycle!==markVersion)return;
      let delay=4000;
      try{
        const start=Date.now();
        const chain=four?await requestEntryChain(packageData.strikes):await schwabDesk.pair(short,long);
        if(request!==generation||sending||cycle!==markVersion)return;
        let pair;
        if(four){
          if(Date.now()-start>4000)throw Error();
          const p=condor.quote(packageData,chain,Date.now());
          pair={debit:p.exit,width:packageData.width,shortTime:p.shortTime,longTime:p.longTime};
        }else pair=paperPair(chain,short,long,Date.now());
        if(pair.debit<=0||pair.debit>=pair.width||pair.width!==width*100)throw Error();
        if(until&&until<=Date.now())stale();
        natural=pair.debit/100;
        const oldest=Math.min(pair.shortTime,pair.longTime);
        until=oldest+5000;
        if(until<=Date.now()||Math.abs(pair.shortTime-pair.longTime)>1500)throw Error('Quotes stale or out of sync.');
        pnl.textContent=dollars(ledger(pair.debit).unrealized);
        capture.textContent=(sign*(gross-natural*quantity)*100/gross).toFixed(1)+'%';
        debit.textContent=pts(natural);
        stamp.textContent=(four?'Four-leg natural '+unit:'Short ask − long bid')+' · Before fees · '+new Date(oldest).toLocaleTimeString()+' · Quote age at check '+((Date.now()-oldest)/1000).toFixed(1)+'s · '+(chain.requestMs??'—')+' ms';
        clearTimeout(expiry);
        expiry=setTimeout(stale,Math.max(0,until-Date.now()));
        validate();
        // Budget for the next round trip against the older leg, not response time.
        delay=Math.max(2000,Math.min(4000,until-Date.now()-1500));
      }catch(error){
        if(request!==generation||sending||cycle!==markVersion)return;
        if(!four){
          notePairLimit(error);
          const limit=quoteLimit(error);
          if(limit)delay=Math.max(delay,Math.min(2147483647,limit.seconds*1000));
        }
        stale(quoteFailure(error));
      }
      if(request===generation&&!sending)poll=setTimeout(mark,four?Math.max(5000,Math.min(60000,entryWait()),Date.now()<schwabDesk.slowUntil?10000:0):delay);
    }
    count.oninput=price.oninput=()=>{code.checked=false;confirmed=null;validate();};
    code.oninput=()=>{confirmed=code.checked?requested:null;validate();};
    use.onclick=()=>{if(!use.disabled){price.value=pts((reverse?Math.floor:Math.ceil)(natural/5)*5);price.oninput();}};
    send.onclick=async()=>{
      if(el('portfolio').hidden||request!==generation||sending)return;
      if(until&&until<=Date.now()){stale();return;}
      const limit=validate();
      if(send.disabled)return;
      const confirmation=confirmed;
      clearTimeout(poll);
      sending=true;count.disabled=price.disabled=true;code.checked=false;confirmed=null;validate();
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
    // While protected, display the native monitor's validated vertical mark
    // without polling the same pair twice. This never sets natural or until.
    if(!four&&monitor.key&&monitor.rules?.id===fill.id&&monitor.armed){
      window.updateMonitorMark=current=>{
        if(request!==generation||sending||form.open)return;
        clearTimeout(expiry);
        const h=current?.health,m=h?.displayMark,age=Date.now()-h?.oldest;
        if(current?.key!==monitor.key||current?.rules?.id!==fill.id||!current?.armed||
           h?.error||h?.key!==monitor.key||m?.short!==short||m?.long!==long||
           !Number.isSafeInteger(m?.debit)||m.debit<=0||m.debit>=width||
           !Number.isSafeInteger(h.oldest)||!(age>=0&&age<5000)){
          stale('Monitor mark unavailable.');return;
        }
        pnl.textContent=dollars(ledger(m.debit*100).unrealized);
        capture.textContent=(sign*(gross-m.debit*quantity)*100/gross).toFixed(1)+'%';
        debit.textContent=pts(m.debit);
        stamp.textContent='Live monitor · Reference only · Before fees · '+new Date(h.oldest).toLocaleTimeString();
        expiry=setTimeout(()=>stale('Monitor mark expired.'),5000-age);
      };
      form.ontoggle=()=>{
        if(request!==generation||sending)return;
        ++markVersion;clearTimeout(poll);
        stale('Checking quotes.');
        if(form.open)mark();
      };
      validate();window.updateMonitorMark(monitor);
    }else{validate();mark();}
  };
})();
