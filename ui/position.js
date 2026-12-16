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
    const gross=fill.gross??fill.credit*quantity;
    panel.hidden=false;
    const header=node('h2','SPXW · '+(short[12]==='P'?'Bull put':'Bear call')+' '+Number(short.slice(13))/1000+' / '+Number(long.slice(13))/1000+' · '+quantity+' × '+(gross/quantity/100).toFixed(gross%quantity?4:2)+' avg credit');
    const stats=node('div');stats.className='markGrid';
    const [pnl,capture,debit]=['Est. gross P&L','Premium captured','Closing debit (pts)'].map(title=>{
      const box=node('div',title),value=node('strong','—');box.append(value);stats.append(box);return value;
    });
    const stamp=node('small','Checking quotes…');
    panel.append(header,stats,stamp);
    if(fill.requested)panel.append(node('small',quantity+' of '+fill.requested+' filled · '+(fill.working?'Cancel remainder to resolve entry. Exits paused.':'Remainder ended.')));
    const locked=fill.working||monitor.busy||monitor.attempted;
    if(locked&&!fill.working)panel.append(node('small','Close pending reconciliation. Check remaining exposure at Schwab.'));
    const form=node('details'),label=node('label','Maximum closing debit (pts)'),price=node('input');
    price.type='number';price.min='0.05';price.step='0.05';label.append(price);
    const use=node('button','Use natural'),summary=node('pre'),prompt=node('label'),code=node('input'),send=node('button','Send real close');
    code.autocomplete='off';code.spellcheck=false;
    form.append(node('summary','Close spread'),node('small','Schwab •••• '+data.suffix+' · '+quantity+' × DAY debit limit. Submission stops local exits. This order may not fill.'),label,use,summary,prompt,code,send);
    if(!locked)panel.append(form);
    let natural=null,until=0,sending=false;
    function validate(){
      const n=Number(price.value),limit=Math.round(n*100);
      const valid=Number.isSafeInteger(limit)&&limit>=5&&limit<width&&limit%5===0&&Math.abs(n*100-limit)<1e-6;
      const phrase='CLOSE '+data.suffix+' '+pts(limit);
      summary.textContent=valid?'Buy to close '+quantity+' '+short+'\nSell to close '+quantity+' '+long+'\nAt limit · Cost '+dollars(limit*quantity*100)+' · Gross P&L '+dollars((gross-limit*quantity)*100):'Enter a maximum debit in 0.05 increments below the width.';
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
        const chain=await call('schwab_snapshot');
        if(request!==generation)return;
        const pair=paperPair(chain,short,long,Date.now());
        if(pair.debit<=0||pair.debit>=pair.width||pair.width!==width*100)throw Error();
        natural=pair.debit/100;
        until=Math.min(pair.shortTime,pair.longTime)+15000;
        pnl.textContent=dollars((gross-natural*quantity)*100);
        capture.textContent=((gross-natural*quantity)*100/gross).toFixed(1)+'%';
        debit.textContent=pts(natural);
        stamp.textContent='Short ask − long bid · Before fees · '+new Date(until-15000).toLocaleTimeString();
        clearTimeout(expiry);
        expiry=setTimeout(stale,Math.max(0,until-Date.now()));
        validate();
      }catch{if(request===generation)stale();}
      if(request===generation)poll=setTimeout(mark,10000);
    }
    price.oninput=()=>{code.value='';validate();};
    code.oninput=validate;
    use.onclick=()=>{if(!use.disabled){price.value=pts(Math.ceil(natural/5)*5);price.oninput();}};
    send.onclick=async()=>{
      const limit=validate();
      if(request!==generation||send.disabled)return;
      const confirmation=code.value;
      sending=true;code.value='';validate();
      const receipt=el('liveReceipt');
      receipt.textContent='Rechecking position and closing limit…';
      try{
        await call('manual_close',{fill,suffix:data.suffix,limit,confirmation,key:monitor.key??null});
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
