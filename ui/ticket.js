'use strict';
(() => {
  const field=k=>el('lt'+k);
  const invoke=(name,args)=>window.__TAURI__.core.invoke(name,args);
  const note=text=>field('Summary').textContent=text;
  const send=field('Send'), review=field('Review'), confirm=field('Confirm');
  let additionId,suffix,fundingId,chain,version=0,timer,approved,sending=false;
  let locked=false;
  const four=()=>['IC','RIC'].includes(field('Side').value);
  const phrase=()=>(approved?.scale?.protection?'ADD AUTO ':approved?.scale?'ADD ':'')+(approved?.kind?'SEND '+approved.kind+(approved.exits?' AUTO ':' ')+suffix:'SEND '+suffix);
  function inheritedPlan(r){
    const p=r.scale.protection,pts=v=>(v/100).toFixed(2);
    if(p.quantity!==r.quantity+r.scale.quantity||!Number.isSafeInteger(p.gross)||!!r.kind!==!!p.package)
      throw 'Combined review mismatch. Refresh and review again.';
    const terms=r.kind?condorView.liveSummary(r.kind,r.legs[0].slice(6,12),p.package)+' · Fixed package prices':
      (p.take===100?scheduleText(p.schedule):'Capture '+p.take+'% · Target ≤ '+pts(p.target))+
      ' · Stop ≥ '+pts(p.stop)+' ('+p.multiple/10+'×) · Limit '+pts(p.cap)+
      (p.buffer==null?' fixed':' · Buffer '+pts(p.buffer));
    return '\nInherited automatic exits · '+p.quantity+' at projected avg '+(p.gross/p.quantity/100).toFixed(4)+
      (r.kind==='RIC'?' debit':' credit')+' if filled at limit\n'+terms+
      '\nUse confirmed fills to update size and average. An exit trigger requests cancellation of the unfilled add first. '+
      'After confirmation, recheck the trigger before one closing limit for all remaining contracts. '+
      'Conflicting fills or invalid limits can pause exits. Keep the app awake and verify fills at Schwab.';
  }
  function additionLabels(){
    for(const [id,value] of [['After','manual'],['Take','0']]){
      const option=Array.from(field(id).options??[]).find(x=>x.value===value);
      if(option)option.textContent=additionId?'Inherit position exits':'Manual exits';
    }
  }
  function packagePreview(){
    if(!chain)throw Error('Fetch same-day SPXW quotes.');
    const qty=count(),fee=liveCost();
    const {o,p}=condorView.read(field,chain,Date.now(),{qty},true);
    refresh.mark(p.shortTime);
    note(condorView.summary(o,p));
    condorView.chart(field('CondorChart'),o);
    const cap=Number(field('Cap').value)*100;
    if(!Number.isSafeInteger(Math.round(cap))||Math.abs(cap-Math.round(cap))>1e-6||cap<1)
      throw Error('Enter a positive risk cap with up to two decimals.');
    const profit=o.kind==='IC'?o.limit:o.width-o.limit;
    const day=o.legs[0].slice(6,12);
    const exits=field('After').value==='auto'?condorView.livePlan(field,o.kind,day,o.width/100,o.limit/100):undefined;
    field('Money').textContent='One '+(o.kind==='IC'?'credit':'debit')+' limit · '+(additionId&&!exits?'Inherit position exits':condorView.liveSummary(o.kind,day,exits));
    field('Costs').textContent=8*qty+' contract sides including exit.';
    if(!window.ticketBudget)throw Error(window.budgetIssue||'Refresh account to verify daily risk and buying power.');
    const r=ticketRisk({...window.ticketBudget,qty,width:o.width,limit:profit,fees:8*fee,cap:Math.round(cap),trigger:0});
    if(exits?.stop)r.stop=condor.sign(o)*(exits.stop*100-o.limit)*qty;
    riskView(field,r);
    field('EstimateNote').textContent='Estimated round-trip fees '+dollars(r.fees)+'.';
    return {args:{exits,legs:o.legs,kind:o.kind,suffix,quantity:qty,fee,limit:o.limit/100,cap:Math.round(cap)},oldest:p.shortTime};
  }
  function packageReview(r,args){
    if(!!r.exits!==!!args.exits||args.exits&&['target','stop','sideStop','minutes'].some(k=>r.exits[k]!==args.exits[k])||
       r.kind!==args.kind||r.suffix!==suffix||r.quantity!==args.quantity||Number(r.price)!==args.limit/100||
       !Array.isArray(r.legs)||r.legs.length!==4||r.legs.some((l,i)=>l!==args.legs[i])||
       r.fees!==8*args.quantity*args.fee||!Number.isSafeInteger(r.risk)||r.risk<=0||r.risk+r.fees>args.cap||
       !r.nonce||!Number.isSafeInteger(r.expires))throw 'Review mismatch. Fetch quotes again.';
    return 'Schwab •••• '+r.suffix+' · '+r.kind+' · DAY · Net '+(r.kind==='RIC'?'debit ':'credit ')+r.price+' pts\n'+
      r.legs.map((l,i)=>(condor.buys(r,i)?'Buy':'Sell')+' to open '+r.quantity+' '+l).join('\n')+
      '\nMaximum loss including estimated fees '+dollars(r.risk+r.fees)+' · All four legs in one order.';
  }
  const refresh=entryRefresh(field,()=>!!suffix&&!sending&&!el('portfolio').hidden&&el('liveTicket').open,fetchEntry);
  function invalidate(){
    additionLabels();
    window.strikePicker?.(field,null);
    refresh.mark();field('Quote').disabled=false;
    window.spreadVisual?.(field);
    version++;
    clearTimeout(timer);
    approved=null;
    riskView(field,null);
    field('Costs').textContent='';
    send.disabled=confirm.hidden=review.disabled=true;
    if(field('Price').readOnly)field('Price').value='';
    if(typeof condorView!=='undefined'){
      condorView.fields(field,null,true);
      condorView.chart(field('CondorChart'),null);
    }
    field('Money').textContent=four()?'Four-leg DAY limit. Review exit settings before sending.':'Minimum credit before fees. A limit may not fill.';
    note('');
  }
  function resetPackage(){
    field('After').value='manual';
    field('Goal').value=field('Barrier').value=field('WingStop').value='';
    field('Timer').value='20';
  }
  // Use the stable opaque account binding, never the suffix or a quote/review ID.
  let feeKey;
  const feeStatus=text=>field('FeeStatus').textContent=text;
  const feeText=cents=>'$'+(cents/100).toFixed(2)+' per contract per side';
  function liveCost(){
    const total=contractCost(field('Fee').value)+contractCost(field('ExtraFee').value);
    if(total>9999)throw Error('Combined cost must be $99.99 or less.');
    return total;
  }
  function restoreFees(account){
    feeKey=typeof account==='string'&&/^[a-f0-9]{64}$/.test(account)
      ?'thinkandwin.schwab.live.costs.v1.'+account:null;
    field('SaveFees').disabled=!feeKey;
    field('Fee').value='0.65';
    field('ExtraFee').value='0.00';
    feeStatus(feeKey?'Illustrative defaults · Other fees excluded until entered.':'Refresh account to save Live costs.');
    if(!feeKey)return;
    try{
      const raw=localStorage.getItem(feeKey);
      if(raw===null)return;
      const {commission,extra}=JSON.parse(raw);
      if(![commission,extra].every(n=>Number.isInteger(n)&&n>=0)||commission+extra>9999)
        throw Error('Invalid saved costs');
      field('Fee').value=(commission/100).toFixed(2);
      field('ExtraFee').value=(extra/100).toFixed(2);
      feeStatus('Saved on this device · '+feeText(commission+extra));
    }catch{
      field('Fee').value=field('ExtraFee').value='';
      feeStatus('Saved costs unavailable. Enter both amounts before review.');
    }
  }
  field('SaveFees').onclick=()=>{
    if(!feeKey)return;
    let total;
    try{total=liveCost();}catch(e){feeStatus(e.message);return;}
    const commission=contractCost(field('Fee').value);
    const raw=JSON.stringify({commission,extra:total-commission});
    try{
      localStorage.setItem(feeKey,raw);
      if(localStorage.getItem(feeKey)!==raw)throw Error('Readback failed');
      feeStatus('Saved on this device · '+feeText(total));
    }catch{feeStatus('Could not verify saved costs. Check both amounts after refresh.');}
  };
  window.resetTicket=(id,binding,account)=>{
    restoreFees(account);
    additionId=null;
    resetPackage();
    if(four())field('Side').value='P';
    field('Put').value=field('Call').value='';
    invalidate();
    suffix=id;fundingId=binding;window.ticketBudget=null;
    field('Execution').value='Limit';
    field('Pricing').value='Mid';setEntryMode(field);
    field('Qty').value='1';
    field('Take').value='60';
    field('Schedule').value='20';
    field('TimeCap').value='';
    showSchedule(field,Number(field('Take').value));
    field('Stop').value='20';
    field('StopRow').hidden=false;
    stopOptions(field);
    chain=null;
    el('liveTicket').open=false;locked=false;refresh.reset();
    field('Stamp').textContent='';
    field('Strike').value=field('Price').value=field('Delta').value='';
  };
  window.addLivePosition=fill=>{
    if(!suffix||sending||el('portfolio').hidden)return;
    const ticket=el('liveTicket');
    if(ticket.hidden){el('riskDisclosure').open=true;el('riskSummaryText').focus();return;}
    refresh.freeze(false);resetPackage();
    chain=null;locked=false;additionId=fill.id;
    field('Take').value='0';field('StopRow').hidden=true;stopOptions(field);field('Qty').value='1';
    field('Delta').value=field('Strike').value=field('Price').value='';
    field('Pricing').value='Mid';field('Side').value=fill.kind??fill.short[12];
    if(fill.kind){
      const [a,b,c,d]=fill.legs.map(id=>Number(id.slice(13))/1000);
      field('Rule').value='manual';
      field('Put').value=String(b);field('Call').value=String(c);
      field('PW').value=String(b-a);field('CW').value=String(d-c);
    }else{
      field('Strike').value=String(Number(fill.short.slice(13))/1000);
      field('Width').value=String(fill.width/100);
    }
    setEntryMode(field);invalidate();showSchedule(field,0);
    ticket.open=true;ticket.scrollIntoView({block:'start'});
    note('Adding to #'+fill.id+' · Enter the additional quantity. Review the inherited exits and combined quantity.');
    field('Qty').focus();refresh.schedule();
  };
  window.invalidateReview=()=>{invalidate();refresh.freeze(false);};
  function count(){
    const n=Number(field('Qty').value);
    if(!Number.isInteger(n)||n<1||n>30)throw Error('Choose 1–30 spreads.');
    return n;
  }
  function getPair(){
    const side=field('Side').value, width=Number(field('Width').value);
    if(!chain||!Number.isSafeInteger(width)||width<=0)throw Error('Choose a width and fetch quotes.');
    const now=Date.now(),target=Number(field('Delta').value);
    if(target&&!locked){
      const matched=matchDelta(chain,side,width,target,now,field('Pricing').value);
      if(!matched){field('Strike').value='';showPairs();throw Error('No fresh delta match. Fetch quotes or choose a strike.');}
      if(field('Strike').value&&Number(field('Strike').value)!==matched.strike)setEntryMode(field);
      field('Strike').value=matched.strike;locked=true;
    }
    showPairs();
    const strike=Number(field('Strike').value);
    const {short,long}=ticketLegs(chain,side,strike,width,now);
    const pair=paperPair(chain,short,long,now);
    refresh.mark(Math.min(pair.shortTime,pair.longTime));
    if(quoteIssue(pair)){
      window.spreadVisual?.(field,chain,pair,count(),pair.credit,true);
      field('Picker').querySelector?.('details')?.setAttribute('open','');
      throw Error(quoteIssue(pair));
    }
    return {short,long,pair};
  }
  function showPairs(){
    window.strikePicker?.(field,chain,false,strike=>{
      if(sending||approved||!chain||!el('liveTicket').open)return;
      additionId=null;field('Delta').value='';field('Strike').value=String(strike);locked=false;
      preview();
    });
  }
  function preview(){
    invalidate();
    showSchedule(field,Number(field('Take').value));
    try{
      if(four()){
        const {oldest}=packagePreview();
        review.disabled=sending;
        timer=setTimeout(()=>{invalidate();note('Quotes expired. Fetch again.');},Math.max(0,oldest+5000-Date.now()));
        return;
      }
      const exit=stopOptions(field);
      const {short,long,pair}=getPair();
      const qty=count();
      note('Sell '+qty+' '+short+'  ·  Buy '+qty+' '+long+'\nNatural '+(pair.credit/10000).toFixed(2)+'  ·  Mid '+((pair.credit+pair.debit)/20000).toFixed(3)+' pts');
      const limit=entryCredit(field,pair);
      window.spreadVisual?.(field,chain,pair,qty,limit,false);
      const profit=limit*qty,risk=pair.width*qty-profit;
      field('Money').textContent='Total credit at limit '+dollars(profit)+' before fees · Max loss '+dollars(risk)+' · Max ROC '+(100*profit/risk).toFixed(2)+'% · Limit may not fill.';
      const pct=Number(field('Take').value);
      const credit=limit/100;
      const target=captureDebit(limit,1,pct)/100;
      if(pct===100){
        const schedule=readSchedule(field,pct,pair.width/100);
        field('Money').textContent+=' · '+scheduleText(schedule);
      }else if(pct&&credit>0)field('Money').textContent+=target>=5?
        ' · At limit, close ≤ '+(target/100).toFixed(2)+' pts ('+((credit-target)*100/credit).toFixed(1)+'% captured)':
        ' · No profitable 0.05 buyback fits. Use manual exits or change the credit.';
      if(profit>0&&risk>0)
        field('Costs').textContent=costPreview(pair,credit*100,qty,pct===100?0:pct,liveCost());
      if(!window.ticketBudget)throw Error(window.budgetIssue||'Refresh account to verify daily risk and buying power.');
      riskView(field,ticketRisk({...window.ticketBudget,...exit,fullWidth:true,qty,width:pair.width,limit,
        fees:4*liveCost(),cap:Math.round(Number(field('Cap').value)*100),
        trigger:pct?Math.ceil(limit*Number(field('Stop').value)/5000)*500:0}));
      if(isOffset(field('Pricing').value)){
        const midLimit=Math.ceil((pair.credit+pair.debit)/1000)*500;
        field('Costs').textContent+=' · '+dollars((midLimit-limit)*qty)+' less credit than rounded midpoint at limit · Stops at natural';
      }
      if(additionId&&!pct)field('EstimateNote').textContent='Additional spreads only · Existing exit rules carry over.';
      review.disabled=sending||Boolean(pct&&pct!==100&&target<5);
      timer=setTimeout(()=>{invalidate();note('Quotes expired. Fetch again.');},Math.max(0,Math.min(pair.shortTime,pair.longTime)+15000-Date.now()));
    }catch(e){if(chain)field('Violation').textContent=e.message;note(e.message.replace('Paper fills require','Use'));}
  }
  for(const key of ['After','Goal','Barrier','WingStop','Timer','Rule','Put','Call','PW','CW','Side','Width','Delta','Strike','Pricing','Price','Cap','Qty','Take','Stop','Fee','ExtraFee','Execution','Buffer','Schedule','TimeCap'])field(key).oninput=()=>{
    refresh.freeze(false);
    if(['Side','Width','Delta','Strike','Put','Call','Rule','PW','CW'].includes(key))additionId=null;
    if(['Side','Width','Delta','Strike'].includes(key))locked=false;
    if(key==='Fee'||key==='ExtraFee'){
      try{feeStatus('Unsaved · '+feeText(liveCost()));}catch(e){feeStatus(e.message);}
    }
    if(key==='Side')resetPackage();
    if(key==='Rule')field('Put').value=field('Call').value='';
    if(key==='Strike')field('Delta').value='';
    if(['Pricing','Side','Width','Delta','Strike','Rule','Put','Call','PW','CW'].includes(key))setEntryMode(field);
    field('StopRow').hidden=!Number(field('Take').value);
    preview();
  };
  el('liveTicket').ontoggle=()=>{
    if(!el('liveTicket').open){invalidate();chain=null;refresh.reset();}
    else refresh.schedule();
  };
  field('Quote').onclick=()=>refresh.run();
  async function fetchEntry(auto){
    if(!auto){
      invalidate();chain=null;
      field('Stamp').textContent='';
      note('Fetching SPXW quotes…');
    }
    const v=version;
    try{
      const data=await requestEntryChain(manualStrikes(field));
      if(v!==version||(auto&&!field('Auto').checked))return;
      chain=data;
      const stamp=(data.targeted?'Four contracts · ':'Snapshot ')+new Date(data.received).toLocaleTimeString();
      function showContext(){
        if(chain!==data)return;
        const now=Date.now();
        let wait=Infinity;
        const summary=['SPX','NDX'].map(k=>{
          const g=data.gex?.[k];
          if(!g||now<g.time||now-g.time>=60000)return k+' GEX unavailable';
          wait=Math.min(wait,g.time+60000-now);
          return k+' '+g.spot+' · Net GEX '+g.net+' '+g.unit+' · + '+(g.positive??'—')+' / − '+(g.negative??'—');
        });
        field('Stamp').textContent=summary.join('   |   ')+' · '+stamp;
        if(Number.isFinite(wait))setTimeout(showContext,Math.max(wait,1));
      }
      if(data.gex)showContext();else field('Stamp').textContent=stamp;
      preview();
    }catch(e){if(v===version&&(!auto||field('Auto').checked)){invalidate();chain=null;field('Stamp').textContent='';note(refresh.pause(e)||quoteFailure(e));}}
  };
  review.onclick=async()=>{
    if(review.disabled||sending)return;
    const armToken=window.entryArm.current();
    if(!armToken){note('Arm live entries above before reviewing.');return;}
    let args;
    const costs=field('Costs').textContent;
    try{
      if(four())args=packagePreview().args;
      else {
      const {short,long,pair}=getPair();
      const limit=entryCredit(field,pair)/100;
      const amount=key=>{
        const raw=field(key).value;
        if(!/^(?:\d+|\d*\.\d{1,2})$/.test(raw))throw Error('Enter a limit and loss cap with up to two decimals.');
        const n=Math.round(Number(raw)*100);
        if(!Number.isSafeInteger(n)||n<=0)throw Error('Enter positive amounts.');
        return n;
      };
      const take=Number(field('Take').value);
      const exits=take?{take,schedule:readSchedule(field,take,pair.width/100),multiple:Number(field('Stop').value),buffer:stopOptions(field).buffer/100}:null;
      args={short,long,suffix,quantity:count(),limit,cap:amount('Cap'),fee:liveCost(),exits};
      }
    }catch(e){note(e.message);return;}
    const snapshot=field('EstimateNote').textContent;
    window.strikePicker?.(field,null);
    refresh.freeze(true);field('Quote').disabled=true;
    version++;clearTimeout(timer);approved=null;send.disabled=confirm.hidden=review.disabled=true;
    field('Price').value=(args.limit/100).toFixed(2);
    const v=version;
    note('Checking account and quotes…');
    try{
      args.fundingId=fundingId;
      const r=await invoke(args.kind?'review_condor':'review_vertical',args);
      if(v!==version)return;
      if(r.expires<=Date.now())throw 'Refresh expired quotes.';
      if(!r.reason&&additionId&&r.scale?.id!==additionId)throw 'The selected position changed. Refresh the account and review again.';
      const summary=args.kind?packageReview(r,args):'Schwab •••• '+r.suffix+' · DAY · Net credit '+r.price+' pts\nSell to open '+args.quantity+' '+r.short+'\nBuy to open '+args.quantity+' '+r.long+
        '\nAt limit before fees · Max profit '+dollars(args.limit*100*args.quantity)+' · Max loss '+dollars(r.risk);
      const plan=r.scale?.protection?inheritedPlan(r):args.kind&&args.exits?
        '\nAutomatic exits after confirmed entry · '+condorView.liveSummary(args.kind,args.legs[0].slice(6,12),args.exits)+
        '\nOne DAY limit for all remaining packages. Priority is stop, '+(args.exits.sideStop?'side stop, ':'')+'target, then timer. Stop and target use their stated limits. Other triggers use the fresh closing '+(args.kind==='RIC'?'credit rounded down':'debit rounded up')+' to a nickel within the wing width. Keep the app awake. Limits may remain unfilled.':
        args.exits?'\nLocal after fill · Capture '+args.exits.take+'% · Stop '+args.exits.multiple/10+'× actual credit (rounded up to nickel) + '+(args.exits.buffer/100).toFixed(2)+' pts to the limit. '+(args.exits.take===100?scheduleText(args.exits.schedule)+' · No profit target. Stop remains active and has priority.':'Target uses nearest valid 0.05 based on fill. At limit '+(captureDebit(args.limit*100,1,args.exits.take)/10000).toFixed(2)+' pts ('+(100-captureDebit(args.limit*100,1,args.exits.take)/args.limit).toFixed(1)+'% captured).')+' Requires the app awake and fresh quotes. Limit may not fill.':'\nManual exits';
      const addition=r.scale?'Add to #'+r.scale.id+' · '+r.scale.quantity+' open + '+args.quantity+' new = '+(r.scale.quantity+args.quantity)+' if filled.\n':'';
      if(r.scale?.protection)field('EstimateNote').textContent='Additional contracts only · Combined exits shown in review.';
      const estimate=r.scale?.protection?field('EstimateNote').textContent:snapshot;
      const source=r.powerSource==='nonMarginable'?'Using Schwab non-marginable buying power. Options-specific balance unavailable.\n':'';
      note(source+addition+summary+'\n'+estimate+(!args.kind&&costs?'\n'+costs:'')+plan+(!r.scale?.protection&&args.quantity>1?'\nPartial entry · Cancel the remainder and verify fills before managing the position.':'')+'\nReview expires at '+new Date(r.expires).toLocaleTimeString()+(r.reason?'\nBlocked · '+r.reason:''));
      if(r.reason){field('Violation').textContent=r.reason;field('Quote').disabled=false;refresh.freeze(false);return;}
      if(armToken!==window.entryArm.current())return;
      approved={...r,armToken};
      const strikes=(r.legs||[r.short,r.long]).map(id=>Number(id.slice(13))/1000).join('/');
      const action=r.scale?'Add':'Send';
      send.textContent=action+' real order · '+args.quantity+' × '+(r.kind||r.short[12])+' '+strikes+
        ' · '+r.price+(r.kind==='RIC'?' debit':' credit')+' · Max loss '+dollars(r.risk+(r.fees||0))+
        (r.kind?' incl. est. fees':' before fees');
      send.disabled=false;
      confirm.hidden=false;
      field('Prompt').textContent='Click below'+(r.scale?.protection?' to authorize the real add, cancellation on trigger and automatic exits for the combined position.':args.exits?' to authorize the real entry and automatic closing limit.':' to confirm this real entry with manual exits.');
      timer=setTimeout(()=>{invalidate();refresh.freeze(false);note('Review expired. Fetch fresh quotes.');},r.expires-Date.now());
    }catch(e){if(v===version){
      field('Quote').disabled=false;refresh.freeze(false);
      const pause=args.kind?refresh.pause(e):'';
      note(pause||(typeof e==='string'?e:'Review unavailable.'));
    }}
  };
  field('Cancel').onclick=()=>{refresh.freeze(false);preview();};
  send.onclick=async()=>{
    if(el('portfolio').hidden||sending||!approved||send.disabled||approved.armToken!==window.entryArm.current()||Date.now()>=approved.expires)return;
    const packageOrder=!!approved.kind;
    const args={nonce:approved.nonce,confirmation:phrase(),armToken:approved.armToken};
    sending=true;
    invalidate();
    const receipt=el('liveReceipt');
    receipt.textContent='Submitting real order. Check Schwab before taking further action.';
    try{receipt.textContent=await invoke('send_vertical',args);}
    catch(e){
      const pause=packageOrder?refresh.pause(e):'';
      receipt.textContent=pause||(typeof e==='string'?e:'Outcome unknown. Check Schwab directly. Do not resend.');
    }
    finally{sending=false;await window.syncMonitor?.();await window.loadPortfolio();}
  };
})();
