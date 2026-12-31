'use strict';
function monitorHealth(status,now){
  const h=status.health;
  const text=[status.message,status.rules?.take===100?scheduleText(status.rules.schedule):''].filter(Boolean).join(' · ');
  const age=h?.oldest!=null?now-h.oldest:null;
  const stale=age!==null&&(age>=5000||age<0);
  const unfilled=status.busy||/Exit (unfilled|partially filled)|No fill|Close #.*(REJECTED|EXPIRED|CANCELED)/i.test(text);
  const due=status.rules?.package?scheduleDue({day:status.rules.day,minutes:status.rules.package.minutes},now):
    status.rules?.take===100&&scheduleDue(status.rules.schedule,now);
  const warning=!!(due||h?.error||stale||unfilled||/paused|disconnected|stopped|unconfirmed|unavailable|unknown|check Schwab|unresolved/i.test(text));
  const renewal=h?.error==='Waiting for provider authorization renewal.';
  const title=unfilled?'Exit fill unconfirmed · Check Schwab':
    renewal?'Quote authorization pending · Check position and orders at Schwab':h?.error?'Checks suspended · '+h.error:
    due?'Scheduled exit due · Verify closing order and fills':stale?'Stale quote · Waiting for fresh data':warning?'Check monitoring':h?.last?'Local monitoring':'';
  const details=h?[
    renewal&&Number.isFinite(h.last)&&now>=h.last?Math.floor((now-h.last)/1000)+'s since last good check':'',
    h.source,age!==null&&age>=0?'Oldest quote '+(age/1000).toFixed(1)+'s':'Quote age unavailable',
    h.last?'Last good check '+new Date(h.last).toLocaleTimeString():'Awaiting first good check',
    'Quote request '+h.latency+' ms'
  ].filter(Boolean).join(' · '):'';
  return {warning,text:[title,text,details].filter(Boolean).join(' — ')};
}

(() => {
  const call=(cmd,args)=>window.__TAURI__.core.invoke(cmd,args);
  const receipt=el('liveReceipt'), bar=el('exitBar'), state=el('exitState'), stop=el('disarmLive');
  const pts=n=>(n/100).toFixed(2);
  const node=(tag,text='')=>{const n=document.createElement(tag);n.textContent=text;return n;};
  let snapshot,monitor={},all={},selected;
  function selectedStatus(data){
    if(!all.slots)return all;
    const f=data?.management?.fill;
    const pending=data?.management?.pending?.find(p=>p.id===data.management.tracked);
    return all.slots.find(s=>s.slot===pending?.slot||(f&&s.rules?.id===f.id))??{};
  }
  async function disarm(s){
    try{await call('disarm_live',{index:s.slot,key:s.key??null,claim:s.claim??null});}
    catch{receipt.textContent='Disarm unconfirmed. Check Schwab.';}
    await sync();
  }
  function healthBar(status){
    if(!status.slots)return monitorHealth(status,Date.now());
    state.replaceChildren();
    let warning=false,shown=false;
    for(const s of status.slots){
      const h=monitorHealth(s,Date.now());
      if(!h.text&&!s.armed)continue;
      warning||=h.warning;shown=true;
      const title=s.rules?'#'+s.rules.id:'Monitor '+(s.slot+1);
      const row=node('div',title+' · '+h.text+' ');
      if(s.armed){
        const button=node('button',s.waiting?'Remove pending exits · Keep order':'Disarm #'+s.rules.id);
        button.onclick=()=>{button.disabled=true;disarm(s);};
        row.append(button);
      }
      state.append(row);
    }
    return {warning,text:shown};
  }
  let poll,busy=false,epoch=0,active=false;
  async function sync(){
    const request=++epoch;
    clearTimeout(poll);
    const slow=active?setTimeout(()=>{
      if(request===epoch){
        bar.hidden=false;bar.className='monitorAlarm';state.textContent='Monitor status overdue. Verify your orders at Schwab.';
      }
    },4000):null;
    try{
      const status=await call('monitor_status');
      if(request!==epoch){clearTimeout(slow);return;}
      const closes=(status.slots||[]).filter(s=>/^[1-9]\d*$/.test(s.lastFullClose)&&
        s.lastFullClose!==all.slots?.find(p=>p.slot===s.slot)?.lastFullClose);
      const reload=status.slots?status.slots.some((s,i)=>{
        const prev=all.slots?.[i];
        return prev&&(s.tracking!==prev.tracking||s.busy!==prev.busy||s.waiting!==prev.waiting||
          (s.tracking&&(s.message?.includes('of ')||s.message?.startsWith('Scale-in #'))&&prev.message!==s.message));
      }):(status.tracking&&status.message?.includes('of ')&&monitor.message!==status.message)||(monitor.tracking&&!status.tracking)||(monitor.waiting&&!status.waiting)||(monitor.busy&&!status.busy)||(!monitor.attempted&&status.attempted);
      const before=monitor;
      all=status;monitor=selectedStatus(snapshot);
      const changed=before.key!==monitor.key;
      active=status.armed||status.busy||status.tracking;
      window.liveExitPriority=!!(active||status.waiting);
      window.updateMonitorMark?.(monitor);
      const health=healthBar(status);
      bar.hidden=!health.text;
      bar.className=health.warning?'monitorAlarm':'';
      if(!status.slots)state.textContent=health.text;
      stop.hidden=!!status.slots||!status.armed;
      stop.textContent=status.waiting?'Remove automatic exits · Keep order':'Disarm exits';
      el('exitPanel').hidden=!!(monitor.waiting||monitor.busy||monitor.attempted);
      if(closes.length&&!el('portfolio').hidden&&window.refreshAfterClose)
        window.refreshAfterClose(closes.map(s=>s.lastFullClose));
      else if(reload&&!el('portfolio').hidden)window.loadPortfolio();
      else if(changed&&snapshot)window.manageOrders(snapshot);
    }catch{
      window.liveExitPriority=true;active=true;bar.hidden=false;bar.className='monitorAlarm';state.textContent='Monitor status unavailable. Check Schwab immediately.';
    }
    clearTimeout(slow);
    if(active&&request===epoch)poll=setTimeout(sync,1000);
  }
  stop.onclick=async()=>{
    stop.disabled=true;
    try{await call('disarm_live');}catch{state.textContent='Disarm unconfirmed. Check Schwab.';}
    stop.disabled=false;
    await sync();
  };
  function authorize(box,phrase,title,command,params){
    const owner=snapshot;
    const label=node('label',command==='cancel_live'?'Confirm cancellation of #'+params().order.id:'Confirm real exit rules');
    const input=node('input'),button=node('button',title);
    input.type='checkbox';
    label.append(input);button.disabled=true;
    input.oninput=()=>{button.disabled=!input.checked;};
    button.onclick=async()=>{
      if(el('portfolio').hidden||snapshot!==owner||busy||!input.checked||button.disabled)return;
      const args=params();
      if(!args)return;
      button.disabled=busy=true;
      input.checked=false;
      receipt.textContent='Rechecking with Schwab…';
      try{
        const result=await call(command,{...args,confirmation:phrase});
        receipt.textContent=result||'';
        if(command==='arm_live'||command==='arm_condor')active=true;
      }catch(e){receipt.textContent=typeof e==='string'?e:'Action unconfirmed. Check Schwab before retrying.';}
      finally{
        busy=false;
        await sync();
        if(['cancel_live','replace_live'].includes(command)&&!el('portfolio').hidden)await window.loadPortfolio();
      }
    };
    box.append(label,button);
    return ()=>{input.checked=false;button.disabled=true;};
  }
  function select(box,title,options){
    const label=node('label',title),s=node('select');
    for(const [v,t] of options)s.append(new Option(t,v));
    label.append(s);box.append(label);return s;
  }
  function packageEditor(exits,fill,suffix){
    const previous=monitor.rules?.package,key=monitor.key??null;
    const {kind,day,quantity}=fill,reverse=kind==='RIC',unit=reverse?'credit':'debit';
    const basis=fill.gross/(fill.opened??quantity);
    const box=node('details'),grid=node('div'),summary=node('pre');
    grid.className='ticketGrid';
    box.open=true;
    box.append(node('summary',(key?'Edit':'Set')+' automatic exits · Live '+kind+' · '+quantity+' remaining'),
      node('small','Local checks require this app awake. One DAY limit for all remaining packages. Stop and target use the specified limit. Timed and side exits use the fresh natural price rounded '+(reverse?'down':'up')+' to a nickel within the wing width. Limits may remain unfilled.'),grid,summary);
    exits.append(box);
    function amount(title,value){
      const label=node('label',title+' (pts)'),input=node('input');
      input.type='number';input.min='0.05';input.step='0.05';input.placeholder='Optional';
      input.value=value?pts(value):'';
      label.append(input);grid.append(label);return input;
    }
    const controls={
      Goal:amount('Target '+unit,previous?.target),
      Barrier:amount('Stop '+unit,previous?.stop),
      WingStop:reverse?null:amount('Either side stop',previous?.sideStop),
      Timer:select(grid,'Scheduled exit',[30,20,15,10,0].map(n=>[String(n),exitTime(day,n)]))
    };
    controls.Timer.value=String(previous?.minutes??20);
    function params(){
      try{
        const levels=condorView.livePlan(k=>controls[k],kind,day,fill.width,basis);
        summary.textContent=condorView.liveSummary(kind,day,levels)+'\n'+fill.legs.map((id,i)=>
          (condor.buys(fill,i)?'Sell':'Buy')+' to close '+quantity+' '+id).join('\n')+
          '\nChanges apply only after confirmation. A manual close stops local exits for this position.';
        return {fill,suffix,key,exits:levels};
      }catch(e){summary.textContent=e.message;return null;}
    }
    const phrase=(key?'UPDATE ':'ARM ')+kind+' '+suffix+' '+quantity;
    const reset=authorize(box,phrase,key?'Update real exits':'Arm real exits','arm_condor',params);
    for(const input of Object.values(controls).filter(Boolean))input.oninput=()=>{reset();params();};
    params();
  }
  // Parse only the two exact SPXW instructions rendered by manage.rs. These
  // symbols are for indicative prices only. Never rebuild the broker order.
  function replacementPair(order,opening){
    const legs=order.legs.split(' · ').map(s=>/^(\w+) (\d+) (SPXW  \d{6}[PC]\d{8})$/.exec(s));
    if(legs.length!==2||legs.some(l=>!l))return;
    const short=legs.find(l=>l[1]===(opening?'SELL_TO_OPEN':'BUY_TO_CLOSE'));
    const long=legs.find(l=>l[1]===(opening?'BUY_TO_OPEN':'SELL_TO_CLOSE'));
    if(!short||!long||short[2]!==long[2]||short[3].slice(0,13)!==long[3].slice(0,13))return;
    const qty=Number(short[2]);
    const width=(Number(short[3].slice(13))-Number(long[3].slice(13)))*(short[3][12]==='P'?1:-1)/10;
    if(!Number.isSafeInteger(qty)||qty<1||qty!==Number(order.remaining)||width<=0)return;
    return {short:short[3],long:long[3],qty,width};
  }
  let managementRevision=0;
  function replacementEditor(cancels,data,order,draft){
    const opening=order.kind==='NET_CREDIT',pair=replacementPair(order,opening);
    if(!pair||(!opening&&order.kind!=='NET_DEBIT'))return;
    const {suffix,fundingAccount}=data,{qty,width,short,long}=pair;
    const revision=managementRevision,identity=JSON.stringify(order);
    const original=Math.round(Number(order.price)*100);
    if(!Number.isSafeInteger(original)||original<=0||original>=width)return;
    const restored=draft&&fundingAccount&&draft.account===fundingAccount&&draft.suffix===suffix&&draft.order===identity;
    const edit=node('details'),label=node('label',opening?'New minimum credit (pts)':'New maximum debit (pts)');
    edit.className='replaceEditor';
    const button=text=>{const b=node('button',text);b.type='button';return b;};
    const refresh=button('Refresh & Recheck'),quote=node('p'),amount=node('input');
    const minus10=button('−0.10'),plus10=button('+0.10');
    const minus=button('−0.05'),plus=button('+0.05'),row=node('div'),total=node('strong');
    const prompt=node('p'),review=button('Review replacement'),summary=node('p'),send=button('Confirm real replacement');
    amount.type='number';amount.min='0.05';amount.step='0.05';
    amount.value=restored?draft.price:pts(original);
    amount.id='replacePrice'+order.id;label.htmlFor=amount.id;
    row.className='replaceSteps';row.append(minus10,minus,amount,plus,plus10);
    const elapsed=node('small'),entered=Date.parse(data.orders?.find(o=>o.id===order.id)?.entered);
    function showElapsed(){
      const seconds=Math.floor((Date.now()-entered)/1000);
      elapsed.textContent=Number.isFinite(seconds)&&seconds>=0?'Order age · '+Math.floor(seconds/60)+'m '+seconds%60+'s':'Order age unavailable';
    }
    showElapsed();
    prompt.setAttribute?.('role','status');summary.setAttribute?.('aria-live','polite');
    send.className='replaceConfirm';
    edit.append(node('summary','Replace limit · #'+order.id+' · '+pts(original)+' pts'),
      node('p','Schwab •••• '+suffix+' · '+order.legs+' · DAY. The original may fill first.'),
      refresh,quote,label,row,total,prompt,review,summary,send,elapsed);
    cancels.append(edit);
    let reviewed=null,submitted=false,loading=false,staleTimer,pairTimer,cycle=0;
    const current=()=>revision===managementRevision&&snapshot===data&&!el('portfolio').hidden;
    const eligible=()=>current()&&edit.open&&!busy&&!submitted&&order.editable&&order.status==='WORKING'&&
      data.complete&&data.suffix===suffix&&data.fundingAccount===fundingAccount&&JSON.stringify(order)===identity;
    const limit=()=>{
      const value=Number(amount.value),n=Math.round(value*100);
      return Number.isSafeInteger(n)&&n>0&&n<width&&n%5===0&&Math.abs(value*100-n)<1e-6?n:null;
    };
    function update(){
      const n=limit();
      const expired=opening&&(!data.replacementId||!Number.isSafeInteger(data.replacementExpires)||Date.now()>=data.replacementExpires);
      const valid=!expired&&n!==null&&n!==original;
      if(!valid||reviewed?.limit!==n||reviewed?.id!==data.replacementId)reviewed=null;
      minus10.disabled=submitted||!n||n<=10;
      plus10.disabled=submitted||!n||n+10>=width;
      minus.disabled=submitted||!n||n<=5;
      plus.disabled=submitted||!n||n+5>=width;
      total.textContent=n?(opening?'Minimum credit':'Maximum debit')+' at limit · $'+(n*qty).toFixed(2)+' for '+qty+' spread'+(qty===1?'':'s')+' before fees':'';
      if(n&&n!==original){
        total.textContent+=' · $'+(Math.abs(n-original)*qty).toFixed(2)+(n<original?' less ':' more ')+
          (opening?'credit':'debit')+' than the working limit';
      }
      prompt.textContent=expired?'Opening funds need a fresh check. Use Refresh & Recheck. The original may still fill.':
        !n?'Use 0.05 steps above zero and below the spread width.':n===original?'Choose a different price.':'';
      review.disabled=submitted||!valid||!!reviewed;
      send.hidden=send.disabled=submitted||!reviewed;
      summary.textContent=reviewed?'Schwab •••• '+suffix+' · Replace #'+order.id+' · '+qty+' × '+(opening?'opening credit':'closing debit')+
        ' · '+pts(original)+' → '+pts(n)+' pts · $'+(n*qty).toFixed(2)+' total before fees. Only the DAY limit changes.':'';
      return valid?n:null;
    }
    function reset(){reviewed=null;update();}
    amount.oninput=reset;
    function move(step){
      if(!eligible()||!limit())return;
      const value=limit()+step;
      if(value>0&&value<width){amount.value=pts(value);reset();}
    }
    minus10.onclick=()=>move(-10);plus10.onclick=()=>move(10);
    minus.onclick=()=>move(-5);plus.onclick=()=>move(5);
    function schedulePair(){
      clearTimeout(pairTimer);
      if(current()&&edit.open&&!submitted)pairTimer=setTimeout(showQuote,Math.max(entryCadence(),entryWait()));
    }
    async function showQuote(){
      if(!current()||!edit.open||submitted)return;
      showElapsed();
      if(window.liveExitPriority||document.hidden||entryWait()||loading||busy||refresh.disabled){
        quote.textContent='Reference quote paused';
        schedulePair();return;
      }
      const request=cycle;
      loading=true;
      clearTimeout(staleTimer);
      quote.textContent='Checking spread quotes…';
      try{
        const chain=await schwabDesk.pair(short,long);
        if(!current()||!edit.open||submitted||request!==cycle||document.hidden)return;
        const now=Date.now(),q=paperPair(chain,short,long,now);
        const until=Math.min(q.shortTime,q.longTime)+5000;
        if(until<=now||Math.abs(q.shortTime-q.longTime)>1500||q.credit<0||q.debit<q.credit||q.debit>q.width)throw Error();
        const fmt=n=>(n/10000).toFixed(n%100?3:2);
        quote.textContent='Spread bid '+fmt(q.credit)+' · Mid '+fmt((q.credit+q.debit)/2)+' · Ask '+fmt(q.debit)+' pts · Reference only';
        staleTimer=setTimeout(()=>{quote.textContent='Quote stale · Refresh & Recheck for current prices.';},until-now);
      }catch(error){
        notePairLimit(error);
        if(current()&&request===cycle)quote.textContent='Spread quote unavailable · Schwab will recheck before replacement.';
      }finally{loading=false;schedulePair();}
    }
    edit.ontoggle=()=>{
      cycle++;clearTimeout(pairTimer);clearTimeout(staleTimer);
      quote.textContent='';reset();if(edit.open)return showQuote();
    };
    refresh.onclick=async()=>{
      if(!current()||!edit.open||busy||submitted||refresh.disabled)return;
      reset();
      refresh.disabled=true;
      try{await window.loadPortfolio({replacement:{account:fundingAccount,suffix,order:identity,price:amount.value}});}
      finally{refresh.disabled=false;}
    };
    review.onclick=()=>{
      const n=update();
      if(!eligible()||review.disabled||!n)return;
      reviewed={limit:n,id:data.replacementId,confirmation:'REPLACE '+order.id+' '+pts(n)};
      update();
    };
    send.onclick=async()=>{
      const n=update();
      if(!eligible()||send.disabled||!n||!reviewed)return;
      if(opening&&el('liveTicket').hidden){
        el('riskDisclosure').open=true;
        el('riskSummaryText').focus();
        reset();return;
      }
      const {confirmation,id}=reviewed;
      submitted=busy=amount.disabled=refresh.disabled=true;
      clearTimeout(pairTimer);clearTimeout(staleTimer);quote.textContent='';
      reset();
      receipt.textContent='Rechecking order before replacement…';
      try{receipt.textContent=await call('replace_live',{order,suffix,limit:n,confirmation,replacementId:opening?id:null});}
      catch(e){receipt.textContent=typeof e==='string'?e:'Replacement unconfirmed. Verify at Schwab.';}
      finally{
        busy=false;
        await sync();
        if(!el('portfolio').hidden)await window.loadPortfolio();
      }
    };
    update();
    if(opening&&Number.isSafeInteger(data.replacementExpires)){
      setTimeout(()=>{if(current())update();},Math.max(0,data.replacementExpires-Date.now()));
    }
    if(restored)edit.open=true;
  }
  function reconciliation(panel,data){
    for(const item of data.management.pending??[]){
      if(!item.verifiable||!data.orders?.some(o=>o.id===item.id&&o.status==='CANCELED'&&o.filled===0))continue;
      const verify=node('button','Verify & Reconcile'),box=node('div');
      verify.type='button';
      verify.disabled=!data.complete||data.management.unresolved===true||data.positions.length>0||
        data.orders.some(o=>!['FILLED','CANCELED','REPLACED','REJECTED','EXPIRED'].includes(o.status));
      box.append(node('strong','Canceled entry #'+item.id+' · Schwab •••• '+data.suffix),
        node('p','Recheck both legs and order history when flat. Only a verified zero fill clears this local record. No order will be sent.'),verify);
      panel.append(box);
      const revision=managementRevision;
      verify.onclick=async()=>{
        if(verify.disabled||busy||revision!==managementRevision||snapshot!==data||el('portfolio').hidden)return;
        busy=verify.disabled=true;
        receipt.textContent='Verifying cancellation #'+item.id+' with Schwab…';
        let result;
        try{
          result=await call('verify_cancellation',{index:item.slot,id:item.id,suffix:data.suffix});
        }catch(e){
          result=typeof e==='string'?e:'Verification unavailable. Check Schwab and refresh the account.';
        }finally{busy=false;}
        if(revision!==managementRevision||snapshot!==data||el('portfolio').hidden)return;
        receipt.textContent=result;
        await window.loadPortfolio();
        await sync();
      };
    }
  }
  window.manageOrders=(data,draft)=>{
    managementRevision++;
    const cancels=el('cancelPanel'),exits=el('exitPanel');
    const panel=el('livePositions');
    panel.replaceChildren();panel.hidden=true;
    const fs=data?.management?.fills;
    if(fs?.length){
      const fill=fs.find(f=>f.id===selected)??fs[0];
      selected=fill.id;
      const ids=fill.legs??[fill.short,fill.long];
      const tracked=data.management.pending?.find(p=>p.symbols?.some(id=>ids.includes(id)))?.id;
      data={...data,management:{...data.management,fill,tracked}};
      panel.hidden=false;
      const total=data.positions.every(p=>Number.isFinite(p.pnl))?
        dollars(Math.round(100*data.positions.reduce((s,p)=>s+p.pnl,0))):'—';
      panel.append(node('p',fs.length+' open · Schwab open P&L '+total+' · Select a position to manage its exits.'));
      for(const f of fs){
        const legs=f.legs??[f.short,f.long];
        const button=node('button','#'+f.id+' · '+(f.kind??(f.short[12]==='P'?'Bull put':'Bear call'))+' '+
          legs.map(v=>Number(v.slice(13))/1000).join('/')+' × '+(f.quantity??1)+(f.entries?' · '+f.entries+' entries':''));
        button.disabled=f===fill;
        button.setAttribute?.('aria-pressed',String(button.disabled));
        button.onclick=()=>{selected=f.id;window.manageOrders(data);};
        panel.append(button);
      }
      const add=node('button','Add to position #'+fill.id);
      const armed=all.slots?.some(s=>s.rules?.id===fill.id);
      add.disabled=!!(fill.working||fill.opened||fill.quantity>=30||data.management.unresolved||
        data.management.pending?.length||!data.complete);
      add.onclick=()=>{if(!add.disabled&&snapshot===data)window.addLivePosition?.(fill);};
      panel.append(add,node('small',armed?'Add to position keeps the exit rules. Review the combined size and authorize automatic exits before sending.':
        'Use the order ticket for different legs. Add up to 30 total before any close. Existing exit rules carry over.'));
    }
    snapshot=data;
    monitor=selectedStatus(data);
    exits.hidden=!!(monitor.waiting||monitor.busy||monitor.attempted);
    window.renderPosition?.(data,monitor);
    window.riskActions?.(data,monitor);
    cancels.replaceChildren();exits.replaceChildren();
    const recovery=el('reconcilePanel');
    recovery.replaceChildren();
    if(!data?.management)return;
    if(data.management.unresolved)cancels.append(node('p','Order acknowledgement missing. Further submissions blocked. Check Schwab before refreshing.'));
    reconciliation(recovery,data);
    const {suffix,management:{fill,cancel}}=data;
    for(const order of cancel){
      const box=node('details');
      box.append(node('summary',(order.remaining?'Cancel remaining '+order.remaining+' · #':'Cancel order #')+order.id+' · '+order.legs),
        node('p','Account •••• '+suffix+' · '+order.status+' · '+order.kind+' '+(order.price??'')+
        ' · Remaining '+(order.remaining??'—')+'. A fill can occur before cancellation.'));
      authorize(box,'CANCEL '+order.id,'Request cancellation','cancel_live',()=>({order,suffix}));
      cancels.append(box);
      if((data.management.tracked===order.id||data.management.pending?.some(p=>p.id===order.id))&&order.editable&&order.status==='WORKING'&&data.complete){
        replacementEditor(cancels,data,order,draft);
      }
    }
    if(fill?.working||data.complete===false||data.management.tracked||data.management.unresolved)return;
    if(!fill){
      if(data.positions.length)exits.append(node('small','No supported position confirmed. Manage remaining exposure at Schwab.'));
      return;
    }
    if(monitor.key&&monitor.rules?.id!==fill.id)return;
    if(fill.kind){
      if(!monitor.waiting&&!monitor.attempted&&!monitor.busy&&(!monitor.key||monitor.rules?.package)&&data.complete===true)
        packageEditor(exits,fill,suffix);
      return;
    }
    const qty=fill.quantity??1,opened=fill.opened??qty;
    const basis=fill.gross??fill.credit*opened,gross=basis*qty/opened;
    const box=node('details'),grid=node('div'),summary=node('pre');
    grid.className='ticketGrid';
    box.open=true;
    box.append(node('summary',(monitor.key?'Edit SL / TP':'Set SL / TP')+' · Live · '+fill.short+' / '+fill.long+' · '+qty+' × '+(gross/qty/100).toFixed(basis%opened?4:2)+' avg credit'),
      node('small','Local only · 2s between checks plus request and account verification time while awake. Missing quotes pause triggers. Quitting ends monitoring. One DAY debit limit, no retries. A triggered order may remain unfilled. Verify fills at Schwab.'),grid,summary);
    exits.append(box);
    const take=select(grid,'Premium captured',[[50,'50%'],[25,'25%'],[60,'60%'],[75,'75%'],[100,'100% · timed exit or hold']]);
    window.addCaptureChoices?.(take);
    const mult=select(grid,'Stop debit',[[20,'2× credit'],[15,'1.5× credit'],[30,'3× credit']]);
    const kind=select(grid,'Local stop',[[0,'Limit'],[1,'Buffered Limit']]);
    const label=node('label','Max stop debit (pts)'),cap=node('input');
    cap.type='number';cap.step='0.05';cap.min='0.05';label.append(cap);grid.append(label);
    const time=select(grid,'Scheduled exit',[[30,'3:30 PM ET'],[20,'3:40 PM ET'],[15,'3:45 PM ET'],[10,'3:50 PM ET'],[0,'Hold through expiration']]);
    time.value='20';
    const debitLabel=node('label','Scheduled max debit (pts, optional)'),timeCap=node('input');
    timeCap.type='number';timeCap.step='0.05';timeCap.min='0.05';timeCap.placeholder='Auto';timeCap.autocomplete='off';
    debitLabel.append(timeCap);grid.append(debitLabel);
    const scheduleField=k=>({Schedule:time,ScheduleRow:time.parentElement,TimeCap:timeCap,TimeCapRow:debitLabel})[k];
    const thresholds=()=>[captureDebit(basis*100,opened,Number(take.value))/100,Math.ceil(basis*Number(mult.value)/(50*opened))*5];
    function params(){
      const pct=Number(take.value);
      showSchedule(scheduleField,pct,fill.day);
      let schedule;
      try{schedule=readSchedule(scheduleField,pct,fill.width,fill.day);}
      catch(e){summary.textContent=e.message;return null;}
      const [target,trigger]=thresholds(),n=Math.round(Number(cap.value)*100);
      if((kind.value==='1'?n<=trigger:n!==trigger)||(pct!==100&&target<5)||!Number.isSafeInteger(n)||Math.abs(n-Number(cap.value)*100)>1e-6||n%5||n<trigger||n>=fill.width){
        summary.textContent='Choose a valid target and maximum debit at or above the stop, below width, in 0.05 steps.';
        return null;
      }
      summary.textContent='Buy back short / sell long · '+qty+' spread(s)\n'+(pct===100?scheduleText(schedule)+(schedule.minutes?' · Short ask minus long bid, rounded up to a nickel. Stop has priority.':''):'Target ≤ '+pts(target)+' ('+(100*(1-target*opened/basis)).toFixed(1)+'% captured)')+' · Stop ≥ '+pts(trigger)+' · Loss at trigger '+dollars((trigger*qty-gross)*100)+' gross · Stop limit '+pts(n)+
        '\nAt limits before fees · '+(pct===100?'':'Profit '+dollars((gross-target*qty)*100)+' · ')+'Loss '+dollars((n*qty-gross)*100)+' if filled';
      return {suffix,fill,schedule,key:monitor.key??null,take:Number(take.value),multiple:Number(mult.value),cap:n};
    }
    const reset=authorize(box,(monitor.key?'UPDATE ':'ARM ')+suffix,monitor.key?'Update exits':'Arm real exits','arm_live',params);
    mult.onchange=kind.onchange=()=>{
      cap.readOnly=kind.value!=='1';
      cap.value=pts(thresholds()[1]+(cap.readOnly?0:5));reset();params();
    };
    time.onchange=timeCap.oninput=take.onchange=cap.oninput=()=>{reset();params();};
    if(monitor.key){
      take.value=String(monitor.rules.take);
      if(monitor.rules.take===100){
        time.value=String(monitor.rules.schedule?.minutes??0);
        timeCap.value=scheduledCapInput(monitor.rules.schedule,fill.width);
      }
      mult.value=String(monitor.rules.multiple);
      kind.value=monitor.rules.cap===thresholds()[1]?'0':'1';
      cap.readOnly=kind.value==='0';cap.value=pts(monitor.rules.cap);
      params();
    }else mult.onchange();
  };
  window.syncMonitor=sync;
  window.restoreOrders=async()=>{
    try{await call('restore_orders');await sync();}
    catch{bar.hidden=false;bar.className='monitorAlarm';stop.hidden=true;state.textContent='Live recovery unavailable. Verify orders at Schwab.';}
  };
  if(window.__TAURI__&&typeof document.addEventListener==='function')window.restoreOrders();
})();
