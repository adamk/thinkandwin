'use strict';
// All monetary results in cents. One point of premium per spread is $100.
// Maintain the original denominator through partial exits. All inputs in account cents.
function spreadBasis(total,opened,qty){
  return opened?Math.round(total*qty/opened):0;
}
// All cash totals in cents. Allocate cumulatively so the last close absorbs rounding.
function spreadLedger({gross,filled,closed,paid,entryFees,exitFees},mark){
  const open=filled-closed,allocated=spreadBasis(gross,filled,closed);
  const basis=gross-allocated,realized=allocated-paid;
  const unrealized=!open?0:mark==null?null:basis-mark*open;
  const known=Number.isSafeInteger(entryFees)&&Number.isSafeInteger(exitFees);
  const fees=known?entryFees+exitFees:null;
  const taken=known?spreadBasis(entryFees,filled,closed):null;
  const realizedNet=known?realized-taken-exitFees:null;
  const unrealizedNet=known&&unrealized!==null?unrealized-(entryFees-taken):null;
  const net=unrealizedNet===null?null:realizedNet+unrealizedNet;
  return {basis,fees,realized,realizedNet,unrealized,unrealizedNet,net};
}
function validExecution({model='Natural',slip=0}) {
  return ['Natural','Midpoint','Custom'].includes(model) &&
    Number.isSafeInteger(slip) && slip>=0 && slip%100===0 && (model==='Custom'||slip===0);
}
// The wider gap applies only to the unsubmitted Paper vertical ticket.
// Legacy journals, Live previews and active Paper checks keep their own limits.
const paperPreviewAge=8000, paperPreviewGap=5000;
function paperPreviewPair(snapshot,shortId,longId,now){
  return verticalPair(snapshot,shortId,longId,now,{},true);
}
function paperPair(snapshot,shortId,longId,now,execution={}){
  return verticalPair(snapshot,shortId,longId,now,execution,false);
}
function verticalPair(snapshot,shortId,longId,now,execution,preview){
  const label=q=>q.strike+q.side;
  if(!validExecution(execution)) throw Error('Invalid fill model or slippage.');
  const {model='Natural',slip=0}=execution;
  const get = id => {
    const matches = snapshot?.quotes.filter(q => q.symbol === id);
    if (matches?.length !== 1) throw Error('Refresh both legs.');
    const q = matches[0];
    if(preview){
      if(!Number.isSafeInteger(q.time))throw Error(label(q)+' has no valid quote time.');
      if(q.time>now)throw Error(label(q)+' quote is '+(q.time-now)+' ms in the future.');
      if(now-q.time>=paperPreviewAge)
        throw Error(label(q)+' quote is '+(now-q.time)+' ms old. Need under '+paperPreviewAge+' ms.');
    }else if (!Number.isSafeInteger(q.time) || q.time > now || now - q.time >= 15000)
      throw Error('Refresh quotes. Paper fills require both legs under 15 seconds old.');
    const expected = 'SPXW  ' + snapshot.date.replaceAll('-','').slice(2) +
      q.side + String(q.strike * 1000).padStart(8,'0');
    if (!['C','P'].includes(q.side) || !Number.isInteger(q.strike) ||
        q.symbol !== expected || ![q.bid,q.ask].every(v => Number.isFinite(v) && v > 0 &&
        Math.abs(v * 100 - Math.round(v * 100)) < 1e-7) || q.ask < q.bid)
      throw Error('Invalid contract or price.');
    return q;
  };
  const short = get(shortId), long = get(longId);
  const gap=Math.abs(short.time-long.time);
  if(preview){
    if(short.side!==long.side)throw Error('Both legs must be puts or both must be calls.');
    if(gap>paperPreviewGap){
      const [older,newer]=short.time<long.time?[short,long]:[long,short];
      throw Error(label(older)+' trails '+label(newer)+' by '+gap+' ms. Maximum gap is '+paperPreviewGap+' ms.');
    }
  }else if(short.side!==long.side||gap>3000)throw Error('Incompatible legs or quote times.');
  const width = (long.strike - short.strike) * (short.side === 'P' ? -1 : 1);
  if (width <= 0) throw Error('Choose a further OTM long strike.');
  const cents = v => Math.round(v * 100) * 100;
  const bid=cents(short.bid)-cents(long.ask), ask=cents(short.ask)-cents(long.bid);
  const mid=(bid+ask)/2;
  const credit=model==='Natural'?bid:mid-slip;
  const debit=model==='Natural'?ask:mid+slip;
  return {shortId,longId,shortTime:short.time,longTime:long.time,width:width*10000,
    credit,debit,model,slip};
}

function createBook(storage, key = 'thinkandwin.paper.v1') {
  let raw = storage?.getItem(key) ?? null;
  let state = raw === null ? {version:1, position:null, closed:[]} : JSON.parse(raw);
  const valid = p => p && validExecution(p) && /^SPXW  \d{6}[CP]\d{8}$/.test(p.shortId) &&
    /^SPXW  \d{6}[CP]\d{8}$/.test(p.longId) &&
    [p.width,p.credit,p.fee,p.opened,p.received,p.shortTime,p.longTime,p.risk,p.target,p.stop].every(Number.isSafeInteger) &&
    p.credit > p.fee && p.fee >= 0 && p.width > p.credit && p.risk === p.width-p.credit+p.fee &&
    p.target >= 0 && p.target < p.credit && (!p.stop || (p.stop > p.credit && p.stop <= p.width));
  if (state?.version !== 1 || !Array.isArray(state.closed) ||
      (state.position !== null && !valid(state.position)) ||
      state.closed.some(t => !valid(t) || !Number.isSafeInteger(t.closed) ||
        !['Manual','Target','Stop','Settlement'].includes(t.reason) || !Number.isSafeInteger(t.debit) ||
        t.debit < 0 || t.debit > t.width || t.pnl !== t.credit-t.debit-t.fee))
    throw Error('Invalid journal. Original data preserved.');
  if (state.position) Object.freeze(state.position);
  state.closed.forEach(Object.freeze);
  function commit(position, closed) {
    const next = {version:1, position, closed};
    if (storage) {
      const json = JSON.stringify(next);
      if (storage.getItem(key) !== raw) throw Error('Journal changed elsewhere. Reload before continuing.');
      storage.setItem(key,json);
      raw = json;
    }
    state = next;
  }
  function mark(data, now) {
    const p = state.position;
    if (!p || !data || !Number.isSafeInteger(data.received) || data.received > now ||
        data.received <= p.received || data.received < p.opened)
      throw Error('Fetch a newer snapshot to close.');
    const pair = paperPair(data,p.shortId,p.longId,now,p);
    if (pair.shortTime <= p.shortTime || pair.longTime <= p.longTime ||
        Math.min(pair.shortTime,pair.longTime) < p.opened)
      throw Error('Waiting for two updated leg quotes.');
    if (pair.debit < 0 || pair.debit > p.width) throw Error('Close quote outside spread bounds.');
    return pair.debit;
  }
  function exit(data, now, auto) {
    const p = state.position;
    if (auto && (!p || !p.stop)) return null;
    const debit = mark(data,now);
    const reason = !auto ? 'Manual' : debit <= p.target ? 'Target' : debit >= p.stop ? 'Stop' : null;
    if (!reason) return null;
    const row = Object.freeze({...p,debit,closed:now,reason,pnl:p.credit-debit-p.fee});
    commit(null,[...state.closed,row]);
    return row;
  }
  return {
    get position() { return state.position; },
    get history() { return state.closed.slice(); },
    open(data,a,b,now,fee,cap,rules=null,execution={}) {
      if (state.position) throw Error('Close the open paper spread first.');
      if (!Number.isSafeInteger(data?.received) || data.received > now) throw Error('Invalid snapshot.');
      const pair = paperPair(data,a,b,now,execution);
      const risk = pair.width - pair.credit + fee;
      if (![cap,fee].every(v=>Number.isSafeInteger(v) && v >= 0) ||
          pair.credit <= fee || pair.credit >= pair.width || (pair.model==="Natural" && pair.credit % 500 !== 0))
        throw Error('Invalid limits or no eligible net credit.');
      if (risk > cap) throw Error('Paper risk exceeds the selected cap.');
      let target = 0, stop = 0;
      if (rules) {
        if (!Number.isInteger(rules.take) || rules.take<1 || rules.take>99 || ![1.5,2,3].includes(rules.multiple))
          throw Error('Invalid paper exit settings.');
        target = Math.floor(pair.credit * (100-rules.take) / 100);
        stop = pair.credit * rules.multiple;
        if (stop > pair.width) throw Error('Stop exceeds width. Choose a lower multiple or manual exits.');
      }
      const p = Object.freeze({...pair,risk,fee,cap,opened:now,received:data.received,target,stop});
      if (!valid(p)) throw Error('Invalid spread.');
      commit(p,state.closed);
    },
    settle(levelCents,now) {
      const p = state.position;
      if (!p || !Number.isSafeInteger(levelCents) || levelCents <= 0 || levelCents > 9999999)
        throw Error('Enter a valid simulated settlement level.');
      const date = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'})
        .format(new Date(now)).replaceAll('-','').slice(2);
      if (date <= p.shortId.slice(6,12)) throw Error('Settlement is available after the expiration date.');
      const strike = Number(p.shortId.slice(13))/10;
      const debit = Math.min(p.width,Math.max(0,(levelCents-strike)*(p.shortId[12]==='C'?100:-100)));
      const row = Object.freeze({...p,debit,closed:now,reason:'Settlement',levelCents,pnl:p.credit-debit-p.fee});
      commit(null,[...state.closed,row]);
      return row;
    },
    mark,
    close:(data,now)=>exit(data,now,false),
    evaluate:(data,now)=>exit(data,now,true)
  };
}

function localBook(mode) {
  try {
    const storage = globalThis.localStorage;
    if (!storage) throw Error('Storage unavailable');
    return createBook(storage,'thinkandwin.'+mode+'.v1');
  } catch {
    const warning = document.getElementById('journalNote');
    if (warning) warning.textContent = 'Journal unavailable. Session only. Saved data was not changed.';
    return createBook();
  }
}

// Resolve the requested legs exactly. Nearby quotes are informational only.
function ticketLegs(chain,side,strike,width,now,validate=paperPair){
  if(!Number.isSafeInteger(strike)||strike<=0)
    throw Error('Enter a whole-number short strike or select a short delta.');
  if(!['P','C'].includes(side)||!Number.isSafeInteger(width)||width<1)
    throw Error('Select a strategy and a positive whole-number width.');
  const step=side==='P'?-width:width;
  const wing=strike+step, type=side==='P'?'put':'call';
  const quotes=new Map(chain.quotes.filter(q=>q.side===side).map(q=>[q.strike,q]));
  const short=quotes.get(strike)?.symbol,long=quotes.get(wing)?.symbol;
  if(short&&long)return {short,long};
  const missing=[!short&&'short '+strike,!long&&'long '+wing].filter(Boolean).join(' and ');
  const choices=[];
  for(const [k,q] of quotes){
    const next=quotes.get(k+step);
    if(!next)continue;
    try{
      const p=validate(chain,q.symbol,next.symbol,now);
      if(p.credit>0&&p.debit<p.width)choices.push(k);
    }catch{continue;}
  }
  const nearby=choices.sort((a,b)=>Math.abs(a-strike)-Math.abs(b-strike)||a-b)
    .slice(0,3).map(k=>k+' / '+(k+step));
  throw Error('Requested '+type+' spread '+strike+' / '+wing+' ('+width+' pts). No quote for '+missing+
    ' in this snapshot. '+(nearby.length?'Nearby quoted pairs at this width: '+nearby.join(', ')+'.':'Refresh quotes to check again.'));
}
