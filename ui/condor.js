'use strict';
// Shared package math and Paper simulation. Strikes ascend [outer put, inner put, inner call, outer call].
// Prices in account cents. Signed cash receipts let both directions share the ledger.
const condor = (() => {
  const point=10000, nickel=500;
  const day=date=>date.replaceAll('-','').slice(2);
  const sign=o=>o.kind==='RIC'?-1:1;
  const inRange=(v,min,max)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
  const symbol=(date,k,i)=>'SPXW  '+day(date)+(i<2?'P':'C')+String(k*1000).padStart(8,'0');
  const buys=(o,i)=>[0,3].includes(i)!==(o.kind==='RIC');
  const width=k=>Math.max(k[1]-k[0],k[3]-k[2])*point;
  function valid(o){
    return ['IC','RIC'].includes(o.kind)&&/^20\d\d-\d\d-\d\d$/.test(o.date)&&!!spxwClose(day(o.date))&&
      Array.isArray(o.strikes)&&o.strikes.length===4&&o.strikes.every((k,i)=>inRange(k,1,99999)&&
        (!i||k>o.strikes[i-1])&&o.legs?.[i]===symbol(o.date,k,i))&&o.legs.length===4&&width(o.strikes)===o.width;
  }
  function contracts(kind,date,strikes){
    const o={kind,date,strikes,legs:strikes.map((k,i)=>symbol(date,k,i)),width:width(strikes)};
    if(!valid(o))throw Error('Choose four increasing SPXW strikes with a common trading date.');
    return o;
  }
  const strictGap=1500, strictAge=5000;
  const paperAge=kind=>kind==='IC'?8000:strictAge;
  function fresh(rows,now,maxGap=strictGap,maxAge=strictAge){
    const times=rows.map(q=>q.time);
    const leg=i=>rows[i].strike+rows[i].side;
    const invalid=times.findIndex(t=>!Number.isSafeInteger(t));
    if(invalid>=0)throw Error(leg(invalid)+' has an invalid quote timestamp.');
    const oldest=Math.min(...times),newest=Math.max(...times);
    if(newest>now)throw Error(leg(times.indexOf(newest))+' quote is ahead of the local clock.');
    const first=leg(times.indexOf(oldest));
    if(now-oldest>=maxAge)throw Error(first+' quote is '+(now-oldest)+' ms old. Need under '+maxAge+' ms.');
    if(newest-oldest>maxGap)throw Error(first+' trails '+leg(times.indexOf(newest))+' by '+(newest-oldest)+' ms. Maximum gap is '+maxGap+' ms.');
    for(const q of rows){
      if(![q.bid,q.ask].every(x=>Number.isFinite(x)&&x>0&&x<=99999&&Math.abs(x*100-Math.round(x*100))<1e-6)||
        q.bid>q.ask||[q.bidSize,q.askSize].some(v=>v!=null&&!inRange(v,0,1000000)))
        throw Error('Invalid four-leg quote or size.');
    }
    return times;
  }
  function find(chain,k,i){
    const id=symbol(chain.date,k,i);
    const rows=chain.quotes.filter(q=>q.symbol===id);
    if(rows.length!==1||rows[0].strike!==k||rows[0].side!==id[12])
      throw Error('Missing or ambiguous '+k+id[12]+' quote. Refresh or change strikes.');
    return rows[0];
  }
  function select(kind,chain,{mode,put,call,pw,cw},now){
    const spot=chain.spot;
    if(![pw,cw].every(w=>inRange(w,1,9999)))throw Error('Use positive whole-point wing widths.');
    let em=null,atm=null;
    if(mode!=='manual'){
      if(!Number.isFinite(spot)||spot<=0)throw Error('Need an SPX level for automatic selection.');
      const nearest=(rows,score)=>rows.sort((a,b)=>score(a)-score(b)||a.strike-b.strike)[0];
      const choose=(side,value)=>{
        const dir=side==='P'?-1:1;
        const rows=chain.quotes.filter(q=>q.side===side&&(q.strike-spot)*dir>0);
        if(mode==='delta'&&value>0&&value<=50){
          const diff=q=>Math.abs(q.delta*100*dir-value);
          const q=nearest(rows.filter(q=>Number.isFinite(q.delta)&&q.delta*dir>0&&diff(q)<=Math.min(3,value/2)),diff);
          if(q)return q.strike;
        }else if(mode==='em'&&value>0&&value<=10){
          const target=spot+dir*em*value;
          const q=nearest(rows.filter(q=>(q.strike-target)*dir>=-1e-8),q=>Math.abs(q.strike-target));
          if(q)return q.strike;
        }
        throw Error('No matching OTM '+side+' strike. Check the selection and available quotes.');
      };
      if(mode==='em'){
        atm=nearest([...chain.quotes],q=>Math.abs(q.strike-spot))?.strike;
        if(!atm||Math.abs(atm-spot)>5)throw Error('ATM strikes unavailable.');
        const rows=[find(chain,atm,0),find(chain,atm,2)];
        fresh(rows,now);
        em=rows.reduce((v,q)=>v+(q.ask+q.bid)/2,0);
      }
      put=choose('P',put);call=choose('C',call);
    }
    return {...contracts(kind,chain.date,[put-pw,put,call,call+cw]),em,atm};
  }
  // Only the Paper desk can opt into the wider IC gap. Never infer the
  // policy from the visible tab, shared snapshot, or a saved ticket flag.
  function quote(o,chain,now){
    return pricePackage(o,chain,now,strictGap,strictAge);
  }
  function paperQuote(o,chain,now){
    return pricePackage(o,chain,now,o.kind==='IC'?5000:strictGap,paperAge(o.kind));
  }
  function pricePackage(o,chain,now,maxGap,maxAge){
    const clock=exchangeClock(now);
    if(!valid(o)||chain?.date!==o.date||clock.day!==day(o.date)||clock.minute<570||clock.minute>=spxwClose(clock.day)||
       !inRange(chain.received,now-maxAge+1,now))throw Error('Use fresh same-day SPXW quotes during the regular session.');
    const rows=o.strikes.map((k,i)=>find(chain,k,i));
    const times=fresh(rows,now,maxGap,maxAge);
    const px=(i,key)=>Math.round(rows[i][key]*100)*100;
    const side=(a,b)=>({bid:px(a,'bid')-px(b,'ask'),ask:px(a,'ask')-px(b,'bid')});
    const put=side(1,0),call=side(2,3);
    const bid=put.bid+call.bid,ask=put.ask+call.ask;
    if(bid<=0||ask>=o.width||bid>ask)throw Error('Need a positive four-leg bid and an ask below the wider wing.');
    const size=opening=>{
      const sizes=rows.map((q,i)=>q[buys(o,i)===opening?'askSize':'bidSize']).filter(v=>v!=null);
      return sizes.length?Math.min(...sizes):null;
    };
    return {times,rows,put,call,ageAtCheck:now-Math.min(...times),mid:(bid+ask)/2,entry:sign(o)>0?bid:ask,exit:sign(o)>0?ask:bid,
      entrySize:size(true),closeSize:size(false),shortTime:Math.min(...times),longTime:Math.max(...times)};
  }
  function limit(o,v){
    if(!inRange(v,nickel,o.width-nickel)||v%nickel)throw Error('Use a positive nickel limit below the wider wing.');
    return v;
  }
  function natural(o,v,opening){
    const credit=(sign(o)>0)===opening;
    return limit(o,Math.max(nickel,Math.min(o.width-nickel,(credit?Math.floor:Math.ceil)(v/nickel)*nickel)));
  }
  function plan(o){
    const {target,stop,sideStop,minutes}=o.plan;
    for(const n of [target,stop,sideStop])if(n!==null)limit(o,n);
    // A replacement plan for a scaled position belongs to the combined fills.
    const basis=(o.scaling||o.entries>1)&&o.filled?Math.abs(o.gross)/o.filled:o.limit;
    if((target!==null&&(target-basis)*sign(o)>=0)||(stop!==null&&(stop-basis)*sign(o)<=0)||
      (sideStop!==null&&sign(o)<0)||![0,10,15,20,30].includes(minutes))
      throw Error(sign(o)>0?'Set target below and stop above the entry credit.':'Set target above and stop below the entry debit.');
    return {day:day(o.date),minutes};
  }
  function fees(o,n,p=null){
    const waived=p&&o.waive?p.rows.filter((q,i)=>!buys(o,i)&&Math.round(q.ask*100)*100+o.impact<=500).length:0;
    return (4-waived)*n*o.fee+Math.round(4*n*o.exchange/10000)+
      Math.round(4*n*o.regulatory/10000)+Math.round(2*n*o.saleFee/10000);
  }
  function risk(o,dayState,power){
    plan(o);limit(o,o.limit);
    const d=dayState?.date===o.date?dayState:{trades:0,pnl:0};
    if(!inRange(o.dayLoss,1,1e10)||!inRange(o.dayTrades,1,10000)||!inRange(d.trades,0,1e6)||
       !Number.isSafeInteger(d.pnl)||!inRange(o.qty,1,30)||!inRange(o.batch,1,30))
      throw Error('Check the Paper daily budget, entries, quantity and batch size.');
    // Round fee components up per single contract package to cover split fills.
    const reserve=2*(4*o.fee+Math.ceil(4*o.exchange/10000)+Math.ceil(4*o.regulatory/10000)+Math.ceil(2*o.saleFee/10000));
    const profit=sign(o)>0?o.limit:o.width-o.limit;
    const r=ticketRisk({...o,limit:profit,fees:reserve,power,trigger:0,
      daily:paperLossBudget(o.dayLoss,d.pnl).remaining,trades:o.dayTrades-d.trades});
    if(o.plan.stop!==null)r.stop=sign(o)*(o.plan.stop-o.limit)*o.qty;
    return r;
  }
  function close(o,p,n,price,now,reason='Manual'){
    if(o.phase!=='Open'||!inRange(n,1,o.filled-o.closed))throw Error('Choose a whole number of open condors.');
    const closeLimit=limit(o,price);
    Object.assign(o,{phase:'Closing',closeLimit,closeStart:o.closed,closeTo:o.closed+n,reason,
      times:p.times,ready:now+o.delay});
    if(reason==='Manual')o.plan={minutes:0,target:null,stop:null,sideStop:null};
  }
  function tick(o,p,now){
    if(!['Working','Closing','Open'].includes(o.phase)||p.times.some((t,i)=>t<=o.times[i]||t<o.ready))return;
    o.times=p.times;
    const s=sign(o);
    if(o.phase!=='Open'){
      const opening=o.phase==='Working',dir=opening?s:-s;
      const n=Math.min(opening?o.qty-o.filled:o.closeTo-o.closed,o.batch,(opening?p.entrySize:p.closeSize)??o.batch);
      const price=(opening?p.entry:p.exit)-dir*o.impact;
      if(!n||price<=0||price>=o.width||dir*(price-(opening?o.limit:o.closeLimit))<0)return;
      o.log=[...o.log,{time:now,action:opening?'Entry':o.reason,n,price,mid:p.mid,times:p.times,
        quotes:p.rows.map(q=>[q.bid,q.ask])}];
      o.slip+=dir*(p.mid-price)*n;
      if(opening){
        o.filled+=n;o.gross+=price*n*s;o.entryFees+=fees(o,n);
        if(o.filled===o.qty)o.phase='Open';
      }else{
        o.closed+=n;o.paid+=price*n*s;o.exitFees+=fees(o,n,p);
        if(o.closed===o.filled)o.phase='Closed';
        else if(o.closed===o.closeTo)o.phase='Open';
        return;
      }
    }
    if(o.phase!=='Open')return;
    const {stop,target,sideStop}=o.plan;
    const due=scheduleDue(plan(o),now);
    const trigger=stop!==null&&s*(p.exit-stop)>=0?'Stop':
      sideStop!==null&&Math.max(p.put.ask,p.call.ask)>=sideStop?'Wing stop':
      target!==null&&s*(p.exit-target)<=0?'Target':due?'Scheduled':'';
    if(trigger){
      const price=trigger==='Stop'?stop:trigger==='Target'?target:natural(o,p.exit,false);
      close(o,p,o.filled-o.closed,price,now,trigger);
    }
  }
  function payoff(o,level){
    const [a,b,c,d]=o.strikes.map(k=>k*100);
    return Math.min(Math.max(b-level,0),b-a)*100+Math.min(Math.max(level-c,0),d-c)*100;
  }
  function settle(o,level,now){
    if(!valid(o)||paperExpiry(o.date,now)!=='expired'||!inRange(level,1,9999999)||o.filled<=o.closed)
      throw Error('Check the contracts, expiration and published SPX close.');
    o.paid+=sign(o)*payoff(o,level)*(o.filled-o.closed);
    o.phase='Closed';o.closed=o.filled;o.reason='Cash settlement at '+(level/100).toFixed(2);
  }
  function restore(o){
    if(!valid(o)||!Array.isArray(o.times)||o.times.length!==4||!o.times.every(Number.isSafeInteger)||
      !Array.isArray(o.log)||!inRange(o.batch,1,30)||!inRange(o.ready,1,Number.MAX_SAFE_INTEGER)||
      ![o.entryFees,o.exitFees,o.fee,o.exchange,o.regulatory,o.saleFee,o.delay,o.impact].every(v=>inRange(v,0,1e10))||
      !Number.isSafeInteger(o.slip)||sign(o)*o.gross<0||sign(o)*o.paid<0||
      (o.phase==='Working'&&(o.filled>=o.qty||o.closed))||
      (['Open','Closing'].includes(o.phase)&&o.filled<=o.closed)||
      (['Canceled','Closed'].includes(o.phase)&&o.filled!==o.closed))throw Error('Invalid Paper condor.');
    limit(o,o.limit);plan(o);
    if(o.phase==='Closing'){
      limit(o,o.closeLimit);
      if(!inRange(o.closeTo,o.closed+1,o.filled))throw Error('Invalid closing quantity.');
    }
  }
  return {sign,buys,valid,select,quote,paperQuote,paperAge,strictGap,strictAge,limit,natural,plan,fees,risk,close,tick,payoff,settle,restore};
})();
