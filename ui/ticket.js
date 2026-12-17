'use strict';
(() => {
  const field=k=>el('lt'+k);
  const invoke=(name,args)=>window.__TAURI__.core.invoke(name,args);
  const note=text=>field('Summary').textContent=text;
  const send=field('Send'), review=field('Review'), confirm=field('Confirm'), input=field('Text');
  let suffix,chain,version=0,timer,approved,sending=false;
  function invalidate(){
    version++;
    clearTimeout(timer);
    approved=null;
    riskView(field,null);
    field('Costs').textContent='';
    input.value='';
    send.disabled=confirm.hidden=review.disabled=true;
    if(field('Price').readOnly)field('Price').value='';
    field('Money').textContent='Minimum credit before fees. A limit may not fill.';
    note('');
  }
  window.resetTicket=id=>{
    invalidate();
    suffix=id;window.ticketBudget=null;
    field('Execution').value='Limit';field('ExecutionRow').hidden=field('BufferRow').hidden=true;
    field('Pricing').value='Mid';setEntryMode(field);
    field('Qty').value='1';
    field('Take').value='0';
    field('Stop').value='20';
    field('StopRow').hidden=true;
    chain=null;
    el('liveTicket').open=false;
    field('Stamp').textContent='';
    field('Strike').value=field('Price').value=field('Delta').value='';
  };
  window.invalidateReview=invalidate;
  function count(){
    const n=Number(field('Qty').value);
    if(!Number.isInteger(n)||n<1||n>30)throw Error('Choose 1–30 spreads.');
    return n;
  }
  function getPair(){
    const side=field('Side').value, width=Number(field('Width').value);
    if(!chain||!Number.isSafeInteger(width)||width<=0)throw Error('Choose a width and fetch quotes.');
    const now=Date.now(),target=Number(field('Delta').value);
    if(target){
      const matched=matchDelta(chain,side,width,target,now);
      if(!matched)throw Error('No fresh delta match. Fetch quotes or choose a strike.');
      if(field('Strike').value&&Number(field('Strike').value)!==matched.strike)setEntryMode(field);
      field('Strike').value=matched.strike;
    }
    const strike=Number(field('Strike').value);
    const find=k=>chain.quotes.find(q=>q.side===side&&q.strike===k)?.symbol;
    const short=find(strike),long=find(strike+(side==='P'?-width:width));
    if(!short||!long)throw Error('Choose a listed short strike and width or select delta.');
    const pair=paperPair(chain,short,long,now);
    if(pair.credit<=0)throw Error('No positive natural credit.');
    return {short,long,pair};
  }
  function preview(){
    invalidate();
    try{
      const exit=stopOptions(field,false);
      const {short,long,pair}=getPair();
      const qty=count();
      note('Sell '+qty+' '+short+'  ·  Buy '+qty+' '+long+'\nNatural '+(pair.credit/10000).toFixed(2)+'  ·  Mid '+((pair.credit+pair.debit)/20000).toFixed(3)+' pts');
      const limit=entryCredit(field,pair);
      const profit=limit*qty,risk=pair.width*qty-profit;
      field('Money').textContent='Total credit at limit '+dollars(profit)+' before fees · Max loss '+dollars(risk)+' · Max ROC '+(100*profit/risk).toFixed(2)+'% · Limit may not fill.';
      const pct=Number(field('Take').value);
      const credit=limit/100;
      const target=Math.floor(credit*(100-pct)/500)*5;
      if(pct&&credit>0)field('Money').textContent+=target>=5?
        ' · At limit, close ≤ '+(target/100).toFixed(2)+' pts ('+((credit-target)*100/credit).toFixed(1)+'% captured)':
        ' · Target below 0.05. Lower the percentage or use manual exits.';
      if(profit>0&&risk>0)
        field('Costs').textContent=costPreview(pair,credit*100,qty,pct,contractCost(field('Fee').value));
      if(!window.ticketBudget)throw Error('Check account balances, open positions and saved daily limits.');
      riskView(field,ticketRisk({...window.ticketBudget,...exit,qty,width:pair.width,limit,
        fees:4*contractCost(field('Fee').value),cap:Math.round(Number(field('Cap').value)*100),
        trigger:pct?Math.ceil(limit*Number(field('Stop').value)/5000)*500:0}));
      review.disabled=sending||Boolean(pct&&target<5);
      timer=setTimeout(()=>{invalidate();note('Quotes expired. Fetch again.');},Math.max(0,Math.min(pair.shortTime,pair.longTime)+15000-Date.now()));
    }catch(e){if(chain)field('Violation').textContent=e.message;note(e.message.replace('Paper fills require','Use'));}
  }
  for(const key of ['Side','Width','Delta','Strike','Pricing','Price','Cap','Qty','Take','Stop','Fee','Execution','Buffer'])field(key).oninput=()=>{
    if(key==='Strike')field('Delta').value='';
    if(['Pricing','Side','Width','Delta','Strike'].includes(key))setEntryMode(field);
    field('StopRow').hidden=!Number(field('Take').value);
    preview();
  };
  el('liveTicket').ontoggle=()=>{if(!el('liveTicket').open)invalidate();};
  field('Quote').onclick=async()=>{
    invalidate();
    const v=version;
    chain=null;
    field('Stamp').textContent='';
    note('Fetching SPXW quotes…');
    try{
      const data=await invoke('schwab_snapshot');
      if(v!==version)return;
      chain=data;
      field('Stamp').textContent='Snapshot '+new Date(data.received).toLocaleTimeString();
      preview();
    }catch{if(v===version)note('Quotes unavailable. Retry fetch.');}
  };
  review.onclick=async()=>{
    if(review.disabled||sending)return;
    let args;
    const costs=field('Costs').textContent;
    try{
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
      const exits=take?{take,multiple:Number(field('Stop').value),buffer:stopOptions(field,false).buffer/100}:null;
      args={short,long,suffix,quantity:count(),limit,cap:amount('Cap'),fee:contractCost(field('Fee').value),exits};
    }catch(e){note(e.message);return;}
    const snapshot=field('EstimateNote').textContent;
    version++;clearTimeout(timer);approved=null;input.value='';send.disabled=confirm.hidden=review.disabled=true;
    field('Price').value=(args.limit/100).toFixed(2);
    const v=version;
    note('Checking account and quotes…');
    try{
      const r=await invoke('review_vertical',args);
      if(v!==version)return;
      if(r.expires<=Date.now())throw 'Refresh expired quotes.';
      const summary='Schwab •••• '+r.suffix+' · DAY · Net credit '+r.price+' pts\nSell to open '+args.quantity+' '+r.short+'\nBuy to open '+args.quantity+' '+r.long+
        '\nAt limit before fees · Max profit '+dollars(args.limit*100*args.quantity)+' · Max loss '+dollars(r.risk);
      const plan=args.exits?'\nLocal after fill · Capture '+args.exits.take+'% · Stop '+args.exits.multiple/10+'× actual credit (rounded up to nickel) + '+(args.exits.buffer/100).toFixed(2)+' pts to the limit. Target rounds down. Requires fresh quotes. Limit may not fill.':'\nManual exits';
      note(summary+'\n'+snapshot+(costs?'\n'+costs:'')+plan+(args.quantity>1?'\nPartial entry · Cancel the remainder and wait for confirmation before exits can arm.':'')+'\nQuotes valid until '+new Date(r.expires).toLocaleTimeString()+(r.reason?'\nBlocked · '+r.reason:''));
      if(r.reason){field('Violation').textContent=r.reason;return;}
      approved=r;
      confirm.hidden=false;
      field('Prompt').textContent='Type SEND '+suffix+(args.exits?' to authorize the real entry and automatic closing limit.':' to confirm this real entry with manual exits.');
      timer=setTimeout(()=>{invalidate();note('Review expired. Fetch fresh quotes.');},r.expires-Date.now());
    }catch(e){if(v===version)note(typeof e==='string'?e:'Review unavailable.');}
  };
  field('Cancel').onclick=preview;
  input.oninput=()=>{send.disabled=!approved||input.value!=='SEND '+suffix||Date.now()>=approved.expires;};
  send.onclick=async()=>{
    if(el('portfolio').hidden||sending||!approved||send.disabled||input.value!=='SEND '+suffix||Date.now()>=approved.expires)return;
    const args={nonce:approved.nonce,confirmation:input.value};
    sending=true;
    invalidate();
    const receipt=el('liveReceipt');
    receipt.textContent='Submitting real order. Check Schwab before taking further action.';
    try{receipt.textContent=await invoke('send_vertical',args);}
    catch(e){receipt.textContent=typeof e==='string'?e:'Outcome unknown. Check Schwab directly. Do not resend.';}
    finally{sending=false;await window.syncMonitor?.();await window.loadPortfolio();}
  };
})();
