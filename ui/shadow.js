'use strict';
function shadowSession(day,now){
  const et=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',weekday:'short'});
  const t=Object.fromEntries(et.formatToParts(now).map(x=>[x.type,x.value]));
  const m=Number(t.hour)*60+Number(t.minute);
  return day===t.year+'-'+t.month+'-'+t.day&&!['Sat','Sun'].includes(t.weekday)&&m>=570&&m<960;
}
(() => {
  const field=k=>el('sh'+k), number=k=>Number(field(k).value);
  let lastGood='',lastRequest='';
  function alarm(message=''){
    field('Alert').hidden=!message;
    field('Alert').textContent=message?'Paper · '+message+(lastGood?' · Last good check '+lastGood:'')+lastRequest:'';
  }
  const key='thinkandwin.shadow.v1',pts=v=>(v/10000).toFixed(4).replace(/00$/,'');
  const status=v=>field('Status').textContent=v;
  let book,raw,chain,draft,poll,expiry,version=0,visible=false;
  const parity=()=>field('Parity').value!=='flex';
  const active=()=>['Working','Open','Closing'].includes(book?.order?.phase);
  const settings=['Cap','Execution','Buffer','Parity','DayLoss','DayTrades','Funds','Fee','Batch','Delay','Impact','Exchange','Regulatory','SaleFee','Waive'];
  const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'}).format(new Date(Date.now()));
  function rate(name,scale=1,max=1000000){
    const n=number(name)*scale;
    if(!Number.isFinite(n)||n<0||n>max||Math.abs(n-Math.round(n))>1e-6)
      throw Error('Check paper funds, latency, fees and slippage.');
    return Math.round(n);
  }
  function funds(){return field('Funds').value===''?10000000:rate('Funds',100,100000000000);}
  function save(order,history=book.history,net=book.net??0,day=book.day){
    if(localStorage.getItem(key)!==raw)throw Error('Paper journal changed. Reopen this tab.');
    const next=JSON.stringify({...book,order,history,net,day,
      settings:Object.fromEntries(settings.map(k=>[k,field(k).value]))});
    localStorage.setItem(key,next);
    raw=next;book=JSON.parse(next);
  }
  function pair(o){
    if(!chain||chain.date!==o.date||!shadowSession(o.date,Date.now()))throw Error('Use fresh same-day quotes during the regular session.');
    const p=paperPair(chain,o.short,o.long,Date.now());
    if(book.order&&(Date.now()-Math.min(p.shortTime,p.longTime)>=5000||Math.abs(p.shortTime-p.longTime)>1500))
      throw Error('Stale or unsynchronized quotes.');
    const short=chain.quotes.find(q=>q.symbol===o.short),long=chain.quotes.find(q=>q.symbol===o.long);
    const size=(a,b)=>[a,b].filter(Number.isSafeInteger).reduce((n,v)=>Math.min(n,v),Infinity);
    const entry=size(short.bidSize,long.askSize),close=size(short.askSize,long.bidSize);
    return {...p,shortAsk:Math.round(short.ask*100)*100,
      entrySize:isFinite(entry)?entry:null,closeSize:isFinite(close)?close:null};
  }
  function describe(o,p){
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
      if(o.phase==='Working')lines.push('Exits paused until entry completes or remainder is canceled.');
      if(o.phase==='Open'&&o.take){
        const {target,stop}=shadowLevels(o);
        lines.push('Target ≤ '+pts(target)+' · Stop ≥ '+pts(stop)+' · Max debit '+(o.marketStop?'Market · uncapped':pts(o.stopCap??(stop+(o.buffer??0)))));
      }
    }
    if(today()>o.date&&['Working','Closing'].includes(o.phase))
      lines.push('DAY remainder expired · no further fills');
    if(o.reason)lines.push(o.reason+(o.phase==='Closing'?(o.closeMarket?' · Market':' · Limit '+pts(o.maxDebit)):''));
    return lines.join('\n');
  }
  function render(p){
    clearTimeout(expiry);
    const o=book.order;
    if(!active()){alarm();lastGood=lastRequest='';}
    if(!draft&&field('Price').readOnly)field('Price').value='';
    field('Ticket').hidden=field('Review').hidden=!!o;
    field('Submit').hidden=!draft||!!o;
    const expired=!!o&&today()>o.date,open=o?o.filled-o.closed:0;
    field('Edit').hidden=field('Replace').hidden=expired||!(o?.phase==='Working'&&!o.filled&&!o.market||
      o?.phase==='Closing'&&o.closed===(o.closeStart??0)&&!o.closeMarket);
    field('Cancel').hidden=expired||!['Working','Closing'].includes(o?.phase);
    field('ClosePanel').hidden=expired||o?.phase!=='Open';
    field('Close').disabled=!p;
    field('Review').disabled=!chain;
    field('Replace').disabled=!p;
    if(!o)field('Limit').value='';
    if(field('CloseQty').max!==String(open)){
      field('CloseQty').max=field('CloseQty').value=String(open);
      field('Debit').value='';
      field('CloseKind').value='Limit';field('DebitRow').hidden=false;
    }
    field('Settlement').hidden=!(expired&&open);
    field('Reset').hidden=!o||!!open||(!expired&&!['Closed','Canceled'].includes(o.phase));
    field('LossRow').hidden=field('TradesRow').hidden=!parity();
    field('Kind').disabled=parity();
    if(parity()&&field('Execution').value==='Market')field('Execution').value='Limit';
    field('ExecutionRow').hidden=!number('Take');
    field('BufferRow').hidden=!number('Take')||field('Execution').value!=='Buffered';
    field('StopCapRow').hidden=parity()||!number('Take')||field('Execution').value!=='Limit';
    if(parity())field('Kind').value='Limit';
    field('CloseKind').disabled=o?.parity??parity();
    if(field('CloseKind').disabled){
      field('CloseKind').value='Limit';field('DebitRow').hidden=false;
    }
    field('PriceRow').hidden=field('PricingRow').hidden=field('Kind').value==='Market';
    const t=o?paperTotals(o,p?.debit):null;
    let cash;
    try{cash=funds()+(book.net??0);}catch{}
    field('Equity').textContent=cash==null||t?.net===null?'—':dollars(cash+(t?.net??0));
    field('Power').textContent=cash==null?'—':dollars(cash+(t?t.realized-t.fees-t.reserve:0));
    field('Net').textContent=dollars((book.net??0)+(t?.realizedNet??0));
    field('Summary').textContent=o?describe(o,p):draft?.summary||'';
    field('History').textContent=book.history.join('\n\n')||'No archived simulations.';
    if(p)expiry=setTimeout(()=>{draft=null;riskView(field,null);render();status('Quotes expired.');if(active())alarm('Checks suspended · Stale quotes.');},Math.max(0,Math.min(p.shortTime,p.longTime)+(active()?5000:15000)-Date.now()));
  }
  function run(action){
    if(!visible||!book)return;
    try{action();}catch(e){draft=null;if(book)render();if(!book?.order)field('Violation').textContent=e.message;status(e.message||'Paper unavailable.');}
  }
  async function fetchQuotes(background=false){
    if(!book||(!visible&&!(background===true&&active())))return;
    if(book.order&&today()>book.order.date){
      render();if(active())alarm('Session ended · Checks stopped.');status('DAY expired. Settle remaining spreads or archive flat orders.');return;
    }
    clearTimeout(poll);riskView(field,null);
    const token=++version;
    const started=Date.now();
    const slow=active()?setTimeout(()=>{
      if(token===version&&active())alarm('Quote check overdue · Verify the position.');
    },4000):null;
    chain=draft=null;render();if(!active())status('Fetching quotes…');
    try{
      const data=book.order?await window.__TAURI__.core.invoke('monitor_pair',{short:book.order.short,long:book.order.long}):
        await window.__TAURI__.core.invoke('schwab_snapshot');
      if(token!==version||(!visible&&!active()))return;
      chain=data;
      status('Received '+new Date().toLocaleTimeString());
      if(book.order){
        const o={...book.order},p=pair(o);
        shadowTick(o,p,Date.now());save(o);render(p);
        lastGood=new Date(Date.now()).toLocaleTimeString();
        lastRequest=' · Quote request '+(data.requestMs??(Date.now()-started))+' ms';
        status('Local · Oldest quote '+((Date.now()-Math.min(p.shortTime,p.longTime))/1000).toFixed(1)+'s at check · Last good check '+lastGood+lastRequest);
        alarm(o.phase==='Closing'?'Exit not fully filled · '+o.closed+' of '+o.closeTo+' closed.':'');
      }else review();
    }catch(e){if(token===version){render();
      if(active()){
        lastRequest=' · Failed check '+(Date.now()-started)+' ms';
        alarm('Checks suspended · '+(chain?e.message:'Feed unavailable or quotes stale.')+' Retrying.'+(book.order.phase==='Closing'?' Exit unconfirmed.':''));
      }
      if(chain&&!book.order)field('Violation').textContent=e.message;status(chain?e.message:'Quotes unavailable. No simulated fills.'+(active()?' Retrying…':''));}}
    finally{clearTimeout(slow);if(token===version&&active()&&today()===book.order.date)poll=setTimeout(()=>fetchQuotes(true),2000);}
  }
  function review(){
    draft=null;riskView(field,null);render();
    if(book.order||!chain)throw Error('Fetch quotes first.');
    const side=field('Side').value,w=number('Width'),qty=number('Qty'),batch=number('Batch'),take=number('Take'),stop=number('Stop');
    if(![w,qty,batch,take].every(Number.isSafeInteger)||w<1||qty<1||qty>30||batch<1||batch>30||take<0||take>99||![1.5,2,3].includes(stop))throw Error('Check quantity, batch size and exit settings.');
    if(number('Delta')){
      const target=number('Delta');
      const mode=field('Kind').value==='Market'?null:field('Pricing').value;
      const strike=matchDelta(chain,side,w,target,Date.now(),mode)?.strike??'';
      if(!strike){
        field('Strike').value='';
        setEntryMode(field);
        throw Error('Quotes received. No fresh '+w+'-point pair within 3 delta points of '+target+' has usable credit and closing quotes. Refresh or choose a strike manually.');
      }
      if(field('Strike').value&&Number(field('Strike').value)!==strike)setEntryMode(field);
      field('Strike').value=strike;
    }
    const k=number('Strike'),date=chain.date;
    const {short,long}=ticketLegs(chain,side,k,w,Date.now());
    const p=pair({date,short,long}),fee=contractCost(field('Fee').value);
    const market=field('Kind').value==='Market';
    const impact=rate('Impact',100,10000)*100;
    if(p.credit<=0||p.debit>=p.width)
      throw Error('Quotes received for '+k+' / '+(k+(side==='P'?-w:w))+'. Natural credit '+pts(p.credit)+' pts, closing debit '+pts(p.debit)+' pts. Refresh or choose another pair.');
    const limit=market?p.credit-impact:entryCredit(field,p);
    const exit=stopOptions(field,!parity());
    const stopCap=!field('StopCapRow').hidden&&field('StopCap').value?rate('StopCap',100)*100:null;
    if(limit<=0||limit>=p.width)throw Error('No executable credit available.');
    const risk=(p.width-limit)*qty;
    const {target,stop:trigger}=shadowLevels({gross:limit,filled:1,take,stop});
    if(take&&(target<500||trigger>=p.width||stopCap!==null&&(stopCap%500||stopCap<trigger||stopCap>=p.width)))throw Error('Exit levels must fit inside the spread. Adjust capture or select manual.');

    const order={short,long,date,market,...exit,parity:parity(),
      dayLoss:parity()?rate('DayLoss',100,10000000000):0,dayTrades:parity()?rate('DayTrades',1,10000):0,impact,stopCap,delay:rate('Delay',1,60000),
      exchange:rate('Exchange',1e6,99000000),regulatory:rate('Regulatory',1e6,99000000),
      saleFee:rate('SaleFee',1e6,99000000),waive:field('Waive').value!=='Off',cap:rate('Cap',100,10000000000),qty,batch,take,stop,fee,limit,width:p.width,mid:(p.credit+p.debit)/2,st:p.shortTime,lt:p.longTime,
      filled:0,closed:0,gross:0,paid:0,slip:0,phase:'Working'};
    order.feeReserve=2*paperCosts(order,1,false);
    const day=book.day?.date===date?book.day:{trades:0,pnl:0};
    riskView(field,ticketRisk({...order,fees:order.feeReserve,trigger:take?trigger:0,
      buffer:stopCap===null?exit.buffer:stopCap-trigger,
      power:funds()+(book.net??0),daily:order.parity?order.dayLoss+Math.min(0,day.pnl):order.cap,
      trades:order.parity?order.dayTrades-day.trades:30}));
    paperEntryGuard(order,book.day);
    const extra=paperCosts(order,qty,false)-2*fee*qty;
    if((market?p.width*qty:risk)+paperCosts(order,qty,false)>funds()+(book.net??0))
      throw Error('Insufficient simulated buying power.');
    draft={order,summary:qty+' × '+short+' / '+long+(market?' · Market estimate '+pts(limit)+' · Estimated credit ':' · Limit '+pts(limit)+' · Total credit at limit ')+dollars(limit*qty)+' before fees'+' · Natural '+pts(p.credit)+' · Mid '+pts(order.mid)+
      '\nMax loss before fees '+dollars(risk)+' · '+costPreview(p,limit,qty,take,fee,extra*2)+(market?' · Market estimate only. Final fill may differ.':'')};
    render(p);
  }
  field('Pricing').value='Mid';setEntryMode(field);
  field('Ticket').oninput=e=>{
    if(!visible||!book)return;
    if(e.target===field('Strike'))field('Delta').value='';
    if(['Pricing','Side','Width','Delta','Strike'].some(k=>field(k)===e.target))setEntryMode(field);
    draft=null;render();
    if(chain&&!book.order)run(()=>{review();status('Check the updated order before simulating.');});
  };
  field('Review').onclick=()=>run(review);
  field('Fetch').onclick=fetchQuotes;
  field('Submit').onclick=()=>run(()=>{
    if(!draft||book.order)return;
    const o=draft.order;pair(o);o.ready=Date.now()+o.delay;save(o);draft=null;fetchQuotes();
  });
  field('Replace').onclick=()=>run(()=>{
    const o={...book.order},p=pair(o),limit=Math.round(number('Limit')*10000);
    if(Math.abs(number('Limit')*10000-limit)>1e-6||!Number.isSafeInteger(limit)||limit<500||limit%500||limit>=o.width)throw Error('Choose a nickel limit below width.');
    if(o.parity&&limit===(o.phase==='Working'?o.limit:o.maxDebit))throw Error('Choose a different limit.');
    if(o.phase==='Working'&&!o.filled&&!o.market){
      const {target,stop}=shadowLevels({...o,gross:limit,filled:1});
      if((o.width-limit+(o.feeReserve??0))*o.qty>Math.min(o.cap,funds()+(book.net??0))||(o.width-limit)*o.qty+paperCosts(o,o.qty,false)>funds()+(book.net??0)||o.take&&(target<500||stop+(o.buffer??0)>=o.width||stop>(o.stopCap??stop)))throw Error('Replacement exceeds cap or has invalid exits.');
      paperEntryGuard({...o,limit},book.day);
      o.limit=limit;o.mid=(p.credit+p.debit)/2;
    }else if(o.phase==='Closing'&&!o.closeMarket&&o.closed===(o.closeStart??0))o.maxDebit=limit;
    else throw Error('Only unfilled limits can be replaced.');
    save({...o,ready:Date.now()+(o.delay??0),st:p.shortTime,lt:p.longTime});field('Limit').value='';fetchQuotes();
  });
  field('Cancel').onclick=()=>run(()=>{
    const o={...book.order};
    if(!['Working','Closing'].includes(o.phase))return;
    if(o.phase==='Closing')o.take=0;
    o.phase=o.filled?'Open':'Canceled';
    o.reason=o.closed||o.maxDebit||o.closeMarket?'Close canceled · manual only':'Entry remainder canceled';
    save(o);render();fetchQuotes();
  });
  field('CloseKind').onchange=()=>{field('DebitRow').hidden=field('CloseKind').value==='Market';};
  field('Close').onclick=()=>run(()=>{
    const o={...book.order},p=pair(o);
    const max=field('CloseKind').value==='Market'?null:
      field('Debit').value?rate('Debit',100)*100:Math.ceil(p.debit/500)*500;
    paperClose(o,number('CloseQty'),max,p,Date.now());
    save(o);fetchQuotes();
  });
  field('Settle').onclick=()=>run(()=>{
    const o={...book.order};
    settlePaper(o,rate('Level',100,9999999),today());
    save(o);version++;clearTimeout(poll);render();status('Cash settlement recorded.');
  });
  field('Reset').onclick=()=>run(()=>{
    const o=book.order;
    if(!o||o.closed!==o.filled||(!['Closed','Canceled'].includes(o.phase)&&today()<=o.date))return;
    save(null,[describe(o),...book.history],(book.net??0)+paperTotals(o).realizedNet,paperDay(book.day,o));
    version++;clearTimeout(poll);chain=null;render();status('Simulation archived.');
  });
  window.showShadow=on=>{
    visible=on;
    // Active orders own their quote loop. Navigation only discards unsubmitted reviews.
    if(active())return;
    version++;clearTimeout(poll);clearTimeout(expiry);draft=chain=null;riskView(field,null);
    book=null;
    if(!on)return;
    try{
      raw=localStorage.getItem(key);
      const saved=raw===null?{order:null,history:[]}:JSON.parse(raw);
      if(!Array.isArray(saved.history)||!Number.isSafeInteger(saved.net??0))throw Error();
      const o=saved.order;
      if(o!==null&&(!['Working','Closing','Closed','Open','Canceled'].includes(o.phase)||
        ![o.qty,o.filled,o.closed,o.gross,o.paid,o.width,o.fee].every(Number.isSafeInteger)||
        o.qty<1||o.qty>30||o.filled>o.qty||o.closed>o.filled||o.closed<0||
        typeof o.short!=='string'||typeof o.long!=='string'||typeof o.date!=='string'))throw Error();
      book=saved;
      for(const k of settings)if(typeof book.settings?.[k]==='string')field(k).value=book.settings[k];
      field('Fetch').disabled=false;
      render();status('Fetch real quotes to review a simulation.');
      if(book.order&&today()>book.order.date)status('DAY expired. Settle remaining spreads or archive flat orders.');
      else if(['Working','Open','Closing'].includes(book.order?.phase))fetchQuotes();
    }catch{
      book=null;
      for(const k of ['Equity','Power','Net'])field(k).textContent='—';
      for(const key of ['Ticket','Review','Submit','Edit','Replace','Cancel','ClosePanel','Settlement','Reset'])field(key).hidden=true;
      field('Fetch').disabled=true;
      field('Summary').textContent=field('History').textContent='';
      status('Paper journal unavailable. Saved data preserved. Check local storage and reopen Paper.');
    }
  };
})();
