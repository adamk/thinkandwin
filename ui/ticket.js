'use strict';
(() => {
  const field=k=>el('lt'+k);
  const invoke=(name,args)=>window.__TAURI__.core.invoke(name,args);
  const note=text=>field('Summary').textContent=text;
  const send=field('Send'), review=field('Review'), confirm=field('Confirm'), input=field('Text');
  let pricing="Mid",suffix,chain,version=0,timer,approved,sending=false;
  function invalidate(){
    version++;
    clearTimeout(timer);
    approved=null;
    field('Costs').textContent='';
    input.value='';
    send.disabled=confirm.hidden=review.disabled=true;
    field('Natural').disabled=field('Mid').disabled=true;
    field('Money').textContent='Minimum credit before fees. A limit may not fill.';
    note('');
  }
  window.resetTicket=id=>{
    invalidate();
    suffix=id;
    pricing="Mid";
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
      const {short,long,pair}=getPair();
      const qty=count();
      note('Sell '+qty+' '+short+'  ·  Buy '+qty+' '+long+'\nNatural '+(pair.credit/10000).toFixed(2)+'  ·  Mid '+((pair.credit+pair.debit)/20000).toFixed(3)+' pts');
      field('Natural').disabled=field('Mid').disabled=false;
      if(pricing){
        const premium=pricing==='Mid'?(pair.credit+pair.debit)/2:pair.credit;
        field('Price').value=(Math.ceil(premium/500)*0.05).toFixed(2);
      }
      const price=Number(field('Price').value);
      const profit=Math.round(price*10000)*qty,risk=pair.width*qty-profit;
      if(profit>0&&risk>0)field('Money').textContent=(pricing?pricing+' ↑ 0.05 · ':'')+'Before fees · Max profit '+dollars(profit)+' · Max loss '+dollars(risk)+' · Max ROC '+(100*profit/risk).toFixed(2)+'%';
      const pct=Number(field('Take').value);
      const credit=Math.round(price*100);
      const target=Math.floor(credit*(100-pct)/500)*5;
      if(pct&&credit>0)field('Money').textContent+=target>=5?
        ' · At limit, close ≤ '+(target/100).toFixed(2)+' pts ('+((credit-target)*100/credit).toFixed(1)+'% captured)':
        ' · Target below 0.05. Lower the percentage or use manual exits.';
      if(profit>0&&risk>0)
        field('Costs').textContent=costPreview(pair,credit*100,qty,pct,contractCost(field('Fee').value));
      review.disabled=sending||Boolean(pct&&target<5);
      timer=setTimeout(()=>{invalidate();note('Quotes expired. Fetch again.');},Math.max(0,Math.min(pair.shortTime,pair.longTime)+15000-Date.now()));
    }catch(e){note(e.message.replace('Paper fills require','Use'));}
  }
  for(const key of ['Side','Width','Delta','Strike','Price','Cap','Qty','Take','Stop','Fee'])field(key).oninput=()=>{
    if(key==='Strike')field('Delta').value='';
    if(key==='Price')pricing=null;
    if(['Side','Width','Delta','Strike'].includes(key)){pricing='Mid';field('Price').value='';}
    field('StopRow').hidden=!Number(field('Take').value);
    preview();
  };
  el('liveTicket').ontoggle=()=>{if(!el('liveTicket').open)invalidate();};
  for(const key of ['Natural','Mid'])field(key).onclick=()=>{
    pricing=key;
    preview();
  };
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
      const prev=field('Strike').value;
      preview();
      if(prev!==field('Strike').value&&!pricing){pricing='Mid';preview();}
    }catch{if(v===version)note('Quotes unavailable. Retry fetch.');}
  };
  review.onclick=async()=>{
    if(review.disabled||sending)return;
    let args;
    const costs=field('Costs').textContent;
    try{
      const {short,long}=getPair();
      const amount=key=>{
        const raw=field(key).value;
        if(!/^(?:\d+|\d*\.\d{1,2})$/.test(raw))throw Error('Enter a limit and loss cap with up to two decimals.');
        const n=Math.round(Number(raw)*100);
        if(!Number.isSafeInteger(n)||n<=0)throw Error('Enter positive amounts.');
        return n;
      };
      const take=Number(field('Take').value);
      const exits=take?{take,multiple:Number(field('Stop').value)}:null;
      args={short,long,suffix,quantity:count(),limit:amount('Price'),cap:amount('Cap'),exits};
    }catch(e){note(e.message);return;}
    invalidate();
    const v=version;
    note('Checking account and quotes…');
    try{
      const r=await invoke('review_vertical',args);
      if(v!==version)return;
      if(r.expires<=Date.now())throw 'Refresh expired quotes.';
      const summary='Schwab •••• '+r.suffix+' · DAY · Net credit '+r.price+' pts\nSell to open '+args.quantity+' '+r.short+'\nBuy to open '+args.quantity+' '+r.long+
        '\nAt limit before fees · Max profit '+dollars(args.limit*100*args.quantity)+' · Max loss '+dollars(r.risk);
      const plan=args.exits?'\nLocal after fill · Capture '+args.exits.take+'% · Stop and max debit '+args.exits.multiple/10+'× actual credit (rounded up to nickel). Target rounds down. Requires fresh quotes. Limit may not fill.':'\nManual exits';
      note(summary+(costs?'\n'+costs:'')+plan+(args.quantity>1?'\nPartial entry · Cancel the remainder and wait for confirmation before exits can arm.':'')+'\nQuotes valid until '+new Date(r.expires).toLocaleTimeString()+(r.reason?'\nBlocked · '+r.reason:''));
      if(r.reason)return;
      approved=r;
      confirm.hidden=false;
      field('Prompt').textContent='Type SEND '+suffix+(args.exits?' to authorize the real entry and automatic closing limit.':' to confirm this real entry with manual exits.');
      timer=setTimeout(()=>{invalidate();note('Review expired. Fetch fresh quotes.');},r.expires-Date.now());
    }catch(e){if(v===version)note(typeof e==='string'?e:'Review unavailable.');}
  };
  field('Cancel').onclick=preview;
  input.oninput=()=>{send.disabled=!approved||input.value!=='SEND '+suffix||Date.now()>=approved.expires;};
  send.onclick=async()=>{
    if(sending||!approved||send.disabled||input.value!=='SEND '+suffix||Date.now()>=approved.expires)return;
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
