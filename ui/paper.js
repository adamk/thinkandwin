'use strict';
function matchDelta(snapshot,side,width,target,now,pricing,validate=paperPair,onRejected) {
  if(!Number.isInteger(width)||width<=0||![5,10,15,20].includes(target)) return null;
  // For Paper, let the pair validator identify the delayed leg even on the first search.
  const legs=snapshot.quotes.filter(q=>q.side===side &&
    (validate===paperPreviewPair || (now>=q.time && now-q.time<15000)));
  let rejected;
  const direction=side==='P'?-1:1;
  const candidates=[];
  for(const q of legs) {
    if(!Number.isFinite(q.delta)||direction*q.delta<=0||Math.abs(q.delta)>1) continue;
    if(snapshot.spot && (q.strike-snapshot.spot)*direction<=0) continue;
    const error=Math.abs(100*Math.abs(q.delta)-target);
    if(error>3.000001) continue;
    const wing=legs.find(x=>x.strike===q.strike+direction*width);
    if(!wing) continue;
    try {
      const p=validate(snapshot,q.symbol,wing.symbol,now);
      if(p.credit<=0||p.debit>=p.width)continue;
      const raw=pricing==='Mid'?(p.credit+p.debit)/2:p.credit;
      if(['Mid','Natural','Mid5','Mid10'].includes(pricing)&&Math.ceil(raw/500)*500>=p.width)continue;
    } catch(e) {
      if(onRejected&&(!rejected||error<rejected.error))rejected={error,reason:e.message};
      continue;
    }
    candidates.push({q,error:Math.round(error*1e6)});
  }
  candidates.sort((a,b)=>a.error-b.error||Math.abs(a.q.delta)-Math.abs(b.q.delta));
  if(!candidates.length&&rejected)onRejected(rejected.reason);
  return candidates[0]?.q || null;
}
// Older single-spread journals support exits and export only.
(() => {
  const book=localBook('snapshots'),archive=el('archive'),msg=el('paperStatus');
  let data,contextTimer,markExpiry;
  const fmtLevel=v=>v==null?'—':v.toLocaleString('en-US',{maximumFractionDigits:2});
  function context() {
    clearTimeout(contextTimer);
    const now=Date.now();
    let wait=Infinity;
    for(const key of ['SPX','NDX']) {
      const level=data?.gex?.[key];
      const fresh=level && level.time<=now && now-level.time<120000;
      const net=el(key+'Net');
      net.textContent=fresh?new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2,signDisplay:'exceptZero'}).format(level.net):'—';
      net.className=fresh?(level.net<0?'loss':level.net>0?'gain':''):'';
      net.title=fresh?level.net+' '+level.unit:'';
      el(key+'Pos').textContent=fresh?fmtLevel(level.positive):'—';
      el(key+'Neg').textContent=fresh?fmtLevel(level.negative):'—';
      el(key+'Spot').textContent=fresh?fmtLevel(level.spot):'—';
      el(key+'Time').textContent=fresh?new Date(level.time).toLocaleTimeString('en-US',{timeZone:'America/New_York',hourCycle:'h23'})+' ET':data?'Unavailable':'—';
      if(fresh) wait=Math.min(wait,level.time+120000-now);
    }
    el('paperGex').hidden=!Number.isFinite(wait);
    if(Number.isFinite(wait)) contextTimer=setTimeout(context,Math.max(1,wait));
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

  function paint(){
    const p=book.position;
    archive.hidden=!p&&!book.history.length;
    archive.querySelector('summary').textContent=p?'Earlier paper journal · Open spread':'Earlier paper journal';
    el('legacyPosition').hidden=!p;
    dashboard(book,dollars,'snapshots');
    liveMark(p);
    el('paperActive').textContent=p?p.shortId+' / '+p.longId+' · '+dollars(p.credit)+' credit':'';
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
  function exit(action){
    try{action();msg.textContent='Earlier paper exit recorded.';}
    catch(error){msg.textContent=error.message;}
    paint();
  }
  el('settle').onclick=()=>exit(()=>book.settle(cents('finalLevel'),Date.now()));
  el('paperClose').onclick=()=>exit(()=>book.close(data,Date.now()));
  window.paperDesk={update(snapshot){
    data=snapshot;
    if(data?.gex || contextTimer) context();
    if(book.position&&data){
      try{
        const closed=book.evaluate(data,Date.now());
        msg.textContent=closed?closed.reason+' exit · '+dollars(closed.pnl):'';
      }catch(error){msg.textContent=error.message;}
    }
    paint();
  }};
  window.paperDesk.update(null);
})();
