'use strict';
function contractCost(value){
  if(!/^\d{1,2}(\.\d{1,2})?$/.test(value))throw Error('Enter estimated cost per contract from 0 to 99.99.');
  return Math.round(Number(value)*100);
}
// Account cents. Closest positive nickel below average entry, ties toward a higher debit.
function captureDebit(gross,qty,take){
  if(!take||qty<=0||gross<=500*qty)return 0;
  const step=500*qty;
  return 500*Math.min(Math.floor((gross-1)/step),Math.max(1,Math.round(gross*(100-take)/(100*step))));
}
function quoteIssue(p){
  if(p.credit<=0)return 'No positive natural credit.';
  if(p.debit>=p.width)return 'Closing debit '+(p.debit/10000).toFixed(2)+' pts must be below the '+(p.width/10000).toFixed(2)+' pt width. Entry blocked. Refresh or choose another pair.';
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
  const price=field('Price');
  price.readOnly=field('Pricing').value!=='Custom';
  price.placeholder=price.readOnly?'Auto':'Required';
  price.value='';
}
function entryCredit(field,pair){
  const mode=field('Pricing').value, price=field('Price');
  let limit;
  if(mode==='Custom'){
    if(!/^(?:[0-9]+|[0-9]*[.][0-9]{1,2})$/.test(price.value))throw Error('Enter a custom credit in 0.05-point steps.');
    limit=Math.round(Number(price.value)*10000);
  }else{
    if(mode!=='Mid'&&mode!=='Natural')throw Error('Choose entry pricing.');
    const raw=mode==='Mid'?(pair.credit+pair.debit)/2:pair.credit;
    limit=Math.ceil(raw/500)*500;
    if(!Number.isSafeInteger(limit)||limit<=0||limit>=pair.width)
      throw Error((mode==='Mid'?'Midpoint':'Natural')+' quote '+(raw/10000).toFixed(3)+' pts cannot produce a valid limit for a '+pair.width/10000+'-point spread. Refresh or choose another pair.');
  }
  if(!Number.isSafeInteger(limit)||limit<500||limit%500||limit>=pair.width)
    throw Error('Use a positive credit below the width in 0.05-point steps.');
  if(mode!=='Custom')price.value=(limit/10000).toFixed(2);
  return limit;
}

// Premium, width, budgets and fees in account cents. A nickel is $5 per spread.
function ticketRisk({qty,width,limit,fees,trigger,buffer=0,cap,daily,power,trades,market=false,marketStop=false}){
  const loss=width-limit, netRisk=loss+fees;
  if(![qty,width,limit,fees,trigger,buffer,cap].every(Number.isSafeInteger)||qty<1||qty>30||
     limit<=0||loss<=0||fees<0||cap<=0)throw Error('Enter a positive trade limit and valid credit.');
  const unit=(market?width:loss)+fees;
  const ceilings=[[30,'Order size'],[Math.floor(cap/unit),'Per-trade limit'],
    [Math.floor(daily/unit),'Daily budget'],[Math.floor(power/unit),'Buying power or equity'],[trades>0?30:0,'Daily entry limit']];
  const [count,reason]=ceilings.sort((a,b)=>a[0]-b[0])[0];
  const max=Math.max(0,count);
  if(![daily,power,trades].every(Number.isSafeInteger))throw Error('Refresh balances and set daily risk limits.');
  const stopCap=trigger&&!marketStop?trigger+buffer:null;
  const error=trigger&&(trigger>=width||stopCap>=width||buffer<0||buffer%500)?
    'Keep the stop below spread width. Use $0.05 steps.':
    qty>max?reason+' exceeded. '+(max?'Reduce to '+max+' or fewer spreads.':'Choose a smaller risk or wait.'):'';
  return {max,error,limitedBy:qty>max?reason:null,stopCap,fees:fees*qty,profit:limit*qty,loss:loss*qty,
    net:(limit-fees)*qty,risk:netRisk*qty,ror:100*(limit-fees)/netRisk,
    stop:trigger?(trigger-limit)*qty:null};
}
function stopOptions(field,paperOnly){
  const enabled=Number(field('Take').value)>0;
  const mode=field('Execution'), market=mode.value==='Market';
  field('ExecutionRow').hidden=!enabled;
  if(mode.options)mode.options[2].disabled=!paperOnly;
  field('BufferRow').hidden=!enabled||mode.value!=='Buffered';
  if(!enabled)return {buffer:0,marketStop:false};
  if(market&&!paperOnly)throw Error('Choose Limit or Buffered Limit for Live parity.');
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
    ' · Max closing debit '+(r.stopCap/10000).toFixed(2)+' pts per spread at this credit. Limits may not fill.'):'';
  field('Violation').textContent=r?.error||'';
  if(r?.error)throw Error(r.error);
}

// Entry polling is separate from position monitoring. Only schedule after completion.
function entryRefresh(field,available,fetch){
  const toggle=field('Auto'),badge=field('Age');
  let timer,clock,busy=false,frozen=false,stamp=0;
  function age(){
    clearTimeout(clock);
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
    if(!busy&&!frozen&&toggle.checked&&available())timer=setTimeout(()=>run(true),5000);
  }
  async function run(auto=false){
    if(busy||frozen||!available()||(auto&&!toggle.checked))return;
    busy=true;
    clearTimeout(timer);
    try{await fetch(auto);}
    finally{busy=false;schedule();}
  }
  toggle.onchange=()=>{schedule();if(toggle.checked)run(true);};
  return {run,schedule,mark(time=0){stamp=time;age();},
    freeze(value){if(frozen!==value){frozen=value;schedule();}},
    reset(){stamp=0;frozen=false;schedule();}};
}
