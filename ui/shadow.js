'use strict';
function shadowSession(day,now){
  const et=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',weekday:'short'});
  const t=Object.fromEntries(et.formatToParts(now).map(x=>[x.type,x.value]));
  const m=Number(t.hour)*60+Number(t.minute);
  return day===t.year+'-'+t.month+'-'+t.day&&!['Sat','Sun'].includes(t.weekday)&&m>=570&&m<(spxwClose(day.replaceAll('-','').slice(2))??960);
}
// Active Paper strategies share one atomic journal and daily ledger. Only
// disjoint strategies may run independently. Identical legs scale one basis.
function strategyLegs(o){return o.legs??[o.short,o.long];}
function strategyCount(o){return o.entries??(o.filled?1:0);}
function paperExposure(book,date,orders){
  const d=book.day?.date===date?book.day:{trades:0,pnl:0};
  let trades=d.trades,realized=d.pnl,reserve=0,power=0,closed=0;
  for(const o of orders){
    const t=paperTotals(o.phase==="Working"&&paperExpiry(o.date)==="expired"?{...o,qty:o.filled}:o);
    if(o.date===date){trades+=strategyCount(o);realized+=t.realized;}
    reserve+=t.reserve;
    power+=t.realized-t.fees-t.reserve;
    closed+=t.realizedNet;
  }
  if(![trades,realized,reserve,power,closed].every(Number.isSafeInteger)||trades<0||reserve<0)
    throw Error('Cannot verify the Paper portfolio.');
  return {date,trades,realized,reserve,power,closed,pnl:Math.min(0,realized)-reserve};
}
function paperArmed(o){return o.kind?Object.values(o.plan).some(Boolean):!!o.take;}
function paperAddition(o,others){
  if(others.some(p=>p.date!==o.date||['Working','Closing'].includes(p.phase)))
    throw Error('Resolve earlier dates and working orders before another entry.');
  const legs=strategyLegs(o);
  const prior=others.find(p=>p.filled>p.closed&&strategyLegs(p).some(id=>legs.includes(id)));
  if(!prior){
    if(others.length>=5)throw Error('Five positions already tracked. Archive completed simulations.');
    return null;
  }
  if(prior.kind!==o.kind||prior.width!==o.width||!strategyLegs(prior).every((id,i)=>id===legs[i]))
    throw Error('Shared legs require the identical strategy, direction and strikes.');
  if(prior.phase!=='Open'||prior.closed||prior.filled+o.qty>30)
    throw Error('Add before any close, with at most 30 total per position.');
  if(paperArmed(o))throw Error('Use Add to position to inherit exits. Edit the existing position first to change rules.');
  if(paperArmed(prior)){
    for(let n=1;n<=o.qty;n++)projectAddition(o,prior,n);
  }
  const per=o.kind?2*(4*o.fee+Math.ceil(4*o.exchange/10000)+Math.ceil(4*o.regulatory/10000)+Math.ceil(2*o.saleFee/10000)):o.feeReserve;
  const risk=paperTotals(prior).reserve+(o.kind==='RIC'?o.limit:o.width-o.limit)*o.qty+
    (prior.entryFees??prior.filled*2*prior.fee)+Math.ceil(per/2)*prior.filled+per*o.qty;
  if(!Number.isSafeInteger(risk)||risk>o.cap)throw Error('Combined position exceeds per-trade risk including estimated fees.');
  return prior;
}
function paperIncrease(o,prior){
  if(!prior)return o;
  return {...o,...paperRules(prior),pendingStop:prior.pendingStop,scaling:true,qty:prior.filled+o.qty,filled:prior.filled,gross:prior.gross,slip:prior.slip,
    entryFees:prior.entryFees??prior.filled*2*prior.fee,entries:strategyCount(prior),
    addFrom:prior.filled,originalLimit:prior.limit,log:prior.log??[],quoteLog:prior.quoteLog??[],reason:paperArmed(prior)?'Scale-in · Inherited exits':'Scale-in · Manual exits'};
}
function paperRules(o){
  const {take,stop,buffer,stopCap,marketStop,triggerMode,schedule,legacyTarget,nearest,plan}=o;
  return {take,stop,buffer,stopCap,marketStop,triggerMode,schedule,legacyTarget,nearest,plan};
}
function additionBasis(o){return [o.filled,o.gross,strategyCount(o),paperRules(o)];}
function projectAddition(o,prior,n){
  const projected={...prior,filled:prior.filled+n,gross:prior.gross+(o.kind==='RIC'?-1:1)*n*o.limit,
    entries:strategyCount(prior)+1};
  checkInherited(projected);
  return projected;
}
function checkInherited(o){
  if(o.kind){condor.plan(o);return;}
  if(!o.take)return;
  const {target,stop}=shadowLevels(o);
  const limit=o.stopCap??stop+(o.buffer??0);
  if(!Number.isSafeInteger(stop)||stop>=o.width||(!o.marketStop&&(limit%500||limit<stop||limit>=o.width))||
     (target!==null&&target<500))throw Error('Combined fills would invalidate the existing stop or target. Review the plan first.');
}
function finishAddition(o){
  if(o.addFrom!=null)o.limit=o.originalLimit;
  o.qty=o.filled;
  delete o.addFrom;delete o.originalLimit;delete o.scaling;
}
function countAddition(o){
  if(o.addFrom!=null&&o.filled>o.addFrom){o.entries++;delete o.addFrom;delete o.originalLimit;}
  if(o.scaling&&o.phase!=='Working')finishAddition(o);
}

// Evaluate exits on existing exposure before consuming any displayed entry size.
// A trigger cancels the unfilled add. Its close still needs a newer quote.
function portfolioTick(o,p,now){
  const tick=o.kind?condor.tick:shadowTick;
  if(!o.scaling||o.phase!=='Working'||!paperArmed(o)){
    tick(o,p,now);countAddition(o);return;
  }
  const existing={...o,phase:'Open',ready:0};
  tick(existing,p,now);
  if(existing.phase==='Closing'){
    Object.assign(o,existing);finishAddition(o);return;
  }
  // Simulate the entry independently, then apply the inherited rules to its actual basis.
  const added={...o,take:0,plan:o.kind?{minutes:0,stop:null,target:null,sideStop:null}:undefined};
  tick(added,p,now);
  if(added.filled===o.filled){
    o.pendingStop=existing.pendingStop;
    o.st=existing.st;o.lt=existing.lt;o.times=existing.times;
    if(added.phase!=='Working'){
      o.phase='Open';o.reason=added.reason;finishAddition(o);
    }
    return;
  }
  Object.assign(added,paperRules(o));

  try{checkInherited(added);}catch(e){
    o.phase='Open';finishAddition(o);
    o.reason='Add canceled before simulated fill · '+e.message;
    return;
  }
  // Only a changed basis gets a second evaluation. Do not count this quote twice
  // toward a confirmed stop, or let the probe fill a closing order.
  const after={...added,phase:'Open',st:o.st,lt:o.lt,times:o.times};
  delete after.pendingStop;
  tick(after,p,now);
  if(after.phase==='Closing')Object.assign(o,after);
  else Object.assign(o,added,{pendingStop:after.pendingStop});
  countAddition(o);
}

(() => {
  const field=k=>el('sh'+k), number=k=>Number(field(k).value);
  let lastGood='',lastRequest='';
  function alarm(message=''){
    field('Alert').hidden=!message;
    field('Alert').textContent=message?'Paper · '+message+(lastGood&&!message.startsWith('Exit not fully filled')?' · Last good check '+lastGood:'')+(message.startsWith('Exit not fully filled')?'':lastRequest):'';
  }
  const key=schwabDesk.storage.paper,pts=v=>(v/10000).toFixed(4).replace(/00$/,'');
  const status=v=>field('Status').textContent=v;
  let book,raw,chain,draft,poll,expiry,version=0,visible=false;
  // Payoff geometry and display text only. Never a quote, draft or journal record.
  let lastChart=null;
  const previewFields=['Profit','Loss','Estimate','Return','Maximum','EstimateNote'];
  const ageLimit=o=>o?.kind?condor.paperAge(o.kind):5000;
  function previewText(summary){
    return {price:field('Price').value,summary,
      ...Object.fromEntries(previewFields.map(k=>[k,field(k).textContent]))};
  }
  function clearVisual(){
    if(!lastChart?.vertical)window.spreadVisual?.(field);
  }
  function referenceView(reference){
    const note=field('PreviewNote');
    const show=!!reference;
    field('Ticket').toggleAttribute?.('data-reference',show);
    field('Summary').toggleAttribute?.('data-reference',show);
    note.hidden=!!book.order||(!show&&field('Side').value!=='IC');
    note.textContent=show?'Last valid preview · '+lastChart.time+' · For reference only. Entry disabled.':
      'Paper IC · Quotes under 8s, gap up to 5s. Live requires under 5s and a gap of 1.5s or less.';
    if(!show)return;
    for(const k of previewFields)field(k).textContent=reference[k];
    if(field('Price').readOnly){
      field('Price').value=reference.price;
      field('Premium').textContent='Last credit (reference)';
    }
  }
  let locked=false;
  const refresh=entryRefresh(field,()=>visible&&book&&!book.order,(auto,shared)=>{
    // While other positions need the chain, attach automatic previews to their
    // current request. Explicit Fetch still works independently.
    if(auto&&!shared&&others().some(livePaper))return;
    return fetchQuotes(false,auto);
  });
  const four=()=>['IC','RIC'].includes(field('Side').value);
  const active=()=>['Working','Open','Closing'].includes(book?.order?.phase);
  const settings=['Cap','Execution','Buffer','DayLoss','DayTrades','Funds','Fee','Batch','Delay','Impact','Exchange','Regulatory','SaleFee','Waive'];
  const defaultsKey=schwabDesk.storage.defaults;
  const preferences=[...settings,'Side','Width','Delta','Qty','Pricing','Take','Stop','Trigger'];
  const message=text=>field('DefaultsNote').textContent=text;
  const exitField=k=>field('Exit'+k);
  function readStop(key){
    const value=field(key).value;
    if(value==='custom')return paperMultiple(field(key+'Custom').value);
    if(!paperPresets.includes(Number(value)))throw Error('Choose a Paper stop multiple.');
    return Number(value);
  }
  function setStop(key,value){
    const n=paperMultiple(value), custom=!paperPresets.includes(n);
    field(key).value=custom?'custom':String(n);
    field(key+'Custom').value=custom?String(n):'';
    field(key+'CustomRow').hidden=!custom;
  }
  function lossPreview(o,trigger,limit){
    const at=price=>{
      const loss=paperStopLoss(o,price);
      return dollars(loss.net)+' net ('+dollars(loss.gross)+' gross)';
    };
    return 'Estimated loss on '+(o.filled-o.closed)+' open spreads at trigger '+at(trigger)+
      (limit!=null&&limit!==trigger?' · At limit '+at(limit):'')+' · Fills not guaranteed.';
  }
  function checkCapture(key){
    const value=number(key);
    if(field(key).value===''||!Number.isInteger(value)||value<0||value>100)
      throw Error('Capture must be a whole number from 0 to 100. Use 0 for manual exits or 100 for a timed exit or hold with the stop active.');
  }
  const others=()=>book?.others??[];
  const allOrders=()=>[book?.order,...others()].filter(Boolean);
  const livePaper=o=>['Working','Open','Closing'].includes(o.phase);
  const name=o=>(o.kind??(o.short[12]==='P'?'Bull put':'Bear call'))+' '+
    strategyLegs(o).map(s=>Number(s.slice(13))/1000).join('/');
  const exposure=date=>paperExposure(book,date,others());
  const buyingPower=date=>funds()+(book.net??0)+exposure(date).power;
  let backgroundPoll,backgroundEpoch=0;
  const marks=new Map();
  const markKey=o=>strategyLegs(o).join('|');
  function mark(o,p){
    if(!p||!livePaper(o))marks.delete(markKey(o));
    else marks.set(markKey(o),{time:Math.min(p.shortTime,p.longTime),value:o.kind?condor.sign(o)*p.exit:p.debit});
  }
  function marked(o){
    const q=marks.get(markKey(o));
    return paperTotals(o,q&&Date.now()>=q.time&&Date.now()-q.time<ageLimit(o)?q.value:null);
  }
  function positions(){
    const box=field('Positions'),list=allOrders();
    if(!box?.replaceChildren||typeof document==='undefined')return;
    box.replaceChildren();box.hidden=!list.length;
    const button=(label,fn,disabled=false,position=false)=>{
      const b=document.createElement('button');b.type='button';b.textContent=label;
      if(position)b.setAttribute?.('aria-pressed',String(disabled));
      b.disabled=disabled;b.onclick=()=>run(fn);box.append(b);
    };
    for(const o of list){
      const t=marked(o);
      button(name(o)+' × '+(o.filled-o.closed)+' · '+o.phase+
        (t.net==null?' · —':' · '+dollars(t.net))+(strategyCount(o)>1?' · '+strategyCount(o)+' entries':''),
        ()=>choose(o),book.order===o,true);
    }
    if(book.order?.phase==='Open'&&!paperExpiry(book.order.date)){
      button('New position',()=>choose(null),list.length>=5);
      button('Add to position',()=>choose(null,book.order),!!book.order.closed||book.order.filled>=30);
      if(paperArmed(book.order)){
        const note=document.createElement('small');
        note.textContent='Add to position keeps your exits and adjusts the closing size with each fill.';
        box.append(note);
      }
    }

  }
  function choose(target,add){
    const list=allOrders();
    if(target&&!list.includes(target))return;
    const parked=list.filter(o=>o!==target);
    if(!target&&parked.some(o=>o.phase==='Working'||o.phase==='Closing'))throw Error('Resolve working orders first.');
    persist({...book,order:target,others:parked});
    version++;clearTimeout(poll);clearTimeout(expiry);clearTimeout(closeRetry);checkingClose=null;
    lastChart=null;draft=chain=null;editing=locked=false;lastGood=lastRequest='';
    for(const k of ['Limit','Debit','Level','Price','Strike','Put','Call'])field(k).value='';
    field('CloseQty').max='';
    if(typeof condorView!=='undefined')condorView.editor(field,null,null);
    if(!target){
      field('Qty').value='1';
      field('LinkBudget').checked=false;
      if(add){
        field('Side').value=add.kind??add.short[12];field('Take').value='0';
        field('Timer').value='0';
        for(const k of ['Goal','Barrier','WingStop'])field(k).value='';
        if(add.kind){
          const [a,b,c,d]=add.strikes;
          field('Rule').value='manual';field('Put').value=String(b);field('Call').value=String(c);
          field('PW').value=String(b-a);field('CW').value=String(d-c);
        }else{
          field('Delta').value='';field('Strike').value=String(Number(add.short.slice(13))/1000);
          field('Width').value=String(add.width/10000);
        }
      }
      setEntryMode(field);
    }
    refresh.reset();riskView(field,null);window.spreadVisual?.(field);render();
    startBackground();
    if(!target&&field('Auto').checked&&others().some(livePaper))return;
    if(!target||active())fetchQuotes();
    else status('Select Archive simulation to move this result to history.');
  }
  function startBackground(){
    clearTimeout(backgroundPoll);
    const token=++backgroundEpoch;
    field('Checks').hidden=true;
    if(!others().some(livePaper))return;
    backgroundPoll=setTimeout(()=>background(token),0);
  }
  // A single shared snapshot services unselected strategies. Each strategy
  // still independently checks freshness, skew, fill size and newer ticks.
  async function background(token){
    if(token!==backgroundEpoch||!book)return;
    const started=Date.now(),warnings=[];
    let delay=5000;
    try{
      const open=others().filter(livePaper);
      if(!open.length)return;
      const expired=paperExpiry(open[0].date);
      let data;
      if(expired){
        delay=300000;
        if(expired!=='expired')throw Error('Session calendar unavailable.');
        if(!open.some(o=>o.filled>o.closed))return;
        data=await window.__TAURI__.core.invoke('paper_spx_close',{date:open[0].date});
        if(data?.date!==open[0].date||!Number.isSafeInteger(data?.hundredths)||data.hundredths<1||data.hundredths>9999999)
          throw Error('Official SPX close pending.');
      }else{
        const preview=visible&&!book.order&&field('Auto').checked;
        const task=requestEntryChain(!preview&&open.length===1&&open[0].kind?open[0].strikes:null);
        if(preview)refresh.run(true,true);
        data=await task;
        if(Date.now()-started>=4000)throw Error('Background quotes timed out.');
      }
      if(token!==backgroundEpoch||!book)return;
      const updated=others().map(old=>{
        if(!livePaper(old))return old;
        const o={...old};
        try{
          if(o.date!==open[0].date)throw Error('Different expiration.');
          if(expired){
            if(o.filled>o.closed){
              if(o.kind)condor.settle(o,data.hundredths,Date.now());
              else settlePaper(o,data.hundredths,Date.now());
              o.reason+=' · Cboe daily SPX close';
            }else o.phase=o.filled?'Closed':'Canceled';
            mark(o,null);
          }else{
            const p=pair(o,data,true);
            portfolioTick(o,p,Date.now());mark(o,p);
            if(o.phase==='Closing')warnings.push(name(o)+' · Exit unfilled');
          }
          return o;
        }catch(e){
          warnings.push(name(old)+' · '+e.message);mark(old,null);
          const unchanged={...old};delete unchanged.pendingStop;return unchanged;
        }
      });
      persist({...book,others:updated});
    }catch(e){
      if(token!==backgroundEpoch||!book)return;
      for(const o of others()){mark(o,null);delete o.pendingStop;}
      warnings.push((e?.message||quoteFailure(e))+' Retrying. Check each position.');
    }finally{
      if(token===backgroundEpoch&&book){
        const alert=field('Checks');
        alert.hidden=false;alert.className=warnings.length?'monitorAlarm':'';
        alert.textContent=warnings.join(' · ')||'Other positions checked at '+new Date(Date.now()).toLocaleTimeString();
        if(others().some(livePaper))backgroundPoll=setTimeout(()=>background(token),Math.max(delay,Math.min(60000,entryWait())));
        positions();balances();
      }
    }
  }
  function balances(){
    const date=today(),list=allOrders(),x=paperExposure(book,date,list);
    let cash;
    try{cash=funds()+(book.net??0);}catch{}
    const totals=list.map(marked);
    field('Equity').textContent=cash==null||totals.some(t=>t.net==null)?'—':dollars(cash+totals.reduce((v,t)=>v+t.net,0));
    field('Power').textContent=cash==null?'—':dollars(cash+x.power);
    field('Net').textContent=dollars((book.net??0)+x.closed);
    const limit=Number(field('DayTrades').value),used=x.trades,counter=field('Entries');
    const configured=Number.isInteger(limit)&&limit>0&&limit<=10000;
    counter.textContent=used+(configured?' / '+limit:' used');
    counter.className=configured&&used>=limit?'loss':'';
    showBudget(date,x);
  }
  function syncBudget(){
    const linked=field('LinkBudget').checked;
    field('LossRow').hidden=linked;
    if(linked&&!book.order)field('DayLoss').value=field('Cap').value;
    field('BudgetHint').textContent=linked?
      'Daily budget matches the per-trade cap. Realized losses before fees reduce the amount left.':
      'Each order must fit both the per-trade cap and the remaining daily budget.';
  }
  function showBudget(date,x){
    const label=field('BudgetStatus'),bar=field('BudgetBar');
    bar.hidden=true;
    label.className=bar.className='';
    const archived=x.realized,realized=0;
    if(!Number.isSafeInteger(archived)||!Number.isSafeInteger(realized)){
      label.textContent='Budget unavailable';
      return;
    }
    let total;
    try{total=rate('DayLoss',100,10000000000);}catch{}
    const {used,remaining}=paperLossBudget(total||0,archived+realized);
    field('OpenRisk').textContent=x.reserve?dollars(x.reserve)+' reserved for open and pending positions · '+
      dollars(Math.max(0,remaining-x.reserve))+' available for new risk':'';
    if(!total){
      label.textContent=dollars(used)+' used · Set a daily budget in Risk Settings';
      return;
    }
    label.textContent=dollars(used)+' used of '+dollars(total)+' · '+dollars(remaining)+' remaining';
    if(!remaining)label.className=bar.className='loss';
    bar.max=total;
    bar.value=Math.min(total,used);
    bar.hidden=false;
  }
  function restoreDefaults(){
    field('Schedule').value='20';field('TimeCap').value='';
    try{loadPreferences();}
    finally{syncStartingFunds();}
  }
  function syncStartingFunds(){
    const input=field('Funds');
    input.readOnly=book.startingFunds!=null;
    input.title=input.readOnly?'Change the starting balance under Paper history → Reset Paper Account.':'';
    if(input.readOnly)input.value=(book.startingFunds/100).toFixed(2);
  }
  function loadPreferences(){
    try{
      const text=localStorage.getItem(defaultsKey);
      if(!text){
        if(!field('DayLoss').value&&field('LinkBudget').defaultChecked)field('LinkBudget').checked=true;
        else if(field('DayLoss').value)field('LinkBudget').checked=false;
        return;
      }
      const saved=JSON.parse(text);
      if(saved.values&&!['Mid','Confirmed','Natural'].includes(saved.values.Trigger))saved.values.Trigger='Mid';
      if(!saved.values||typeof saved.linked!=='boolean'||typeof saved.auto!=='boolean'||
        !preferences.every(k=>typeof saved.values[k]==='string'))throw Error();
      if(saved.values.Take==='100')field('Schedule').value=saved.schedule??'0';
      setStop('Stop',saved.values.Stop);
      for(const k of preferences)if(k!=='Stop')field(k).value=saved.values[k];
      field('Auto').checked=saved.auto;
      field('LinkBudget').checked=saved.linked;
      field('Strike').value='';
      setEntryMode(field);
      message('Paper defaults loaded.');
    }catch{message('Could not load Paper defaults. Check settings before entry.');}
  }
  field('SaveDefaults').onclick=()=>{
    if(!visible||!book||book.order)return;
    if(four()){message('Condor tickets are session only. Save defaults from a vertical.');return;}
    syncBudget();
    try{checkCapture('Take');readStop('Stop');}catch(e){message(e.message);return;}
    try{
      if(rate('Cap',100,10000000000)<=0||
         (rate('DayLoss',100,10000000000)<=0||rate('DayTrades',1,10000)<=0))
        throw Error();
      for(const k of preferences){
        const input=field(k);
        if(input.checkValidity&&!input.checkValidity()||input.value===''&&!['Delta','Funds'].includes(k)&&
           !(input.closest?.('[hidden]')))throw Error();
      }
    }catch{message('Check the risk limits, entries per day and ticket fields before saving.');return;}
    try{
      const values=Object.fromEntries(preferences.map(k=>[k,field(k).value]));
      values.Stop=String(readStop('Stop'));
      localStorage.setItem(defaultsKey,JSON.stringify({values,schedule:field('Schedule').value,linked:!!field('LinkBudget').checked,auto:!!field('Auto').checked}));
      message('Paper defaults saved on this device. Manual strikes and prices are excluded.');
    }catch{message('Could not save Paper defaults on this device.');}
  };
  const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'}).format(new Date(Date.now()));
  function rate(name,scale=1,max=1000000){
    const n=number(name)*scale;
    if(!Number.isFinite(n)||n<0||n>max||Math.abs(n-Math.round(n))>1e-6)
      throw Error('Check paper funds, latency, fees and slippage.');
    return Math.round(n);
  }
  function funds(){return field('Funds').value===''?10000000:rate('Funds',100,100000000000);}
  function persist(state){
    if(localStorage.getItem(key)!==raw)throw Error('Paper journal changed. Reopen this tab.');
    const next=JSON.stringify(state);
    localStorage.setItem(key,next);
    raw=next;book=state;
  }
  function save(order,history=book.history,net=book.net??0,day=book.day){
    persist({...book,order,history,net,day,
      settings:Object.fromEntries(settings.map(k=>[k,field(k).value]))});
  }
  function canReset(){
    const o=book?.order;
    return visible&&!!book&&!others().length&&(!o||(['Closed','Canceled'].includes(o.phase)&&o.filled===o.closed));
  }
  function resetControls(){
    const blocked=!canReset();
    if(!blocked&&field('ResetAccount').disabled)field('ResetNote').textContent='';
    field('ResetAccount').disabled=blocked;
    if(blocked){
      field('ResetPanel').hidden=true;
      field('ResetNote').textContent=book?'Finish Paper orders and close all Paper positions first.':'Paper journal unavailable.';
    }
    field('ResetAccount').hidden=!field('ResetPanel').hidden;
  }
  function showArchives(){
    const past=book.archives??[];
    field('PastAccounts').hidden=!past.length;
    field('PastHistory').textContent=past.join('\n\n────────────\n\n');
  }
  function cancelReset(){
    field('ResetPanel').hidden=true;
    field('ResetNote').textContent='';
    resetControls();
  }
  field('CancelReset').onclick=cancelReset;
  field('HistoryPanel').ontoggle=()=>{if(!field('HistoryPanel').open)cancelReset();};
  field('ResetAccount').onclick=()=>{
    if(!canReset())return;
    field('NewBalance').value=field('Funds').value||'100000';
    field('ResetPanel').hidden=false;
    field('ResetNote').textContent='';
    resetControls();
    field('NewBalance').focus?.();
  };
  field('ConfirmReset').onclick=()=>{
    if(field('ResetPanel').hidden||!canReset())return;
    const note=field('ResetNote'),value=field('NewBalance').value.trim();
    const amount=Math.round(Number(value)*100);
    if(!/^(?:[0-9]+(?:\.[0-9]{1,2})?|\.[0-9]{1,2})$/.test(value)||amount<1||amount>100000000000){
      note.textContent='Enter $0.01 to $1,000,000,000.00 with up to two decimal places.';
      return;
    }
    const o=book.order;
    try{
      const net=(book.net??0)+(o?paperTotals(o).realizedNet:0);
      const history=o?[describe(o),...book.history]:book.history;
      const archives=book.archives??[];
      const summary='Reset '+new Date().toLocaleString('en-US',{timeZone:'America/New_York'})+' ET · Closed net P&L '+dollars(net);
      const previous=history.length||net||book.day?[summary+'\n\n'+history.join('\n\n'),...archives]:archives;
      // Store the archive and new account together. A failed write leaves both untouched.
      persist({...book,order:null,net:0,history:[],day:null,archives:previous,startingFunds:amount,
        settings:{...book.settings,Funds:(amount/100).toFixed(2)}});
    }catch{
      note.textContent='Reset failed. Check storage and reopen Paper to reload the journal.';
      return;
    }
    version++;clearTimeout(poll);clearTimeout(expiry);lastChart=null;chain=draft=null;locked=false;
    if(o)restoreDefaults();else syncStartingFunds();
    cancelReset();showArchives();
    window.spreadVisual?.(field);riskView(field,null);render();refresh.reset();
    message('');status('Fetch fresh quotes to review a new Paper order.');
    note.textContent='Paper account reset to '+dollars(amount)+'.';
  };
  function pair(o,data=chain,strict=!!book.order){
    if(o.kind)return condor.paperQuote(o,data,Date.now());
    if(!data||data.date!==o.date||!shadowSession(o.date,Date.now()))throw Error('Use fresh same-day quotes during the regular session.');
    const p=(strict?paperPair:paperPreviewPair)(data,o.short,o.long,Date.now());
    if(strict&&(Date.now()-Math.min(p.shortTime,p.longTime)>=5000||Math.abs(p.shortTime-p.longTime)>1500))
      throw Error('Stale or unsynchronized quotes.');
    const short=data.quotes.find(q=>q.symbol===o.short),long=data.quotes.find(q=>q.symbol===o.long);
    const size=(a,b)=>[a,b].filter(Number.isSafeInteger).reduce((n,v)=>Math.min(n,v),Infinity);
    const entry=size(short.bidSize,long.askSize),close=size(short.askSize,long.bidSize);
    const cents=v=>Math.round(v*100)*100;
    return {...p,shortBid:cents(short.bid),shortAsk:cents(short.ask),longBid:cents(long.bid),longAsk:cents(long.ask),
      entrySize:isFinite(entry)?entry:null,closeSize:isFinite(close)?close:null};
  }
  function modeLabel(o){
    return {Mid:'Midpoint',Natural:'Natural debit',Confirmed:'Confirmed midpoint'}[paperTriggerMode(o)];
  }
  function stopDistance(o,p,stop){
    const price=paperStopMark(o,p),gap=stop-price;
    return modeLabel(o)+' '+pts(price)+' · '+(gap>0?pts(gap)+' pts to stop':gap===0?'At stop':pts(-gap)+' pts above stop')+
      (o.pendingStop?' · 1 of 2 checks met':'');
  }
  function quoteLines(o){
    const time=ms=>new Date(ms).toLocaleTimeString('en-US',{timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3});
    return (o.quoteLog??[]).map(q=>time(q.time)+' ET · '+q.kind+
      (q.quantity?' × '+q.quantity:q.kind==='Scheduled trigger'?' · Debit limit':q.kind==='Target trigger'?' · Natural debit':' · '+modeLabel({triggerMode:q.mode}))+' @ '+pts(q.price)+' · Mid '+pts(q.mid)+' · Natural debit '+pts(q.debit)+
      '\nShort '+pts(q.shortBid)+' / '+pts(q.shortAsk)+' ('+time(q.shortTime)+') · Long '+pts(q.longBid)+' / '+pts(q.longAsk)+' ('+time(q.longTime)+')');
  }
  function triggerText(o){
    const event=o.exitEvent;
    if(!event)return '';
    const time=new Date(event.time).toLocaleTimeString('en-US',{timeZone:'America/New_York'});
    return event.kind+' triggered '+(event.atEntry?'on final entry fill':'at '+time+' ET')+
      ' · '+(event.kind==='Stop'?modeLabel(o):'Natural debit')+' '+pts(event.price??event.debit)+(event.kind==='Stop'?' ≥ ':' ≤ ')+pts(event.level)+
      (event.kind==='Stop'&&paperTriggerMode(o)!=='Natural'?' · Natural debit '+pts(event.debit):'')+
      (event.atEntry?' · '+time+' ET':'');
  }
  function positionCard(o,p,t,ended){
    const box=field('Position');
    box.hidden=!o;
    field('Summary').hidden=!!o;
    field('Intro').hidden=!!o;
    if(!o||!box.replaceChildren)return;
    const open=o.filled-o.closed,avg=o.filled?o.gross/o.filled:0;
    const put=!o.kind&&o.short[12]==='P',strike=id=>Number(id.slice(13))/1000;
    const add=(parent,tag,text,cls='')=>{
      const node=document.createElement(tag);
      node.className=cls;node.textContent=text;parent.append(node);return node;
    };
    const expanded=box.querySelector('details')?.open;
    box.replaceChildren();
    if(o.kind){
      condorView.card(box,o,p,t,ended,add);
      box.querySelector('details').open=!!expanded;
      return;
    }
    const heading=add(box,'div','','posHeading');
    add(heading,'strong','SPXW · '+(put?'Bull put ':'Bear call ')+strike(o.short)+' / '+strike(o.long));
    const state=ended?(open?'Expired · '+open+' awaiting settlement':'Expired · No fills remaining'):o.phase+' · '+open+' open';
    add(heading,'span',state+' · '+o.closed+' closed','posState');
    add(heading,'small','Short '+strike(o.short)+' · Long '+strike(o.long));
    const closing=!ended&&o.phase==='Closing',working=!ended&&o.phase==='Working';
    if((closing||working)&&o.take===100)add(box,'div',scheduleText(o.schedule),'posOrder');
    if(closing||working){
      const filled=closing?o.closed-(o.closeStart??0):o.filled;
      const total=closing?(o.closeTo??o.filled)-(o.closeStart??0):o.qty;
      const label=closing?(o.reason||'Exit')+' · '+(o.closeMarket?'Market':'Debit limit '+pts(o.maxDebit)):
        'Entry · '+(o.market?'Market':'Minimum credit '+pts(o.limit));
      add(box,'div',label+' · '+filled+' of '+total+' filled · '+(total-filled)+' remaining','posOrder');
      const bar=add(box,'progress','');
      bar.max=total;bar.value=filled;bar.setAttribute('aria-label',closing?'Exit fills':'Entry fills');
    }
    if(ended&&['Working','Closing'].includes(o.phase))add(box,'div','DAY expired · No further fills','posWarning');
    if(o.reason==='Scheduled'&&closing)add(box,'div','Scheduled closing limit · '+pts(o.maxDebit)+' pts','posOrder');
    else if(o.exitEvent)add(box,'div',triggerText(o),o.exitEvent.kind==='Stop'?'posWarning':'posState');
    else if(closing&&['Stop','Target'].includes(o.reason))add(box,'div','Original trigger quote unavailable for this earlier order.');
    if(!ended&&!closing&&o.reason)add(box,'div',o.reason);
    if(working)add(box,'div',o.scaling?(o.take?'Monitoring filled quantity. An exit cancels the remainder.':'Manual exits'):'Automatic exits wait for entry completion or cancellation of the remainder.');
    if(o.filled){
      const grid=add(box,'div','','posGrid');
      const metric=(title,value,sign=0)=>{
        const cell=add(grid,'div','');
        add(cell,'small',title);
        add(cell,'strong',value,sign<0?'posLoss':sign>0?'posGain':'');
      };
      const money=n=>n==null?'—':dollars(n);
      metric('Trade net P&L',money(t.net),t.net);
      metric('Realized net',money(t.realizedNet),t.realizedNet);
      metric('Open after entry fees',open?money(t.unrealizedNet):'—',t.unrealizedNet);
      const debit=open?p?.debit:o.paid/o.filled;
      metric('Premium captured',debit!=null&&avg?((1-debit/avg)*100).toFixed(1)+'%':'—',open?t.unrealized:t.realized);
      metric('Avg entry credit',pts(avg));
      metric('Current closing debit',open&&p?pts(p.debit):'—');
      metric(o.reason?.startsWith('Cash settlement')?'Avg exit / settlement debit':'Avg exit fill',o.closed?pts(o.paid/o.closed):'—');
      metric('Fees incurred',money(t.fees));
      if(!ended&&(o.phase==='Open'||o.scaling&&o.phase==='Working')&&o.take){
        const {target,stop}=shadowLevels(o);
        add(box,'div',(target===null?scheduleText(o.schedule):'Target ≤ '+pts(target)+' ('+(100*(1-target/avg)).toFixed(1)+'%)')+' · Stop ≥ '+pts(stop)+
          ' · '+(o.marketStop?'Market exit':'Stop limit '+pts(o.stopCap??(stop+(o.buffer??0)))),'posOrder');
        add(box,'small',lossPreview(o,stop,o.marketStop?null:o.stopCap??(stop+(o.buffer??0))));
        add(box,'div',p?stopDistance(o,p,stop):modeLabel(o)+' · Awaiting fresh quotes',p&&stop-paperStopMark(o,p)<=500?'posWarning':'posState');
      }else if(!ended&&o.phase==='Open'&&!o.take)add(box,'div','Manual exits only','posWarning');
      if(open&&!ended)add(box,'small',p?'Closing debit '+pts(p.shortAsk)+' − '+pts(p.shortAsk-p.debit)+' = '+pts(p.debit)+' pts · A 0.05 pt rise cuts open P&L by '+dollars(500*open)+'. Exit fees excluded.':'Waiting for fresh quotes on both legs.');
    }
    const details=add(box,'details','');
    add(details,'summary','Contracts and execution details');
    add(details,'div',o.date+' · Sell '+o.short+' · Buy '+o.long);
    add(details,'div',o.filled+' of '+o.qty+' entered · '+(o.market?'Market':'Min credit '+pts(o.limit))+' · '+(o.liquidity||'Awaiting fill'));
    add(details,'div','Remaining basis '+dollars(t.basis)+' · Slippage '+dollars(o.slip)+' · Realized gross '+dollars(t.realized));
    if(o.quoteLog?.length){
      add(details,'strong','Leg quotes · bid / ask · ET');
      for(const line of quoteLines(o))add(details,'pre',line);
    }
    details.open=!!expanded;
  }
  function describe(o,p){
    if(o.kind)return condorView.history(o);
    const n=o.filled-o.closed,avg=o.filled?o.gross/o.filled:0;
    const t=paperTotals(o,p?.debit);
    const lines=[o.date+' · '+o.phase+' · '+o.short+' / '+o.long,
      o.filled+' of '+o.qty+' filled · '+(o.market?'Market':'Min credit '+pts(o.limit))+
      ' · '+n+' open · '+o.closed+' closed'];
    if(o.phase==='Working')lines.push((o.qty-o.filled)+' remaining to open');
    if(o.phase==='Closing')lines.push(((o.closeTo??o.filled)-o.closed)+' remaining to close');
    if(o.liquidity)lines.push(o.liquidity);
    if(o.filled){
      lines.push('Avg credit '+pts(avg)+' · Remaining basis '+dollars(t.basis)+
        ' · Est. fees '+dollars(t.fees)+' · Slippage '+dollars(o.slip));
      lines.push('Realized gross '+dollars(t.realized)+' · Realized net '+dollars(t.realizedNet));
      if(n)lines.push('Open gross P&L '+(p?dollars(t.unrealized)+' · Debit '+pts(p.debit)+
        ' · Captured '+((1-p.debit/avg)*100).toFixed(1)+'%':'—'));
      if(n&&t.unrealizedNet!==null)lines.push('Open net after entry fees '+dollars(t.unrealizedNet));
      if(t.net!==null)lines.push('Est. net P&L '+dollars(t.net));
      if(o.phase==='Working'&&!o.scaling)lines.push('Exits paused until entry completes or remainder is canceled.');
      if((o.phase==='Open'||o.scaling&&o.phase==='Working')&&o.take){
        const {target,stop}=shadowLevels(o);
        lines.push((target===null?scheduleText(o.schedule):'Target ≤ '+pts(target)+' ('+(100*(1-target*o.filled/o.gross)).toFixed(1)+'% captured)')+' · Stop ≥ '+pts(stop)+' · Max debit '+(o.marketStop?'Market · uncapped':pts(o.stopCap??(stop+(o.buffer??0)))));
      }
    }
    if(paperExpiry(o.date)&&['Working','Closing'].includes(o.phase))
      lines.push('DAY remainder expired · no further fills');
    if(o.reason)lines.push(o.reason+(o.phase==='Closing'?(o.closeMarket?' · Market':' · Limit '+pts(o.maxDebit)):''));
    if(o.take===100&&o.phase!=='Open')lines.push(scheduleText(o.schedule));
    if(o.exitEvent&&o.reason!=='Scheduled')lines.push(triggerText(o));
    if(o.quoteLog?.length)lines.push('Leg quotes · bid / ask · ET',...quoteLines(o));
    return lines.join('\n');
  }
  let editing=false;
  function exitDraft(){
    const o=book?.order;
    if(o?.phase!=='Open'||o.filled<=o.closed||today()!==o.date||paperExpiry(o.date))throw Error('No eligible open spread.');
    checkCapture('ExitTake');
    const take=number('ExitTake'),stop=readStop('ExitStop'),buffer=Math.round(number('ExitBuffer')*10000);
    if(!field('ExitBuffer').value||!Number.isSafeInteger(buffer)||buffer<0||buffer%500||Math.abs(number('ExitBuffer')*10000-buffer)>1e-6)
      throw Error('Stop limit buffer must be nonnegative in 0.05-point steps.');
    const schedule=readSchedule(exitField,take,o.width/100);
    const next={...o,take,schedule,stop,buffer,marketStop:false,legacyTarget:false};
    delete next.stopCap;
    delete next.pendingStop;
    const levels=shadowLevels(next),limit=levels.stop+buffer;
    if(take&&levels.target!==null&&levels.target<500)throw Error('Minimum buyback is 0.05 pts. Use 100 for stop only or 0 for manual exits.');
    if(take&&limit>=o.width)throw Error('Stop limit must be below the spread width. Reduce the buffer or stop multiple.');
    field('ExitPreview').textContent=take?(levels.target===null?scheduleText(next.schedule):'TP ≤ '+pts(levels.target))+' · SL ≥ '+pts(levels.stop)+' · Stop limit '+pts(limit)+' · '+modeLabel(next)+' · '+lossPreview(next,levels.stop,limit):'Manual only · Both automatic exits will be disabled.';
    return next;
  }
  function previewExits(){
    showSchedule(exitField,number('ExitTake'));
    field('ExitStopCustomRow').hidden=field('ExitStop').value!=='custom';
    try{const next=exitDraft();field('ApplyExits').disabled=false;return next;}
    catch(e){field('ExitPreview').textContent=e.message;field('ApplyExits').disabled=true;}
  }
  field('Exits').oninput=previewExits;
  field('ApplyExits').onclick=()=>{
    const next=previewExits();
    if(!next)return;
    try{save(next);}catch(e){field('ExitPreview').textContent=e.message;return;}
    editing=false;
    render();
    status('Paper exits saved.');
    fetchQuotes();
  };
  function clearLimitError(){
    field('LimitError').hidden=true;
    field('LimitError').textContent='';
  }
  field('Limit').oninput=clearLimitError;
  function showFillInfo(o,p,end,previous){
    const info=field('FillInfo'),copy=field('UsePrice');
    info.hidden=!!end||!(o?.phase==='Working'&&!o.market||o?.phase==='Closing'&&!o.closeMarket);
    info.textContent='';
    copy.hidden=copy.disabled=true;
    copy.onclick=null;
    field('LimitHelp').hidden=field('Edit').hidden;
    if(field('Edit').hidden)clearLimitError();
    if(info.hidden)return;
    if(!p){info.textContent='Waiting for fresh quotes. No simulated fill price available.';return;}
    const {text,suggestion,unit}=paperFillInfo(o,p,previous);
    info.textContent=text;
    if(suggestion===null||field('Edit').hidden)return;
    copy.textContent='Copy price · '+pts(suggestion)+' '+unit;
    copy.hidden=copy.disabled=false;
    copy.onclick=()=>run(()=>{
      if(copy.disabled||copy.hidden||book.order!==o||field('Edit').hidden)return;
      const fresh=paperFillInfo(o,pair(o));
      if(fresh.suggestion!==suggestion)throw Error('Price changed. Check the latest quote.');
      clearLimitError();
      field('Limit').value=pts(suggestion);
      field('Limit').focus?.();
    });
  }
  function render(p,previous=book.order){
    clearTimeout(expiry);
    const o=book.order;
    if(field("Auto").parentElement)field("Auto").parentElement.hidden=!!o;
    if(!active()){alarm();lastGood=lastRequest='';}
    if(!draft&&!p&&field('Price').readOnly)field('Price').value='';
    showSchedule(field,number('Take'));
    field('StopCustomRow').hidden=field('Stop').value!=='custom';
    showWing();
    if(lastChart&&(o||lastChart.kind!==field('Side').value||!shadowSession(lastChart.date,Date.now()))){
      if(lastChart.display&&!draft)riskView(field,null);
      if(lastChart.vertical)window.spreadVisual?.(field);
      lastChart=null;
    }
    if(typeof condorView!=='undefined'){
      condorView.fields(field,o);
      condorView.editor(field,o,o?.kind&&paperExpiry(o.date));
      const current=o?.kind?o:draft?.order.kind?draft.order:null;
      condorView.chart(field('CondorChart'),current??(lastChart?.vertical?null:lastChart),lastChart?.time,!current);
      field('SaveDefaults').hidden=four();
    }
    field('Ticket').hidden=field('Review').hidden=!!o;
    const reference=!o&&!draft&&lastChart?.display;
    referenceView(reference);
    field('Submit').hidden=!!o||(!draft&&!reference);
    field('Submit').disabled=!draft||!!o;
    const end=active()?paperExpiry(o.date):null,expired=end==='expired',open=o?o.filled-o.closed:0;
    if(end)p=null;
    field('Edit').hidden=field('Replace').hidden=!!end||!(o?.phase==='Working'&&!o.filled&&!o.market||
      o?.phase==='Closing'&&o.closed===(o.closeStart??0)&&!o.closeMarket);
    showFillInfo(o,p,end,previous);
    if(!field('Edit').hidden){
      const opening=o.phase==='Working';
      field('LimitLabel').textContent=opening!==(o.kind==='RIC')?'New minimum credit (pts)':'New maximum debit (pts)';
      field('LimitContext').textContent='Working limit '+pts(opening?o.limit:o.kind?o.closeLimit:o.maxDebit)+
        ' pts · Latest midpoint '+(p?pts(o.kind?p.mid:(p.credit+p.debit)/2)+' pts':'—');
    }
    field('Cancel').hidden=!!end||!['Working','Closing'].includes(o?.phase);
    field('ClosePanel').hidden=!!end||o?.phase!=='Open';
    field('Exits').hidden=field('ClosePanel').hidden||!open||!!o?.kind;
    if(field('Exits').hidden){editing=false;field('Exits').open=false;}
    else if(!editing){
      editing=true;
      field('Exits').open=false;
      field('ExitTake').value=String(o.take||0);
      setStop('ExitStop',o.stop??2);
      exitField('Schedule').value=o.take===100?String(o.schedule?.minutes??0):'20';
      exitField('TimeCap').value=o.take===100?scheduledCapInput(o.schedule,o.width/100):'';
      field('ExitBuffer').value=pts(o.stopCap!=null?Math.max(0,o.stopCap-shadowLevels(o).stop):o.buffer??0);
      previewExits();
    }
    field('Close').disabled=!p;
    field('Review').disabled=!chain||!!reference;
    field('Replace').disabled=!p;
    if(!o)field('Limit').value='';
    if(field('CloseQty').max!==String(open)){
      field('CloseQty').max=field('CloseQty').value=String(open);
      field('Debit').value='';
    }
    field('Settlement').hidden=!(expired&&open);
    if(expired&&open)field('SettlementDate').textContent=o.date;
    else field('Level').value='';
    field('Reset').hidden=!o||!!open||(!expired&&!['Closed','Canceled'].includes(o.phase));
    syncBudget();
    // An older Paper default may specify a market stop. Existing orders use their stored terms.
    if(field('Execution').value!=='Buffered')field('Execution').value='Limit';
    field('TriggerRow').hidden=field('ExecutionRow').hidden=!number('Take');
    field('BufferRow').hidden=!number('Take')||field('Execution').value!=='Buffered';
    // An expired entry remainder no longer reserves buying power. Keep
    // the reserve on filled spreads until the actual settlement is recorded.
    const totalsOrder=expired&&o.phase==='Working'?{...o,qty:o.filled}:o;
    const t=o?paperTotals(totalsOrder,o.kind&&p?condor.sign(o)*p.exit:p?.debit):null;
    if(o)mark(o,p);
    positions();balances();
    if(reference&&lastChart.vertical)window.pausePaperPicker?.(field);
    else if(o||!chain)window.strikePicker?.(field,null);
    positionCard(o,p,t,end);
    const pending=o?.phase==='Working'&&!o.filled;
    window.positionPayoff?.(field('Payoff'),o&&!o.kind&&!end&&(pending||o.filled>o.closed)?{
      short:o.short,long:o.long,pending,qty:pending?o.qty:o.filled-o.closed,
      credit:pending?o.limit:o.gross/o.filled
    }:null);
    field('EntryWarning').hidden=!!o||!draft?.warning;
    field('EntryWarning').textContent=o?'':draft?.warning||'';
    field('Summary').textContent=o?'':draft?.summary||reference?.summary||'';
    resetControls();
    field('History').textContent=book.history.join('\n\n')||'No archived simulations.';
    const lifetime=active()?ageLimit(o):draft?.order.kind?ageLimit(draft.order):paperPreviewAge;
    // The ticket owns the entire retained vertical, including session close
    // when auto-refresh is off or a provider cooldown outlasts the session.
    let untilClose=Infinity;
    if(lastChart?.vertical){
      const now=Date.now(),{day,minute}=exchangeClock(now);
      untilClose=((spxwClose(day)??960)-minute)*60000-now%60000;
      if(reference)expiry=setTimeout(()=>{render();status('Session ended.');},untilClose);
    }
    if(p)expiry=setTimeout(()=>{
      if(book?.order)delete book.order.pendingStop;
      if(!book?.order&&draft){
        chain=null;
        refresh.mark();
      }
      clearVisual();draft=null;riskView(field,null);render();
      status(lastChart?.display?'Quotes expired · Last preview only.':'Quotes expired.');
      if(active())alarm('Checks suspended · Stale quotes.');
    },Math.max(0,Math.min(untilClose,Math.min(p.shortTime,p.longTime)+lifetime-Date.now())));
  }
  function run(action,onError){
    if(!visible||!book)return;
    try{action();}catch(e){
      draft=null;
      if(lastChart?.vertical){chain=null;refresh.mark();}
      if(book)render();
      if(!book?.order)field('Violation').textContent=e.message;
      status(book&&!book.order?'':e.message||'Paper unavailable.');
      if(typeof onError==='function')onError(e);
    }
  }
  // One lookup per saved Paper order. Manual settlement and archiving
  // replace the order object, invalidating even an already in-flight reply.
  let checkingClose=null,closeRetry;
  function recordSettlement(order,hundredths,source){
    if(!active()||book.order!==order)throw Error('Paper position changed. Check Paper again.');
    const next={...order};
    if(order.kind)condor.settle(next,hundredths,Date.now());
    else settlePaper(next,hundredths,Date.now());
    next.reason+=' · '+source;
    delete next.pendingStop;
    save(next);
    checkingClose=null;
    clearTimeout(closeRetry);clearTimeout(poll);version++;
    render();status(next.reason+'. Select Archive simulation to move this result to Paper history.');
  }
  async function checkClose(order,attempt=0){
    if(checkingClose||!active()||book.order!==order||paperExpiry(order.date)!=='expired')return;
    const note=field('CloseLookup');
    if(!(order.kind?condor.valid(order):paperSettlementPair(order))){
      note.textContent='Automatic settlement unavailable. Verify the contracts and expiration before recording a level.';
      return;
    }
    checkingClose=order;
    clearTimeout(closeRetry);
    note.textContent='Checking Cboe for the published SPX close…';
    let result,problem='Cboe has not published this date yet.';
    try{
      result=await window.__TAURI__.core.invoke('paper_spx_close',{date:order.date});
      if(result!==null)problem='The published close could not be verified.';
    }catch{problem='Cboe daily SPX data unavailable.';}
    if(checkingClose!==order)return;
    checkingClose=null;
    if(book?.order!==order||!active()||paperExpiry(order.date)!=='expired')return;
    if(result?.date===order.date&&Number.isSafeInteger(result.hundredths)&&
       result.hundredths>0&&result.hundredths<=9999999){
      try{recordSettlement(order,result.hundredths,'Cboe daily SPX close');}
      catch(e){note.textContent=e.message||'Unable to save settlement. Check the Paper journal.';}
      return;
    }
    const minutes=[5,10,15,30][Math.min(attempt,3)];
    note.textContent=problem+' Retrying in '+minutes+' minutes. You can also enter the published level below.';
    closeRetry=setTimeout(()=>checkClose(order,attempt+1),minutes*60000);
  }
  function endSession(){
    const o=book.order,end=active()?paperExpiry(o.date):null;
    if(!end)return false;
    version++;clearTimeout(poll);chain=null;
    render();
    const open=o.filled-o.closed;
    alarm('Session ended · Quote checks stopped.');
    status(end==='unconfirmed'?'Session calendar unavailable. Check again on the next ET date.':
      open?'DAY expired. Awaiting official SPX settlement. Equity and final P&L are pending.':'DAY expired. Archive the simulation.');
    if(open>0&&end==='expired')checkClose(o);
    return true;
  }
  async function fetchQuotes(background=false,auto=false){
    if(!book||(!visible&&!(background===true&&active())))return;
    if(endSession())return;
    if(book.order&&!active()){
      status('Archive the completed simulation to fetch a new chain.');return;
    }
    clearTimeout(poll);if(!auto)riskView(field,null);
    const token=++version;
    let received=false;
    const started=Date.now();
    const slow=active()?setTimeout(()=>{
      if(token===version&&active())alarm('Quote check overdue · Verify the position.');
    },4000):null;
    if(!auto&&!active()){refresh.mark();clearVisual();chain=draft=null;render();status('Fetching quotes…');}
    if(!book.order&&field('Side').value==='IC')status('Refreshing quotes…');
    try{
      const data=book.order&&!book.order.kind?await schwabDesk.pair(book.order.short,book.order.long):
        await requestEntryChain(book.order?.kind?book.order.strikes:manualStrikes(field));
      if(token!==version||(!visible&&!active())||(auto&&!field('Auto').checked))return;
      if(endSession())return;
      received=true;chain=data;refresh.mark();
      status((data.targeted?'Four contracts · ':'Received ')+new Date().toLocaleTimeString());
      if(book.order){
        const previous=book.order,o={...previous},p=pair(o);
        if(o.kind){
          if(Date.now()-started>=4000)throw Error('Four-leg request exceeded four seconds.');
        }
        portfolioTick(o,p,Date.now());save(o);render(p,previous);
        lastGood=new Date(Date.now()).toLocaleTimeString();
        lastRequest=' · Quote request '+(data.requestMs??(Date.now()-started))+' ms';
        status('Local · Oldest quote '+((Date.now()-Math.min(p.shortTime,p.longTime))/1000).toFixed(1)+'s at check · Last good check '+lastGood+lastRequest);
        const due=o.kind?scheduleDue(condor.plan(o),Date.now()):o.take===100&&scheduleDue(o.schedule,Date.now());
        if(o.phase==='Closing')alarm('Exit not fully filled · '+((o.closeTo??o.filled)-o.closed)+' remaining.');
        else if(o.phase==='Working'&&o.filled&&due)alarm('Scheduled exit waiting · Cancel the entry remainder and verify the position.');
        else if(o.phase==='Open'&&due)alarm('Scheduled exit pending · Waiting for a fresh executable pair.');
        else alarm();
      }else review();
    }catch(e){if(token===version&&(!auto||field('Auto').checked)){
      if(endSession())return;
      if(active()){if(!received&&!book.order.kind)notePairLimit(e);chain=null;delete book.order.pendingStop;}
      if(auto&&!received){chain=draft=null;refresh.mark();clearVisual();riskView(field,null);}
      if(!book.order)draft=null;
      const referenceOnly=!book.order&&lastChart?.display&&!draft;
      if(referenceOnly){chain=null;refresh.mark();}
      render();
      if(active()){
        lastRequest=' · Failed check '+(Date.now()-started)+' ms';
        alarm('Checks suspended · '+(received?'Quote or journal validation failed.':quoteFailure(e))+' Retrying.'+(book.order.phase==='Closing'?' Exit unconfirmed.':''));
      }
      const pause=!book.order&&!received?refresh.pause(e):'';
      const message=received?e.message:(pause||quoteFailure(e))+' No simulated fills.'+(active()?' Retrying…':'');
      if(!book.order){
        field('Violation').textContent=pause&&entryWait()&&four()?
          pause+' Wait for the retry countdown. No simulated fills.':message;
      }
      status(book.order?message:referenceOnly?'Last preview only · Waiting for valid quotes.':'');}}
    finally{clearTimeout(slow);if(token===version&&active()&&today()===book.order.date){
        const cadence=Date.now()<schwabDesk.slowUntil?10000:5000;
        const wait=book.order.kind?Math.max(cadence,Math.min(60000,entryWait())):2000;
        poll=setTimeout(()=>fetchQuotes(true),wait);
      }}
  }
  function showWing(){
    const strike=number('Strike'),width=number('Width'),wing=strike+(field('Side').value==='P'?-width:width);
    field('LongStrike').value=Number.isSafeInteger(strike)&&strike>0&&Number.isSafeInteger(width)&&width>0&&wing>0?String(wing):'';
  }
  function showPairs(){
    showWing();
    window.strikePicker?.(field,chain,true,strike=>{
      if(!visible||book.order||!chain)return;
      lastChart=null;
      field('Delta').value='';field('Strike').value=String(strike);locked=false;
      run(()=>{review();if(draft)status('Updated preview · Check size and limits before simulating.');});
    });
  }
  function additionText(o){
    const prior=paperAddition(o,others());
    if(prior)o.addBasis=additionBasis(prior);
    if(!prior)return '';
    const title='Add to '+name(prior)+' · '+prior.filled+' open + '+o.qty+' new = '+(o.qty+prior.filled)+' if filled.';
    if(!paperArmed(prior))return title+' Manual exits.\n';
    field('EstimateNote').textContent='Additional contracts only · Combined exits shown in review.';
    const next=projectAddition(o,prior,o.qty);
    const {target,stop}=o.kind?{}:shadowLevels(next);
    const terms=o.kind?condorView.rules(next):(target==null?scheduleText(next.schedule):'Target ≤ '+pts(target))+
      ' · Stop ≥ '+pts(stop)+(next.marketStop?' · Market exit':' · Limit '+pts(next.stopCap??stop+(next.buffer??0)));
    return title+' Projected average '+pts(Math.abs(next.gross)/next.filled)+' at limit · '+terms+
      '\nExisting exits follow actual fills. A trigger cancels the unfilled add.\n';
  }
  function reviewCondor(){
    const {o,p}=condorView.read(field,chain,Date.now(),{
      qty:number('Qty'),batch:number('Batch'),cap:rate('Cap',100,1e10),
      dayLoss:rate('DayLoss',100,1e10),dayTrades:rate('DayTrades',1,10000),
      delay:rate('Delay',1,60000),impact:rate('Impact',100,10000)*100,
      fee:contractCost(field('Fee').value),waive:field('Waive').value!=='Off',
      exchange:rate('Exchange',1e6,99000000),regulatory:rate('Regulatory',1e6,99000000),
      saleFee:rate('SaleFee',1e6,99000000)
    },false);
    const preview=condor.risk(o,exposure(o.date),buyingPower(o.date));
    refresh.mark(p.shortTime);
    riskView(field,preview);
    field('EstimateNote').textContent='Round-trip fee reserve '+dollars(preview.fees)+
      ' · Stop estimate uses only the package stop. Limits may not fill.';
    draft={order:o,summary:additionText(o)+condorView.summary(o.addBasis?{...o,plan:null}:o,p),
      warning:scheduleDue(condor.plan(o),Date.now())?'The scheduled exit time has already arrived.':''};
    const time=new Date(p.shortTime).toLocaleTimeString('en-US',{timeZone:'America/New_York'})+' ET';
    lastChart={kind:o.kind,date:o.date,strikes:[...o.strikes],width:o.width,qty:o.qty,limit:o.limit,time};
    if(o.kind==='IC')lastChart.display=previewText(draft.summary);
    render(p);
  }
  function review(){
    clearVisual();draft=null;riskView(field,null);
    if(!lastChart?.vertical)render();
    if(book.order||!chain)throw Error('Fetch quotes first.');
    if(!lastChart?.vertical)window.strikePicker?.(field,null);
    if(four())return reviewCondor();
    const side=field('Side').value,w=number('Width'),qty=number('Qty'),batch=number('Batch'),take=number('Take'),stop=readStop('Stop');
    checkCapture('Take');
    if(!Number.isSafeInteger(w)||w<1)throw Error('Width must be a positive whole number of points.');
    if(!Number.isInteger(qty)||qty<1||qty>30)throw Error('Spreads must be a whole number from 1 to 30.');
    if(!Number.isInteger(batch)||batch<1||batch>30)throw Error('Max spreads per fill must be a whole number from 1 to 30 under Paper execution & fees.');
    if(number('Delta')&&!locked){
      const target=number('Delta');
      const mode=field('Pricing').value;
      let rejected='';
      const strike=matchDelta(chain,side,w,target,Date.now(),mode,paperPreviewPair,
        reason=>{rejected=reason;})?.strike??'';
      if(!strike){
        field('Strike').value='';
        if(field('Price').readOnly)setEntryMode(field);
        showPairs();
        if(rejected)throw Error('No eligible '+target+'Δ pair. '+rejected);
        throw Error('Quotes received. No fresh '+w+'-point pair within 3 delta points of '+target+' has usable credit and closing quotes. Refresh or choose a strike manually.');
      }
      if(field('Strike').value&&Number(field('Strike').value)!==strike)setEntryMode(field);
      field('Strike').value=strike;locked=true;
    }
    if(!lastChart?.vertical)showPairs();
    const k=number('Strike'),date=chain.date;
    const {short,long}=ticketLegs(chain,side,k,w,Date.now(),paperPreviewPair);
    const p=pair({date,short,long}),fee=contractCost(field('Fee').value);
    refresh.mark(Math.min(p.shortTime,p.longTime));
    const impact=rate('Impact',100,10000)*100;
    if(quoteIssue(p)){
      if(lastChart?.vertical)throw Error(quoteIssue(p));
      window.spreadVisual?.(field,chain,p,qty,p.credit,true);
      field('Picker').querySelector?.('details')?.setAttribute('open','');
      throw Error(quoteIssue(p));
    }
    const limit=entryCredit(field,p);
    if(!lastChart?.vertical)window.spreadVisual?.(field,chain,p,qty,limit,false);
    const exit=stopOptions(field);
    if(limit<=0||limit>=p.width)throw Error('No executable credit available.');
    const risk=(p.width-limit)*qty;
    const {stop:trigger}=shadowLevels({gross:limit,filled:1,take,stop});
    const triggerMode=field('Trigger').value;
    if(!['Mid','Natural','Confirmed'].includes(triggerMode))throw Error('Choose a Paper stop trigger price.');
    const schedule=readSchedule(field,take,p.width/100);
    const order={nearest:true,schedule,short,long,date,market:false,...exit,parity:true,triggerMode,
      dayLoss:rate('DayLoss',100,10000000000),dayTrades:rate('DayTrades',1,10000),impact,delay:rate('Delay',1,60000),
      exchange:rate('Exchange',1e6,99000000),regulatory:rate('Regulatory',1e6,99000000),
      saleFee:rate('SaleFee',1e6,99000000),waive:field('Waive').value!=='Off',cap:rate('Cap',100,10000000000),qty,batch,take,stop,fee,limit,width:p.width,mid:(p.credit+p.debit)/2,st:p.shortTime,lt:p.longTime,
      filled:0,closed:0,gross:0,paid:0,slip:0,phase:'Working'};
    order.feeReserve=2*paperCosts(order,1,false);
    const day=exposure(date);
    const {remaining}=paperLossBudget(order.dayLoss,day.pnl);
    const preview=ticketRisk({...order,fees:order.feeReserve,trigger:take?trigger:0,
      power:buyingPower(date),daily:remaining,
      trades:order.dayTrades-day.trades});
    const required=dollars(preview.risk);
    if(!order.dayLoss)
      preview.error='Set Paper daily loss budget under Risk Settings. This order requires '+required+' including fees. The per-trade cap is separate.';
    else if(!order.dayTrades)
      preview.error='Set Paper entries per day under Risk Settings.';
    else if(preview.limitedBy==='Daily entry limit')
      preview.error=paperEntryMessage(day.trades,order.dayTrades);
    else if(preview.limitedBy==='Daily budget')
      preview.error='Paper daily loss budget · '+dollars(Math.max(0,remaining))+' remaining of '+dollars(order.dayLoss)+
        '. This order requires '+required+' including fees ('+dollars(preview.risk/qty)+' per spread). Per-trade cap '+dollars(order.cap)+'.';
    const issue=paperExitIssue(order);
    if(issue){
      if(lastChart?.vertical)throw Error(issue);
      render(p);
      const invalidStop=take&&(trigger>=p.width||preview.stopCap>=p.width);
      riskView(field,{...preview,error:'',stop:invalidStop?null:preview.stop});
      if(invalidStop)field('EstimateNote').textContent='Stop settings invalid. No order created.';
      field('Violation').textContent=issue;
      status('Quotes received for '+k+' / '+(k+(side==='P'?-w:w))+'. Entry blocked.');
      return;
    }
    riskView(field,preview);
    if(take&&preview.stopCap>trigger){
      const loss=(preview.stopCap-limit)*qty;
      field('EstimateNote').textContent+=' Estimated loss at limit '+dollars(loss+preview.fees)+' net ('+dollars(loss)+' gross).';
    }
    paperEntryGuard(order,day);
    const extra=paperCosts(order,qty,false)-2*fee*qty;
    if(risk+paperCosts(order,qty,false)>buyingPower(date))
      throw Error('Insufficient simulated buying power.');
    const distance=trigger-paperStopMark(order,p);
    const warning=take&&distance<=500?
      (distance>0?'Near stop':triggerMode==='Confirmed'?'First stop check possible':'Immediate stop possible')+
      ' · '+stopDistance(order,p,trigger)+' at this credit. Actual fills set the stop.':'';
    draft={order,warning,summary:additionText(order)+qty+' × Short '+short+' / Long '+long+' · Limit '+pts(limit)+' · Total credit at limit '+dollars(limit*qty)+' before fees'+' · Natural '+pts(p.credit)+' · Mid '+pts(order.mid)+
      (take===100?' · '+scheduleText(order.schedule):take?' · Target ≤ '+pts(captureDebit(limit,1,take))+' pts ('+(100*(1-captureDebit(limit,1,take)/limit)).toFixed(1)+'% captured)':'')+
      (take?' · Stop '+pts(trigger)+' · '+stopDistance(order,p,trigger):'')+
      '\nMax loss before fees '+dollars(risk)+' · '+(take===100?'Net if worthless at expiry '+dollars(limit*qty-paperCosts(order,qty,false))+' · Paper checks for the published SPX close after expiration.':costPreview(p,limit,qty,take,fee,extra*2))};
    if(lastChart?.vertical){
      showPairs();
      window.spreadVisual?.(field,chain,p,qty,limit,false);
    }
    // A valid Paper preview expires as a unit. Keep the graph and its slider
    // mounted until replaced by another valid preview or the ticket changes.
    clearTimeout(field('Visual').expiry);
    const time=new Date(Math.min(p.shortTime,p.longTime)).toLocaleTimeString('en-US',{timeZone:'America/New_York'})+' ET';
    lastChart={kind:side,vertical:true,date,time,display:previewText(draft.summary)};
    render(p);
  }
  if(typeof condorView!=='undefined')field('PlanSave').onclick=()=>run(()=>{
    const o=book.order;
    if(!o?.kind||o.phase!=='Open'||endSession())return;
    const next={...o,plan:condorView.readPlan(field,o.kind)};
    try{
      condor.plan(next);
      save(next);
    }catch(e){field('PlanNote').textContent=e.message;return;}
    field('CondorEdit').open=false;
    field('PlanNote').textContent='Saved. Watching for the next fresh snapshot.';
    render();fetchQuotes();
  });
  field('Trigger').value='Mid';
  field('Pricing').value='Mid';setEntryMode(field);
  field('Ticket').oninput=e=>{
    if(!visible||!book)return;
    if(lastChart?.display&&!draft){
      riskView(field,null);
      status('Fetch fresh quotes for the edited ticket.');
    }
    lastChart=null;
    message('');
    if(['Side','Width','Delta','Strike'].some(k=>field(k)===e.target))locked=false;
    if(e.target===field('Side')){
      for(const k of ['Goal','Barrier','WingStop'])field(k).value='';
    }
    if(e.target===field('Rule')){
      field('Put').value=field('Call').value='';
    }
    if(e.target===field('Strike'))field('Delta').value='';
    if(['Pricing','Side','Width','Delta','Strike'].some(k=>field(k)===e.target))setEntryMode(field);
    window.spreadVisual?.(field);draft=null;render();
    if(chain&&!book.order)run(()=>{review();if(draft)status('Check the updated order before simulating.');});
  };
  field('Review').onclick=()=>run(review);
  field('Fetch').onclick=()=>book?.order?fetchQuotes():refresh.run();
  field('Submit').onclick=()=>run(()=>{
    if(!draft||book.order)return;
    const add=draft.order;pair(add);
    const prior=paperAddition(add,others());
    if(JSON.stringify(add.addBasis)!==JSON.stringify(prior?additionBasis(prior):undefined))
      throw Error('The position changed. Review the entry again.');
    const day=exposure(add.date),power=buyingPower(add.date);
    if(add.kind){
      const r=condor.risk(add,day,power);if(r.error)throw Error(r.error);
    }else{
      paperEntryGuard(add,day);
      if((add.width-add.limit+add.feeReserve)*add.qty>power)throw Error('Insufficient simulated buying power.');
    }
    const o=paperIncrease(add,prior);delete o.addBasis;
    o.ready=Date.now()+o.delay;
    persist({...book,order:o,others:others().filter(v=>v!==prior),
      settings:Object.fromEntries(settings.map(k=>[k,field(k).value]))});
    draft=null;refresh.reset();render();startBackground();fetchQuotes();
  });
  field('Replace').onclick=()=>run(()=>{
    clearLimitError();
    const o={...book.order},p=pair(o),limit=Math.round(number('Limit')*10000);
    if(Math.abs(number('Limit')*10000-limit)>1e-6||!Number.isSafeInteger(limit)||limit<500||limit%500||limit>=o.width)throw Error('Choose a nickel limit below width.');
    if(o.kind){
      if(limit===(o.phase==='Working'?o.limit:o.closeLimit))throw Error('Choose a different limit.');
      condor.limit(o,limit);
      if(o.phase==='Working'&&!o.filled){
        o.limit=limit;
        const r=condor.risk(o,exposure(o.date),buyingPower(o.date));
        if(r.error)throw Error(r.error);
      }else if(o.phase==='Closing'&&o.closed===o.closeStart)o.closeLimit=limit;
      else throw Error('Only unfilled limits can be replaced.');
      save({...o,ready:Date.now()+o.delay,times:p.times});field('Limit').value='';render(p);fetchQuotes();
      return;
    }
    if(o.parity&&limit===(o.phase==='Working'?o.limit:o.maxDebit))throw Error('Choose a different limit.');
    if(o.phase==='Working'&&!o.filled&&!o.market){
      const issue=paperExitIssue({...o,limit});
      if(issue)throw Error(issue);
      if((o.width-limit+(o.feeReserve??0))*o.qty>Math.min(o.cap,buyingPower(o.date))||(o.width-limit)*o.qty+paperCosts(o,o.qty,false)>buyingPower(o.date))throw Error('Replacement exceeds cap or has invalid exits.');
      paperEntryGuard({...o,limit},exposure(o.date));
      o.limit=limit;o.mid=(p.credit+p.debit)/2;
    }else if(o.phase==='Closing'&&!o.closeMarket&&o.closed===(o.closeStart??0))o.maxDebit=limit;
    else throw Error('Only unfilled limits can be replaced.');
    save({...o,ready:Date.now()+(o.delay??0),st:p.shortTime,lt:p.longTime});field('Limit').value='';render(p);fetchQuotes();
  },e=>{
    if(!book||field('Edit').hidden)return;
    field('LimitError').textContent='Replacement failed. '+(e.message||'Check the working limit.');
    field('LimitError').hidden=false;
  });
  field('Cancel').onclick=()=>run(()=>{
    const o={...book.order};
    if(!['Working','Closing'].includes(o.phase)||endSession())return;
    if(o.kind&&o.phase==='Closing')o.plan={minutes:0,target:null,stop:null,sideStop:null};
    if(o.phase==='Closing'){o.take=0;delete o.schedule;}
    if(o.scaling||o.addFrom!=null)finishAddition(o);
    o.phase=o.filled?'Open':'Canceled';
    o.reason=o.closed||o.maxDebit||o.closeLimit||o.closeMarket?'Close canceled · manual only':'Entry remainder canceled';
    save(o);render();fetchQuotes();
  });
  field('Close').onclick=()=>run(()=>{
    const o={...book.order},p=pair(o);
    if(o.kind){
      const v=field('Debit');
      if(v.validity?.badInput)throw Error('Check the closing limit.');
      const price=v.value?rate('Debit',100)*100:condor.natural(o,p.exit,false);
      condor.close(o,p,number('CloseQty'),price,Date.now());
      save(o);render(p);fetchQuotes();return;
    }
    const max=field('Debit').value?rate('Debit',100)*100:Math.ceil(p.debit/500)*500;
    paperClose(o,number('CloseQty'),max,p,Date.now());
    save(o);fetchQuotes();
  });
  field('Settle').onclick=()=>run(()=>{
    recordSettlement(book.order,rate('Level',100,9999999),'Manual SPX close');
  });
  field('Reset').onclick=()=>run(()=>{
    const o=book.order;
    if(!o||o.closed!==o.filled||(!['Closed','Canceled'].includes(o.phase)&&paperExpiry(o.date)!=='expired'))return;
    save(null,[describe(o),...book.history],(book.net??0)+paperTotals(o).realizedNet,paperDay(book.day,o));
    version++;clearTimeout(poll);chain=null;locked=false;
    if(others().length){choose(others()[0]);return;}
    restoreDefaults();render();status('Simulation archived.');refresh.reset();
  });
  window.paperMonitoringActive=()=>active()||others().some(livePaper);
  // Only a saved, loaded position can opt into an interrupted quote loop.
  window.paperJournalMatches=saved=>(!active()&&!others().length)||saved===raw;
  window.paperRestartReady=saved=>book?.order?.phase==='Open'&&saved===raw&&
    book.order.date===today()&&book.order.filled>book.order.closed&&
    (book.order.kind?book.order.times:[book.order.st,book.order.lt]).every(Number.isSafeInteger);
  window.showShadow=on=>{
    if(lastChart?.vertical)window.spreadVisual?.(field);
    lastChart=null;
    visible=on;
    field('ResetPanel').hidden=true;
    field('ResetNote').textContent='';
    resetControls();
    // Active orders own their quote loop. Navigation only discards unsubmitted reviews.
    if(active())return;
    if(others().length){
      version++;draft=chain=null;refresh.reset();riskView(field,null);render();
      if(on&&!book.order)refresh.schedule();
      return;
    }
    version++;clearTimeout(poll);clearTimeout(expiry);draft=chain=null;riskView(field,null);
    window.positionPayoff?.(field('Payoff'),null);
    book=null;locked=false;refresh.reset();window.spreadVisual?.(field);
    if(!on)return;
    try{
      raw=localStorage.getItem(key);
      const saved=raw===null?{order:null,history:[]}:JSON.parse(raw);
      if(!Array.isArray(saved.history)||!Number.isSafeInteger(saved.net??0))throw Error();
      if(saved.archives!=null&&(!Array.isArray(saved.archives)||!saved.archives.every(v=>typeof v==='string')))throw Error();
      if(saved.startingFunds!=null&&(!Number.isSafeInteger(saved.startingFunds)||saved.startingFunds<1||saved.startingFunds>100000000000))throw Error();
      if(saved.others!==undefined&&(!Array.isArray(saved.others)||saved.others.some(o=>!o)))throw Error();
      const list=[saved.order,...(saved.others??[])].filter(Boolean);
      if(list.length>5||new Set(list.map(o=>o.date)).size>1)throw Error();
      const names=list.filter(livePaper).flatMap(strategyLegs);
      if(new Set(names).size!==names.length)throw Error();
      for(const o of [saved.order,...(saved.others??[])]){
      if(o!==null&&(!['Working','Closing','Closed','Open','Canceled'].includes(o.phase)||
        ![o.qty,o.filled,o.closed,o.gross,o.paid,o.width,o.fee].every(Number.isSafeInteger)||
        o.qty<1||o.qty>30||o.filled>o.qty||o.closed>o.filled||o.closed<0||
        (!o.kind&&(typeof o.short!=='string'||typeof o.long!=='string'))||typeof o.date!=='string'))throw Error();
      if(o?.kind)condor.restore(o);
      if(o)delete o.pendingStop;
      if(o&&!o.kind&&!o.nearest)o.legacyTarget=true;
      if(o&&(!Number.isSafeInteger(strategyCount(o))||strategyCount(o)<(o.filled?1:0)||strategyCount(o)>o.filled))throw Error();
      }
      const o=saved.order;
      book=saved;
      startBackground();
      for(const k of settings)if(typeof book.settings?.[k]==='string')field(k).value=book.settings[k];
      if(!o&&!others().length)restoreDefaults();else{field('LinkBudget').checked=false;syncStartingFunds();}
      showArchives();
      field('Fetch').disabled=false;refresh.schedule();
      render();status('Fetch real quotes to review a simulation.');
      if(active()){
        status('Paper position or order restored. Waiting for fresh quotes on '+(o.kind?'all four legs.':'both legs.'));
        alarm('Resuming checks · Waiting for fresh quotes.');
        fetchQuotes();
      }
    }catch{
      book=null;
      resetControls();field('PastHistory').textContent='';field('PastAccounts').hidden=true;
      field('BudgetBar').hidden=true;
      for(const k of ['Equity','Power','Net','Entries','BudgetStatus'])field(k).textContent='—';
      for(const key of ['Ticket','Review','Submit','Edit','Replace','FillInfo','UsePrice','LimitHelp','LimitError','Cancel','ClosePanel','Settlement','Reset'])field(key).hidden=true;
      field('Fetch').disabled=true;
      field('Position').hidden=field('EntryWarning').hidden=true;
      field('Summary').textContent=field('History').textContent='';
      status('Paper journal unavailable. Saved data preserved. Check local storage and reopen Paper.');
    }
  };
})();
