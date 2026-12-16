'use strict';
function matchDelta(snapshot,side,width,target,now) {
  if(!Number.isInteger(width)||width<=0||![5,10,15,20].includes(target)) return null;
  const fresh=q=>q.side===side && now>=q.time && now-q.time<15000;
  const legs=snapshot.quotes.filter(fresh);
  const direction=side==='P'?-1:1;
  const candidates=[];
  for(const q of legs) {
    if(!Number.isFinite(q.delta)||direction*q.delta<=0||Math.abs(q.delta)>1) continue;
    if(snapshot.spot && (q.strike-snapshot.spot)*direction<=0) continue;
    const error=Math.abs(100*Math.abs(q.delta)-target);
    if(error>3.000001) continue;
    const wing=legs.find(x=>x.strike===q.strike+direction*width);
    if(!wing) continue;
    try { paperPair(snapshot,q.symbol,wing.symbol,now); } catch { continue; }
    candidates.push({q,error:Math.round(error*1e6)});
  }
  candidates.sort((a,b)=>a.error-b.error||Math.abs(a.q.delta)-Math.abs(b.q.delta));
  return candidates[0]?.q || null;
}
(() => {
  const book = localBook('snapshots');
  const short = el('paperShort'), long = el('paperLong');
  const msg = el('paperStatus');
  const side = el('paperSide'), width = el('spreadWidth'), watch = el('watch');
  const fetch = el('fetchChain');
  let data, interval, expiry, markExpiry;
  const model=el('fillModel'), slip=el('fillSlip');
  function execution() {
    const value=model.value || 'Natural';
    return {model:value, slip:value==='Custom'?cents('fillSlip')*100:0};
  }
  function modelName(p) {
    return p.model==='Custom'?'Midpoint ± '+premium(p.slip)+' pts per fill':p.model||'Natural';
  }
  function liveMark(p) {
    clearTimeout(markExpiry);
    el('liveMark').hidden=!p;
    el('paperClose').disabled=true;
    for(const id of ['openNet','captured','closeDebit']) {
      el(id).textContent='—';
      el(id).className='';
    }
    if(!p) return;
    const note=el('markTime');
    note.textContent=modelName(p)+' · Waiting for fresh quotes on both legs';
    if(!data) return;
    try {
      const now=Date.now();
      const debit=book.mark(data,now);
      const diff=p.credit-debit, net=diff-p.fee;
      el('openNet').textContent=dollars(net);
      el('captured').textContent=(100*diff/p.credit).toFixed(1)+'%';
      el('closeDebit').textContent=premium(debit);
      el('openNet').className=net<0?'loss':'gain';
      el('captured').className=diff<0?'loss':'gain';
      const oldest=Math.min(...data.quotes.filter(q=>q.symbol===p.shortId||q.symbol===p.longId).map(q=>q.time));
      note.textContent=modelName(p)+' · '+new Date(data.received).toLocaleTimeString('en-US',{timeZone:'America/New_York'})+' ET · Capture before fees';
      el('paperClose').disabled=false;
      markExpiry=setTimeout(()=>liveMark(book.position),Math.max(1,oldest+15000-now));
    } catch(e) { note.textContent=modelName(p)+' · '+e.message; }
  }
  const premium = n => (n/10000).toFixed(5).replace(/(\.\d{2})0+$|([1-9])0+$/, '$1$2');
  function monitor(on) {
    clearInterval(interval);
    watch.checked = on;
    el('watchState').textContent = on ? (book.position ?
      'Monitoring' : 'Updating quotes') :
      'Paused';
    window.syncDesk?.();
    if (on) interval = setInterval(() => {
      if (!book.position && el('market').hidden) return monitor(false);
      if (!fetch.disabled) fetch.click();
    },10000);
  }
  watch.onchange = () => {
    monitor(watch.checked);
    if (watch.checked && !fetch.disabled) fetch.click();
  };
  window.stopPaperMonitor = () => { requested=null; monitor(false); context(); };
  monitor(false);
  function restore(p) {
    model.value=p.model||'Natural';
    if(p.model==='Custom') slip.value=(p.slip/10000).toFixed(2);
    side.value=p.shortId[12];
    short.value=String(Number(p.shortId.slice(-8))/1000);
    width.value=String(p.width/10000);
    el('paperCap').value=String(p.cap/100);
    el('paperFee').value=String(p.fee/100);
    el('take').value=p.stop?String(Math.round(100*(1-p.target/p.credit))):'0';
    el('multiple').value=p.stop?String(p.stop/p.credit):'2';
  }
  if (book.position) {
    restore(book.position);

  }
  const picks=[5,10,15,20].map(n=>el('pick'+n));
  let requested=null, matched=null, contextTimer;
  function context() {
    clearTimeout(contextTimer);
    const now=Date.now();
    let wait=Infinity;
    const q=data?.quotes.find(row=>row.side===side.value && row.strike===Number(short.value));
    const note=el('deltaInfo');
    const fresh=q && now>=q.time && now-q.time<15000;
    if(fresh) wait=Math.min(wait,q.time+15000-now);
    note.textContent=requested?'Finding '+requested+'Δ…':matched==='missing'?'No fresh match within 3Δ with this width. Try another target or enter a strike.':
      (matched?'Selected for '+matched+'Δ · ':'')+(fresh&&Number.isFinite(q.delta)?
      'Short Δ '+q.delta.toFixed(3)+'':
      short.value?'Short delta unavailable':'');
    for(const [i,b] of picks.entries()) {
      b.disabled=!!book.position;
      b.setAttribute('aria-pressed',String([5,10,15,20][i]===matched));
    }
    if(Number.isFinite(wait)) contextTimer=setTimeout(context,Math.max(1,wait));
  }
  function choose() {
    if(!requested || !data || book.position || el('market').hidden) return;
    const pick=matchDelta(data,side.value,Number(width.value),requested,Date.now());
    short.value=pick?String(pick.strike):'';
    matched=pick?requested:'missing';
    requested=null;
    monitor(!!pick);
  }
  picks.forEach((button,i)=>button.onclick=()=>{
    if(book.position) return;
    requested=[5,10,15,20][i];
    matched=null;
    short.value='';
    if(data && Date.now()-data.received<5000) choose();
    else if(!fetch.disabled) fetch.click();
    paint();
  });
  function suggestions() {
    const list=el('strikes');
    list.replaceChildren();
    for(const q of data?.quotes || []) if(q.side===side.value)
      list.append(new Option(q.bid.toFixed(2)+' / '+q.ask.toFixed(2),String(q.strike)));
  }
  function inputs() {
    const strike=Number(short.value), w=Number(width.value);
    const wing=strike+(side.value==='P'?-w:w);
    if(![strike,w,wing].every(v=>Number.isSafeInteger(v)&&v>0)) throw Error('Enter a short strike and width.');
    long.value=String(wing);
    if(!data) throw Error('Waiting for a snapshot.');
    const leg=k=>data.quotes.find(q=>q.strike===k&&q.side===side.value);
    const a=leg(strike), b=leg(wing);
    if(!a||!b) throw Error('No matching quote for '+side.value+' '+(!a?strike:wing)+'. No substitute selected.');
    return [data,a.symbol,b.symbol,Date.now(),cents('paperFee'),cents('paperCap'),selectedRules(),execution()];
  }
  function preview() {
    clearTimeout(expiry);
    const info=el('pairInfo'), open=el('paperOpen');
    open.disabled=true;
    long.value='';
    const metrics=['netCredit','maxRisk','maxRoc','targetDebit','stopDebit'];
    for(const id of metrics) el(id).textContent='—';
    let p=book.position;
    if(!p && !short.value) { info.textContent=''; return; }
    if(p) {
      long.value=String(Number(p.longId.slice(-8))/1000);
      info.textContent='Entry terms · '+(p.stop?'Automatic exits armed':'Manual exits');
    } else {
      try {
        const args=inputs();
        const scratch=createBook();
        const cap=args[5];
        args[5]=Number.MAX_SAFE_INTEGER;
        scratch.open(...args);
        p=scratch.position;
        const remaining=Math.min(p.shortTime,p.longTime)+15000-Date.now();
        expiry=setTimeout(preview,Math.max(1,remaining));
        open.disabled=p.risk>cap || remaining<=0;
        info.textContent=p.risk>cap?'Risk exceeds cap by '+dollars(p.risk-cap):
          'Sell '+side.value+' '+short.value+' / Buy '+side.value+' '+long.value+' · '+dollars(p.credit)+' credit before fees';
      } catch(e) { info.textContent=e.message; return; }
    }
    const values=[premium(p.credit),dollars(p.risk),((p.credit-p.fee)*100/p.risk).toFixed(2)+'%',
      p.stop?premium(p.target):'Manual',p.stop?premium(p.stop):'Manual'];
    metrics.forEach((id,i)=>el(id).textContent=values[i]);
  }
  function paint() {
    const p = book.position;
    dashboard(book,dollars,'snapshots');
    context();
    el('entryPanel').hidden=el('priceRow').hidden=el('paperOpen').hidden=el('pairInfo').hidden=!!p;
    el('paperClose').hidden=el('guard').hidden=!p;
    const rules=selectedRules();
    el('settingsSummary').textContent=(el('paperCap').value?'$'+el('paperCap').value+' cap · ':'')+
      (rules?rules.take+'% target · '+rules.multiple+'× stop':'Manual exits');
    el('expiry').hidden = !p;
    el('paperCap').disabled = el('paperFee').disabled = !!p;
    for(const field of [short,side,width,el('take'),el('multiple')]) field.disabled=!!p;
    el('multiple').disabled=!!p||el('take').value==='0';
    preview();
    model.disabled=slip.disabled=!!p;
    el('slipRow').hidden=model.value!=='Custom';
    el('fillHint').textContent=model.value==='Custom'?
      'Subtract slippage from the midpoint credit and add it to the closing debit. 0.01 point = $1 per spread per fill.':
      model.value==='Midpoint'?'Use the spread midpoint on both fills. Simulated prices may fall between ticks.':
      'Sell at bid and buy at ask on both entry and exit.';
    liveMark(p);
    el('paperActive').textContent=p?'SPXW · '+(side.value==='P'?'Bull put':'Bear call')+
      ' '+short.value+' / '+long.value+' · '+dollars(p.credit)+' credit':'';
    window.syncDesk?.();
    el('paperHistory').textContent = book.history.map(h =>
      new Date(h.closed).toLocaleString() + ' · ' + h.reason + ' · ' + modelName(h) + ' · ' + h.shortId + ' / ' + h.longId + '\n' + dollars(h.credit) + ' credit − ' +
      dollars(h.debit) + ' debit − ' + dollars(h.fee) + ' fees = ' + dollars(h.pnl)
    ).reverse().join('\n');
  }
  function cents(id) {
    const v = el(id).value;
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(v)) throw Error('Enter dollars with up to two decimals.');
    return Math.round(Number(v) * 100);
  }
  function action(fn) {
    try { fn(); monitor(!!book.position); msg.textContent = book.position?'':'Paper exit recorded.'; }
    catch (err) { msg.textContent = err.message; }
    paint();
  }
  function edit() {
    if (book.position) return;
    matched=requested=null;
    if (!short.value) monitor(false);
    else if (!watch.checked) monitor(true);
    if (short.value && !fetch.disabled && (!data || Date.now()-data.received>=10000)) fetch.click();
    paint();
  }
  model.onchange=slip.oninput=paint;
  short.oninput=width.oninput=edit;
  side.onchange=()=>{suggestions();edit();};
  for(const id of ['paperFee','paperCap','take','multiple']) el(id).oninput=paint;
  el('paperOpen').onclick=()=>action(()=>book.open(...inputs()));
  el('settle').onclick = () => action(() => book.settle(cents('finalLevel'),Date.now()));
  el('paperClose').onclick = () => action(() => book.close(data,Date.now()));
  window.paperDesk = {update(snapshot) {
    data = snapshot;
    choose();
    if (data && book.position) {
      try {
        const closed = book.evaluate(data,Date.now());
        if (closed) { monitor(false); msg.textContent = closed.reason + ' exit · ' + dollars(closed.pnl); }
        else {
          msg.textContent='';
        }
      } catch(err) { msg.textContent = err.message; }
    } else if (book.position) msg.textContent = 'No current quotes. Position remains open.';
    if(data) suggestions();
    else el('strikes').replaceChildren();
    paint();
  }};
  window.paperDesk.update(null);
})();
