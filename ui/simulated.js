'use strict';
// Paper-only adapter. No IPC, broker references, storage or background tasks.
// Amounts in account cents, one SPXW vertical is one short and one long contract.
const paperPresets=[1.5,2,2.5,3,3.5,4];
function paperMultiple(value){
  const n=Number(value);
  if(!/^\d+(?:\.\d{1,2})?$/.test(String(value))||n<=1||!Number.isSafeInteger(Math.round(n*100)))
    throw Error('Enter a stop multiple above 1× with up to two decimal places.');
  return n;
}
function paperTrigger(gross,filled,multiple){
  // Work in hundredths of a multiple so exact nickel boundaries stay exact.
  const scaled=gross*Math.round(multiple*100);
  if(!Number.isSafeInteger(scaled))throw Error('Stop multiple is too large.');
  return Math.ceil(scaled/(50000*filled))*500;
}
function shadowLevels(o){
  return {
    target:o.take===100?null:o.legacyTarget?Math.floor(o.gross*(100-o.take)/(50000*o.filled))*500:captureDebit(o.gross,o.filled,o.take),
    stop:paperTrigger(o.gross,o.filled,o.stop)
  };
}

function paperExitIssue(o){
  if(!o.take)return '';
  const {target,stop}=shadowLevels({...o,gross:o.limit,filled:1});
  const pts=n=>(n/10000).toFixed(2);
  const cap=o.stopCap??(stop+(o.buffer??0));
  if(stop>=o.width)
    return o.stop+'× '+pts(o.limit)+' credit gives a '+pts(stop)+' pt stop after rounding. It must be below the '+pts(o.width)+' pt width. Lower the stop multiple or change the spread.';
  if(o.stopCap!=null&&(cap%500||cap<stop||cap>=o.width))
    return 'Fixed stop limit '+pts(cap)+' must be at least '+pts(stop)+' and below '+pts(o.width)+' pts in 0.05 steps. Clear the override to use the trigger.';
  if(!o.marketStop&&cap>=o.width)
    return 'Stop '+pts(stop)+' plus buffer '+pts(o.buffer)+' gives '+pts(cap)+' pts. Reduce the buffer to stay below the '+pts(o.width)+' pt width.';
  if(target!==null&&target<500)return 'No positive capture fits this credit. Minimum buyback is 0.05 pts. Use 100 for stop only or 0 for manual exits.';
  return '';
}

function paperCosts(o,qty,closing,buyPrice){
  const waiver=closing && o.waive!==false && Number.isFinite(buyPrice) && buyPrice<=500;
  const contracts=qty*2;
  // Supplemental rates are millionths of a dollar. Round per fill and component.
  return (contracts-(waiver?qty:0))*(o.fee??0)+
    Math.round((o.exchange??0)*contracts/10000)+Math.round((o.regulatory??0)*contracts/10000)+
    Math.round((o.saleFee??0)*qty/10000);
}

function paperTotals(o,mark){
  const n=o.filled-o.closed;
  const entryFees=o.entryFees??o.filled*2*(o.fee??0);
  const exitFees=o.exitFees??o.closed*2*(o.fee??0);
  const ledger=spreadLedger({...o,entryFees,exitFees},mark);
  if(o.kind==='RIC'){
    const pending=o.phase==='Working'?(o.qty-o.filled)*o.limit:0;
    return {...ledger,reserve:pending-ledger.basis};
  }
  const reserve=n*o.width-ledger.basis+(o.phase==='Working'?
    (o.qty-o.filled)*(o.width-(o.market?0:o.limit)):0);
  return {...ledger,reserve};
}

function paperStopLoss(o,debit){
  const qty=o.filled-o.closed;
  const ledger=paperTotals(o,debit);
  return {gross:-ledger.unrealized,net:-ledger.unrealizedNet+paperCosts(o,qty,true,debit)};
}

function paperLossBudget(total,pnl){
  const used=Math.max(0,-pnl);
  return {used,remaining:Math.max(0,total-used)};
}

function paperEntriesUsed(day,order,date){
  const archived=day?.date===date?day.trades:0;
  if(!Number.isSafeInteger(archived)||archived<0)return null;
  return archived+(order?.date===date&&order.filled>0?1:0);
}
function paperEntryMessage(used,limit){
  return 'Daily entry limit reached · '+used+' of '+limit+' used today. Increase “Paper entries per day” in Risk Settings or wait until the next trading day.';
}
function paperEntryGuard(o,day){
  if(!o.parity)return;
  if(o.market||!Number.isSafeInteger(o.limit)||o.limit<500||o.limit%500||o.limit>=o.width||
     !Number.isInteger(o.qty)||o.qty<1||o.qty>30)
    throw Error('Paper requires a DAY credit limit and 1–30 spreads.');
  if(!Number.isSafeInteger(o.dayLoss)||o.dayLoss<=0||o.dayLoss>10000000000||
     !Number.isInteger(o.dayTrades)||o.dayTrades<1||o.dayTrades>10000)
    throw Error('Set Paper daily loss and entry limits first.');
  const daily=day?.date===o.date?day:{trades:0,pnl:0};
  if(!Number.isSafeInteger(daily.trades)||daily.trades<0||!Number.isSafeInteger(daily.pnl))
    throw Error('Paper daily totals unavailable.');
  if(daily.trades>=o.dayTrades)throw Error(paperEntryMessage(daily.trades,o.dayTrades));
  const risk=(o.width-o.limit+(o.feeReserve??0))*o.qty;
  if(risk>o.cap||risk>paperLossBudget(o.dayLoss,daily.pnl).remaining)
    throw Error('Maximum loss exceeds your remaining Paper budget.');
}

// The only active ticket blocks new entries until archived. Commit its daily
// effect with the archive, never on quote refresh or on restored partial fills.
function paperDay(day,o){
  if(!o.filled)return day;
  if(o.closed!==o.filled)throw Error('Close the remaining spreads first.');
  const prior=day?.date===o.date?day:{date:o.date,trades:0,pnl:0};
  return {date:o.date,trades:prior.trades+1,pnl:prior.pnl+o.gross-o.paid};
}

function paperClose(o,qty,limit,p,now,reason='Manual'){
  if(o.parity&&limit===null)throw Error('Paper requires a debit limit.');
  if(o.phase!=='Open'||!Number.isInteger(qty)||qty<1||qty>o.filled-o.closed)
    throw Error('Choose a whole number of open spreads.');
  if(limit!==null&&(!Number.isSafeInteger(limit)||limit<500||limit%500||limit>=o.width))
    throw Error('Choose a closing debit below width in 0.05 steps.');
  delete o.pendingStop;
  if(reason==='Manual'){o.take=0;delete o.schedule;}
  Object.assign(o,{phase:'Closing',reason,closeMarket:limit===null,maxDebit:limit,
    closeStart:o.closed,closeTo:o.closed+qty,st:p.shortTime,lt:p.longTime,ready:now+(o.delay??0)});
}

// Existing orders without a stored mode keep their original natural-debit stop.
function paperTriggerMode(o){
  return ['Mid','Confirmed'].includes(o.triggerMode)?o.triggerMode:'Natural';
}
function paperStopMark(o,p){
  return paperTriggerMode(o)==='Natural'?p.debit:(p.credit+p.debit)/2;
}
function paperQuote(o,p,time,kind,quantity,price){
  const {shortTime,longTime,shortBid,shortAsk,longBid,longAsk,credit,debit}=p;
  return {time,kind,quantity,price,shortTime,longTime,shortBid,shortAsk,longBid,longAsk,
    credit,debit,mid:(credit+debit)/2,mode:paperTriggerMode(o)};
}
function recordPaperQuotes(o,...rows){
  // The caller stages a shallow copy until journal persistence succeeds.
  o.quoteLog=[...(o.quoteLog??[]),...rows];
}

function shadowTick(o,p,now=Math.max(p.shortTime,p.longTime)){
  if(o.take===100&&o.schedule?.minutes){
    const {day,minute}=exchangeClock(now);
    const end=spxwClose(day);
    if(!end||o.schedule.day!==day||minute<570||minute>=end)return;
  }
  const first=o.pendingStop;
  delete o.pendingStop;
  if(!['Working','Open','Closing'].includes(o.phase)||p.shortTime<=o.st||p.longTime<=o.lt||
    Math.min(p.shortTime,p.longTime)<(o.ready??0)||Math.max(p.shortTime,p.longTime)>now||
    now-Math.min(p.shortTime,p.longTime)>=15000||Math.abs(p.shortTime-p.longTime)>3000||
    p.shortId!==o.short||p.longId!==o.long||p.width!==o.width||
    !(p.debit>0&&p.debit<o.width&&p.credit<=p.debit))return;
  o.st=p.shortTime;o.lt=p.longTime;
  const entryTick=o.phase==='Working';
  const closing=o.phase==='Closing';
  if(closing||o.phase==='Working'){
    const size=closing?p.closeSize:p.entrySize;
    const n=Math.min((closing?(o.closeTo??o.filled)-o.closed:o.qty-o.filled),o.batch,size??o.batch);
    o.liquidity=size==null?'Modeled size':'Displayed size capped at '+o.batch;
    if(!Number.isSafeInteger(n)||n<=0)return;
    const price=closing?p.debit+(o.impact??0):p.credit-(o.impact??0);
    if(!(price>0&&price<o.width))return;
    if(closing){
      if(!o.closeMarket&&price>o.maxDebit)return;
      recordPaperQuotes(o,paperQuote(o,p,now,'Exit fill',n,price));
      o.exitFees=(o.exitFees??o.closed*2*(o.fee??0))+paperCosts(o,n,true,p.shortAsk+(o.impact??0));
      o.closed+=n;o.paid+=n*price;
      o.slip+=n*(price-(p.credit+p.debit)/2);
      if(o.closed===o.filled)o.phase='Closed';
      else if(o.closed===o.closeTo){o.phase='Open';o.reason='Partial close · manual exits';o.take=0;}
      return;
    }
    if(!o.market&&price<o.limit)return;
    if((o.filled+n)*(o.width+(o.feeReserve??0))-o.gross-n*price>o.cap){
      o.phase=o.filled?'Open':'Canceled';o.reason='Entry remainder rejected · loss cap exceeded';o.take=0;return;
    }
    recordPaperQuotes(o,paperQuote(o,p,now,'Entry fill',n,price));
    o.entryFees=(o.entryFees??o.filled*2*(o.fee??0))+paperCosts(o,n,false);
    o.filled+=n;o.gross+=n*price;
    o.slip+=n*(o.mid-price);
    if(o.filled===o.qty)o.phase='Open';
  }
  if(o.phase==='Open'&&o.take){
    const {target,stop}=shadowLevels(o);
    const cap=o.stopCap??(stop+(o.buffer??0));
    if((target!==null&&target<500)||cap<stop||cap>=o.width){o.take=0;o.reason='Exit limits incompatible with fills · manual only';return;}
    const profit=target!==null&&p.debit<=target,mark=paperStopMark(o,p);
    // A due schedule competes with the stop for one transition to Closing.
    const due=o.take===100&&scheduleDue(o.schedule,now);
    const auto=due&&o.schedule.cap==='auto';
    if(due&&((!auto&&!Number.isSafeInteger(o.schedule.cap))||o.marketStop))throw Error('Check the scheduled plan.');
    const confirmedStop=paperTriggerMode(o)!=='Confirmed'||(first&&now-first.time<5000&&now>=first.time);
    if(due&&(mark<stop||!confirmedStop)){
      // Also accept the earlier Paper-only preview's explicit auto marker.
      const authorized=(auto?scheduledCeiling(o.width/100):o.schedule.cap)*100;
      if(o.schedule.day!==o.date.replaceAll('-','').slice(2)||!Number.isSafeInteger(authorized)||
        authorized<500||authorized%500||authorized>=o.width||now-Math.min(p.shortTime,p.longTime)>=5000||
        Math.abs(p.shortTime-p.longTime)>1500)throw Error('Scheduled exit unconfirmed. Check the cap and quotes.');
      const limit=Math.min(authorized,Math.ceil(p.debit/500)*500);
      paperClose(o,o.filled-o.closed,limit,p,now,'Scheduled');
      recordPaperQuotes(o,paperQuote(o,p,now,'Scheduled trigger',0,limit));
      return;
    }
    if(!profit&&mark<stop)return;
    const confirmed=!profit&&paperTriggerMode(o)==='Confirmed';
    if(confirmed&&(!first||now-first.time>=5000||now<first.time)){
      o.pendingStop=paperQuote(o,p,now,'Stop check 1/2',0,mark);
      return;
    }
    const price=profit?p.debit:mark;
    paperClose(o,o.filled-o.closed,profit?target:o.marketStop&&!o.parity?null:cap,p,now,profit?'Target':'Stop');
    o.exitEvent={kind:o.reason,time:now,level:profit?target:stop,debit:p.debit,price,atEntry:entryTick};
    const event=paperQuote(o,p,now,o.reason+' trigger',0,price);
    recordPaperQuotes(o,...(confirmed?[first,event]:[event]));
  }
}

// Ending quote checks never supplies a settlement price. Unknown calendars
// keep the prior next-day rule even after monitoring stops at the usual close.
function paperExpiry(date,now=Date.now()){
  if(!/^20\d{2}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(now))return null;
  const {day,minute}=exchangeClock(now);
  const today='20'+day.slice(0,2)+'-'+day.slice(2,4)+'-'+day.slice(4);
  if(date<today)return 'expired';
  if(date!==today)return null;
  const end=spxwClose(day);
  if(minute<(end??960))return null;
  return end?'expired':'unconfirmed';
}

// Only a matching whole-strike SPXW vertical can settle automatically.
// Both OCC dates, side, direction and spread width must match the journal.
function paperSettlementPair(o){
  const day=o.date.replaceAll('-','').slice(2);
  const leg=id=>/^SPXW  (\d{6})([CP])(\d{5})000$/.exec(id);
  const a=leg(o.short),b=leg(o.long);
  if(!a||!b||a[1]!==day||b[1]!==day||a[2]!==b[2]||!spxwClose(day))return false;
  const width=(Number(b[3])-Number(a[3]))*(a[2]==='C'?1:-1);
  return Number(a[3])>0&&Number(b[3])>0&&width>0&&width*10000===o.width;
}

function settlePaper(o,level,now){
  if(paperExpiry(o.date,now)!=='expired'||!Number.isSafeInteger(level)||level<=0||level>9999999||o.closed>=o.filled)
    throw Error('Enter the official SPX closing level once published for this expiration.');
  const strike=Number(o.short.slice(13))/10;
  const intrinsic=(level-strike)*(o.short[12]==='C'?100:-100);
  const debit=Math.min(o.width,Math.max(0,intrinsic));
  if(!Number.isSafeInteger(debit))throw Error('Invalid strike.');
  o.exitFees??=o.closed*2*o.fee;
  o.paid+=(o.filled-o.closed)*debit;
  o.closed=o.filled;o.phase='Closed';o.reason='Cash settlement at '+(level/100).toFixed(2);
}

// Information only. Work from the same snapshot and pre-tick timestamps as
// the simulator. A suggested limit never consumes displayed size or fills.
function paperFillInfo(o,p,previous=o){
  const opening=o.phase==='Working';
  const credit=opening!==(o.kind==='RIC');
  const limit=opening?o.limit:o.kind?o.closeLimit:o.maxDebit;
  const natural=o.kind?(opening?p.entry:p.exit):(opening?p.credit:p.debit);
  const impact=o.impact??0;
  const price=natural+(credit?-impact:impact);
  const gap=credit?limit-price:price-limit;
  const size=opening?p.entrySize:p.closeSize;
  const remaining=opening?o.qty-o.filled:(o.closeTo??o.filled)-o.closed;
  const batch=Math.min(remaining,o.batch,size??o.batch);
  const times=o.kind?p.times:[p.shortTime,p.longTime];
  const prior=o.kind?previous.times:[previous.st,previous.lt];
  const unit=credit?'credit':'debit';
  const pts=v=>(v/10000).toFixed(2);
  const parts=['Natural '+unit+' '+pts(natural)];
  if(!o.kind)parts.push(opening?'Short bid '+pts(p.shortBid)+' − long ask '+pts(p.longAsk):
    'Short ask '+pts(p.shortAsk)+' − long bid '+pts(p.longBid));
  if(impact)parts.push('After '+pts(impact)+' slippage '+pts(price));
  let suggestion=null;
  const valid=price>0&&price<o.width&&(o.kind||(p.debit>0&&p.debit<o.width&&p.credit<=p.debit));
  if(!valid)parts.push('Price outside fill bounds');
  else if(gap>0){
    parts.push(pts(gap)+(credit?' below minimum':' above maximum'));
    const nickel=(credit?Math.floor:Math.ceil)(price/500)*500;
    if(nickel>=500&&nickel<o.width&&nickel!==limit&&batch>0)suggestion=nickel;
    else if(nickel<500||nickel>=o.width)parts.push('No eligible nickel limit');
  }else parts.push('Price meets limit');
  if(size===0)parts.push('No displayed size');
  else if(batch>0)parts.push('Up to '+batch+' per check'+(size==null?' · Modeled size':''));
  if(previous.phase!==o.phase||times.some(t=>t<(o.ready??0)))parts.push('Waiting for quotes after the order delay');
  else if(times.some((t,i)=>t<=prior[i]))parts.push('Waiting for newer quotes on '+(o.kind?'all four legs':'both legs'));
  else if(valid&&gap<=0&&batch>0)parts.push('Waiting for the next eligible check');
  return {text:parts.join(' · '),suggestion,unit};
}
