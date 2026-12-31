'use strict';
// Expiring SPXW only. Cboe US options holiday calendar, mirrored in schedule.rs.
// Caps use hundredths of a point, including on the Paper journal.
function spxwClose(day){
  if(!/^2[67]\d{4}$/.test(day))return null;
  const iso='20'+day.slice(0,2)+'-'+day.slice(2,4)+'-'+day.slice(4);
  const date=new Date(iso+'T12:00:00Z');
  if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==iso)return null;
  if([0,6].includes(date.getUTCDay())||
    ['260101','260119','260216','260403','260525','260619','260703','260907','261126','261225',
     '270101','270118','270215','270326','270531','270618','270705','270906','271125','271224'].includes(day))return 0;
  return ['261127','261224','271126'].includes(day)?780:960;
}
function exchangeClock(now=Date.now()){
  const fmt=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'2-digit',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const f=Object.fromEntries(fmt.formatToParts(now).map(p=>[p.type,p.value]));
  return {day:f.year+f.month+f.day,minute:Number(f.hour)*60+Number(f.minute)};
}
function exitTime(day,minutes){
  if(!minutes)return 'Hold through expiration';
  const end=spxwClose(day);
  if(!end)return 'Session unavailable';
  const time=end-minutes;
  return (Math.floor(time/60)%12||12)+':'+String(time%60).padStart(2,'0')+' PM ET';
}
function scheduleText(s){
  if(!s?.minutes)return 'Hold through expiration · Stop only';
  const pricing='Auto limit from fresh natural debit'+(s.cap==='auto'?'':' · Max '+(s.cap/100).toFixed(2)+' pts');
  return 'Scheduled '+exitTime(s.day,s.minutes)+' · '+pricing+' · DAY limit may not fill';
}
function showSchedule(field,take,day=exchangeClock().day){
  field('ScheduleRow').hidden=take!==100;
  const select=field('Schedule');
  field('TimeCapRow').hidden=take!==100||select.value==='0';
  if(take===100&&select.options){
    for(const option of select.options)option.textContent=exitTime(day,Number(option.value));
  }
}
// Both journals and native review use integer hundredths. The ceiling is
// distinct from the limit, which is priced at trigger time using fresh legs.
function scheduledCeiling(width){
  if(!Number.isSafeInteger(width)||width<=5)throw Error('Check the spread width.');
  return Math.floor((width-1)/5)*5;
}
function scheduledCapInput(plan,width){
  if(!plan?.minutes||plan.cap==='auto'||plan.cap===scheduledCeiling(width))return '';
  return (plan.cap/100).toFixed(2);
}
function readSchedule(field,take,width,day=exchangeClock().day){
  if(take!==100)return null;
  const value=field('Schedule').value;
  if(value==='0')return {day,minutes:0,cap:0};
  if(!['30','20','15','10'].includes(value)||!spxwClose(day))
    throw Error('Scheduled exit unavailable. Verify the exchange session or select hold.');
  const input=field('TimeCap'),raw=input.value;
  // A number input can report an empty string while the user is typing invalid text.
  if(input.validity?.badInput)throw Error('Enter a valid scheduled debit.');
  const ceiling=scheduledCeiling(width);
  if(raw==='')return {day,minutes:Number(value),cap:ceiling};
  const cap=Math.round(Number(raw)*100);
  if(!/^(?:\d+|\d*\.\d{1,2})$/.test(raw)||!Number.isSafeInteger(cap)||cap<5||cap%5||cap>ceiling)
    throw Error('Leave blank for Auto or enter a maximum debit below width in 0.05-point steps.');
  return {day,minutes:Number(value),cap};
}
function scheduleDue(s,now){
  if(!s?.minutes)return false;
  const {day,minute}=exchangeClock(now),end=spxwClose(day);
  return s.day===day&&[10,15,20,30].includes(s.minutes)&&!!end&&minute>=end-s.minutes&&minute<end;
}

// Accept only the native allowlist. Never display arbitrary adapter text.
function quoteLimit(error){
  const value=typeof error==='string'?error:error?.message;
  if(typeof value!=='string')return null;
  const match=/^Rate limited\. (Schwab|Quote provider|Local cooldown)\. Retry in ([1-9]\d{0,9}) seconds\.$/.exec(value);
  if(!match||Number(match[2])>4294967295)return null;
  const local=match[1]==='Local cooldown',seconds=Number(match[2]);
  return {local,seconds,known:match[1]!=='Quote provider',label:local?'Local quote cooldown.':match[1]+' rate limited.'};
}

function quoteFailure(error){
  const message=typeof error==='string'?error:error?.message;
  const limit=quoteLimit(error);
  if(limit)return limit.label+' Retry in '+limit.seconds+'s.';
  const safe=[
    'Waiting for provider authorization renewal.',
    'Quote provider rejected authorization.',
    'Two-contract quote request timed out.',
    'Four-contract quote request timed out.',
    'Incomplete or invalid four-contract response.',
    invalidCondorStrikes,
    'Quote provider connection lost.',
    'Quote provider returned a server error.',
    'Incomplete or invalid two-contract response.',
    'Quote provider version mismatch.',

    'Rate limited. Wait before refreshing.',
    'Quote provider temporarily unavailable. Retry in 30 seconds.',
    'No eligible same-day PM quotes within 60 seconds. Check market hours and data access.',
    'Duplicate SPXW series. Snapshot discarded.',
    'Expected an undelayed $SPX chain with explicit status.',
    'Session date changed. Refresh again.',
    'Market feed disconnected or timed out.',
    'Unconfirmed option pair. Check data access and contract symbols.',
    'Quotes stale or out of sync.',
    'Check market-data authorization.',
    'Quote rate limited.',
    'Quote provider temporarily unavailable.',
    'Incomplete snapshot','Snapshot exceeds the size limit.','Unexpected market response',
    'Market data unavailable.','Check dedicated market-data authorization.'
  ];
  return safe.includes(message)?message:'Quote request failed. Refresh and check Connection details.';
}
function contractCost(value){
  if(!/^\d{1,2}(\.\d{1,2})?$/.test(value))throw Error('Enter estimated cost per contract from 0 to 99.99.');
  return Math.round(Number(value)*100);
}
// Account cents. Closest positive nickel below average entry, ties toward a higher debit.
function captureDebit(gross,qty,take){
  if(!take||take===100||qty<=0||gross<=500*qty)return 0;
  const step=500*qty;
  return 500*Math.min(Math.floor((gross-1)/step),Math.max(1,Math.round(gross*(100-take)/(100*step))));
}
function quoteIssue(p){
  if(p.credit<=0)return 'No positive natural credit.';
  if(p.debit>=p.width)return 'Closing debit '+(p.debit/10000).toFixed(2)+' pts must be below the '+(p.width/10000).toFixed(2)+' pt width. Choose another pair under Nearby OTM spreads.';
  return '';
}
function costPreview(pair,limit,qty,take,fee,extra=0){
  const fees=fee*4*qty+extra;
  const target=captureDebit(limit,1,take);
  const slip=((pair.credit+pair.debit)/2-limit)*qty;
  return 'Est. round trip '+dollars(fees)+' · '+(take?'Net at target ':'Net at zero debit ')+
    (take&&target<500?'unavailable':dollars((limit-target)*qty-fees))+
    ' · '+(slip<0?'Improvement':'Slippage')+' vs quote mid at entry limit '+dollars(Math.abs(slip));
}

// Account cents per spread. Never substitute an automatic limit for invalid input.
function setEntryMode(field){
  const pricing=field('Pricing'),packageOrder=['IC','RIC'].includes(field('Side')?.value);
  for(const option of Array.from(pricing.options??[])){
    if(isOffset(option.value))option.disabled=option.hidden=packageOrder;
  }
  if(packageOrder&&isOffset(pricing.value))pricing.value='Mid';
  const price=field('Price');
  price.readOnly=field('Pricing').value!=='Custom';
  price.placeholder=price.readOnly?'Auto':'Required';
  price.value='';
}
function isOffset(mode){return mode==='Mid5'||mode==='Mid10';}
function entryCredit(field,pair){
  const mode=field('Pricing').value, price=field('Price');
  let limit;
  if(mode==='Custom'){
    if(!/^(?:[0-9]+|[0-9]*[.][0-9]{1,2})$/.test(price.value))throw Error('Enter a custom credit in 0.05-point steps.');
    limit=Math.round(Number(price.value)*10000);
  }else{
    if(mode!=='Mid'&&mode!=='Natural'&&!isOffset(mode))throw Error('Choose entry pricing.');
    const raw=mode==='Natural'?pair.credit:(pair.credit+pair.debit)/2;
    limit=Math.ceil(raw/500)*500;
    if(isOffset(mode)){
      if(!(pair.credit>0&&pair.debit>=pair.credit&&pair.debit<pair.width))throw Error('Check spread quotes.');
      // Step from the actual rounded midpoint limit, never through natural.
      limit=Math.max(Math.ceil(pair.credit/500)*500,limit-(mode==='Mid5'?500:1000));
    }
    if(!Number.isSafeInteger(limit)||limit<=0||limit>=pair.width)
      throw Error((mode==='Natural'?'Natural':'Midpoint')+' quote '+(raw/10000).toFixed(3)+' pts cannot produce a valid limit for a '+pair.width/10000+'-point spread. Refresh or choose another pair.');
  }
  if(!Number.isSafeInteger(limit)||limit<500||limit%500||limit>=pair.width)
    throw Error('Use a positive credit below the width in 0.05-point steps.');
  if(mode!=='Custom')price.value=(limit/10000).toFixed(2);
  return limit;
}

// Premium, width, budgets and fees in account cents. A nickel is $5 per spread.
function ticketRisk({qty,width,limit,fees,trigger,buffer=0,cap,daily,power,trades,equity=power,fullWidth=false,market=false,marketStop=false}){
  const loss=width-limit, netRisk=loss+fees;
  if(![qty,width,limit,fees,trigger,buffer,cap].every(Number.isSafeInteger)||qty<1||qty>30||
     limit<=0||loss<=0||fees<0||cap<=0)throw Error('Enter a positive trade limit and valid credit.');
  const unit=(market?width:loss)+fees;
  const ceilings=[[30,'Order size'],[Math.floor(cap/unit),'Per-trade limit'],
    [Math.floor(daily/unit),'Daily budget'],[Math.min(Math.floor(power/(fullWidth?width+fees:unit)),Math.floor(equity/unit)),'Buying power or equity'],[trades>0?30:0,'Daily entry limit']];
  const [count,reason]=ceilings.sort((a,b)=>a[0]-b[0])[0];
  const max=Math.max(0,count);
  if(![daily,power,equity,trades].every(Number.isSafeInteger))throw Error('Refresh balances and set daily risk limits.');
  const stopCap=trigger&&!marketStop?trigger+buffer:null;
  const error=trigger&&(trigger>=width||stopCap>=width||buffer<0||buffer%500)?
    'Keep the stop below spread width. Use $0.05 steps.':
    qty>max?reason+' exceeded. '+(max?'Reduce to '+max+' or fewer spreads.':'Choose a smaller risk or wait.'):'';
  return {max,error,limitedBy:qty>max?reason:null,stopCap,fees:fees*qty,profit:limit*qty,loss:loss*qty,
    net:(limit-fees)*qty,risk:netRisk*qty,ror:100*(limit-fees)/netRisk,
    stop:trigger?(trigger-limit)*qty:null};
}
function stopOptions(field){
  const enabled=Number(field('Take').value)>0;
  const mode=field('Execution'), market=mode.value==='Market';
  field('ExecutionRow').hidden=!enabled;
  field('BufferRow').hidden=!enabled||mode.value!=='Buffered';
  if(!enabled)return {buffer:0,marketStop:false};
  if(market)throw Error('Choose Limit or Buffered Limit.');
  const b=mode.value==='Buffered'?Number(field('Buffer').value)*100:0;
  if(!Number.isFinite(b)||Math.abs(b-Math.round(b))>1e-6||Math.round(b)%5||mode.value==='Buffered'&&b<=0)
    throw Error('Enter a positive buffer in 0.05 point steps.');
  return {buffer:Math.round(b)*100,marketStop:market};
}
function riskView(field,r){
  const amounts=(net,gross)=>dollars(net)+' net · '+dollars(gross)+' gross';
  for(const [k,v] of Object.entries({Profit:r&&amounts(r.net,r.profit),Loss:r&&amounts(r.risk,r.loss),
    Estimate:r&&r.stop!==null?amounts(r.stop+r.fees,r.stop):null,
    Return:r&&r.ror.toFixed(2)+'% net',Maximum:r?.max}))field(k).textContent=v??'—';
  field('EstimateNote').textContent=r?'Round-trip costs '+dollars(r.fees)+(r.stop===null?' · Manual exits':
    r.stopCap===null?' · Market stop has no debit cap. Gaps can increase losses.':
    ' · Max stop debit '+(r.stopCap/10000).toFixed(2)+' pts per spread at this credit. Limits may not fill.'):'';
  field('Violation').textContent=r?.error||'';
  if(r?.error)throw Error(r.error);
}

// The legacy desk owns all unscoped browser data. Reserve distinct storage
// for future adapters without opening databases or registering a second feed.
function createBrokerDesk(id){
  if(id!=='schwab'&&id!=='alpaca')throw Error('Unknown broker.');
  const prefix=id==='schwab'?'thinkandwin':'thinkandwin.alpaca';
  const storage=Object.freeze({
    paper:prefix+'.shadow.v1',defaults:prefix+'.paper.defaults.v1',
    width:prefix+'.premium.width',delta:prefix+'.premium.delta',
    wide:prefix+'-premium-v1',narrow:prefix+'-premium-10-v1'
  });
  const routes=id==='schwab'?{snapshot:'schwab_snapshot',pair:'monitor_pair'}:null;
  let generation=0;
  function checkSource(data){
    // Older Schwab payloads are untagged. Never mix explicitly tagged quotes.
    for(const part of [data,data?.source,...(data?.quotes||[])]){
      if(!part||typeof part!=='object')continue;
      for(const key of ['broker','brokerId','broker_id','provider','providerId','provider_id']){
        if(Object.hasOwn(part,key)&&part[key]!==id)throw Error('Quote broker mismatch.');
      }
    }
    return data;
  }
  function pair(short,long){
    if(!routes)return Promise.reject('Broker unavailable.');
    // Protective quotes never wait for a browsing request or its cooldown.
    return window.__TAURI__.core.invoke(routes.pair,{short,long}).then(checkSource);
  }
  // Only discretionary browsing shares an in-flight request. No completed
  // snapshot is cached. Active pairs, review and order paths stay independent.
  let entryRetryAt=0,entrySlowUntil=0,entryInterval=5000;
  const entryFlights=new Map();
  function entryCadence(){return Date.now()<entrySlowUntil?entryInterval:5000;}
  function entryWait(){return Math.max(0,entryRetryAt-Date.now());}
  function entryPause(error,record=true){
    const limit=quoteLimit(error);
    const reason=quoteFailure(error);
    const rate=!!limit||reason==='Rate limited. Wait before refreshing.';
    const seconds=rate?(limit?.local?limit.seconds:Math.max(60,limit?.seconds||0)):
      reason==='Quote provider temporarily unavailable. Retry in 30 seconds.'?30:0;
    if(!seconds)return '';
    if(record||!entryWait()){
      const prior=entryRetryAt;
      entryRetryAt=Math.max(entryRetryAt,Date.now()+seconds*1000);
      if(rate){
        // Slow discretionary polling further on a new refusal during recovery.
        // A local countdown, or the same error observed by two callers, is not another refusal.
        if(Date.now()>=entrySlowUntil)entryInterval=10000;
        else if(!limit?.local&&Date.now()>=prior)entryInterval=Math.min(30000,entryInterval*2);
        entrySlowUntil=Math.max(entrySlowUntil,entryRetryAt+300000);
      }
    }
    return rate?(limit?.label||'Quote feed rate limited.'):'Quote provider temporarily unavailable.';
  }
  // Only a known upstream limit or an explicit remaining cooldown can
  // slow browsing from a pair rejection. Never delay the monitor itself.
  function notePairLimit(error){
    if(quoteLimit(error)?.known)entryPause(error);
  }
  function clearEntryFlight(){generation++;entryFlights.clear();}
  function requestEntryChain(strikes=null,benchmark=false){
    if(!routes)return Promise.reject("Broker unavailable.");
    if(entryWait())return Promise.reject('Local quote cooldown. Retry in '+Math.ceil(entryWait()/1000)+'s.');
    // A slow meter fetch must never become the ticket or monitor's quote source.
    const key=benchmark?'premium':strikes?strikes.join(','):'chain';
    // A pending full chain can satisfy a narrower request, never the reverse.
    const pending=entryFlights.get(key)||entryFlights.get('chain');
    if(pending)return pending;
    const issued=generation;
    const flight=window.__TAURI__.core.invoke(routes.snapshot,{strikes}).then(data=>{
      if(entryFlights.get(key)!==flight)throw 'Snapshot discarded after disconnect.';
      checkSource(data);
      window.premiumFeed?.seen(data);
      // Defer optional analytics until after the ticket receives its snapshot.
      if(!data?.targeted&&window.observePremium)setTimeout(()=>{if(issued===generation)window.observePremium(data);},0);
      return data;
    },error=>{
      entryPause(error);
      throw error;
    }).finally(()=>{if(entryFlights.get(key)===flight)entryFlights.delete(key);});
    entryFlights.set(key,flight);
    return flight;
  }
  return Object.freeze({id,storage,enabled:!!routes,pair,requestEntryChain,
    entryCadence,entryWait,entryPause,notePairLimit,clearEntryFlight,
    get slowUntil(){return entrySlowUntil;},get pending(){return entryFlights.size;}});
}
const schwabDesk=createBrokerDesk('schwab');
function entryCadence(){return schwabDesk.entryCadence();}
function entryWait(){return schwabDesk.entryWait();}
function entryPause(error,record=true){return schwabDesk.entryPause(error,record);}
function notePairLimit(error){schwabDesk.notePairLimit(error);}
function clearEntryFlight(){schwabDesk.clearEntryFlight();}
function requestEntryChain(strikes=null,benchmark=false){
  return schwabDesk.requestEntryChain(strikes,benchmark);
}
const invalidCondorStrikes='Enter four increasing SPXW strikes and positive whole-point wings.';
function manualStrikes(field){
  if(!['IC','RIC'].includes(field('Side').value)||field('Rule').value!=='manual')return null;
  const [p,c,pw,cw]=['Put','Call','PW','CW'].map(k=>Number(field(k).value));
  const strikes=[p-pw,p,c,c+cw];
  if(!strikes.every((k,i)=>Number.isSafeInteger(k)&&k>=1&&k<=99999&&(!i||k>strikes[i-1]))||
     pw>9999||cw>9999)throw invalidCondorStrikes;
  return strikes;
}
// Only fetch a missing benchmark chain after the desk has a working quote feed.
// Yield to ticket traffic and the entire rate-limit recovery period.
function premiumRefresh(enabled){
  let session='',due=0;
  function seen(data){
    if(!data?.date)return;
    if(session!==data.date){session=data.date;due=Date.now()+1000;}
    if(!data.targeted)due=Date.now()+60000;
  }
  async function tick(){
    const now=Date.now();
    if(window.liveExitPriority||!session||now<due||!enabled()||entryWait()||now<schwabDesk.slowUntil||schwabDesk.pending)return;
    const {day,minute}=exchangeClock(now);
    if(session!=='20'+day.slice(0,2)+'-'+day.slice(2,4)+'-'+day.slice(4)||
       minute<570||minute>=spxwClose(day))return;
    due=now+60000;
    try{await requestEntryChain(null,true);}
    catch{/* Shared backoff is recorded by requestEntryChain. Keep the last reading. */}
  }
  return {seen,tick,reset(){session='';due=0;}};
}
function entryRefresh(field,available,fetch){
  const remaining=entryWait;
  function pause(error){
    const label=entryPause(error,false);
    if(!label)return '';
    stamp=0;
    schedule();
    return label;
  }
  const toggle=field('Auto'),badge=field('Age');
  let timer,clock,busy=false,frozen=false,stamp=0;
  function age(){
    clearTimeout(clock);
    if(remaining()&&!frozen&&available()){
      badge.textContent=(toggle.checked?'Auto-retry in ':'Manual retry in ')+Math.ceil(remaining()/1000)+'s';
      if(badge.dataset)badge.dataset.fresh='false';
      clock=setTimeout(age,Math.min(1000,remaining()));
      return;
    }
    const seconds=Math.floor((Date.now()-stamp)/1000);
    const fresh=stamp&&seconds>=0&&seconds<15;
    badge.textContent=frozen?'Review paused refresh':!available()?'':!stamp?
      (toggle.checked?'Waiting for quotes':'Manual refresh'):
      !fresh?'Stale quotes':(toggle.checked?'● Live':'Manual')+' · Updated '+seconds+'s ago';
    if(badge.dataset)badge.dataset.fresh=String(Boolean(fresh&&!frozen&&available()&&toggle.checked));
    if(fresh&&!frozen&&available())clock=setTimeout(age,1000);
  }
  function schedule(){
    clearTimeout(timer);
    age();
    const interval=entryCadence();
    const cadence=field('Cadence');
    if(cadence)cadence.textContent=(interval/1000)+'s';
    if(!busy&&!frozen&&toggle.checked&&available())
      timer=setTimeout(()=>run(true),Math.min(2147483647,remaining()||interval));
  }
  async function run(auto=false,shared=false){
    if(busy||frozen||!available()||(auto&&!toggle.checked))return;
    if(remaining()){schedule();return;}
    if(auto&&window.liveExitPriority){
      stamp=0;schedule();
      badge.textContent='Auto-refresh paused · Live exits have priority';
      return;
    }
    busy=true;
    clearTimeout(timer);
    try{await fetch(auto,shared);}
    finally{busy=false;schedule();}
  }
  toggle.onchange=()=>{schedule();if(toggle.checked)run(true);};
  return {run,schedule,pause,mark(time=0){stamp=time;age();},
    freeze(value){if(frozen!==value){frozen=value;schedule();}},
    reset(){stamp=0;frozen=false;schedule();}};
}
