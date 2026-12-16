'use strict';
// Prices and totals are account cents. Only the quote reader below crosses IPC.
function shadowLevels(o){
  return {
    target:Math.floor(o.gross*(100-o.take)/(50000*o.filled))*500,
    stop:Math.ceil(o.gross*o.stop/(500*o.filled))*500
  };
}
function shadowTick(o,p){
  if(p.shortTime<=o.st||p.longTime<=o.lt||p.shortId!==o.short||p.longId!==o.long||
    p.width!==o.width||p.debit<=0||p.debit>=p.width)return;
  o.st=p.shortTime;o.lt=p.longTime;
  const open=o.filled-o.closed;
  if(o.phase==='Closing'){
    if(p.debit<=o.maxDebit){
      const n=Math.min(open,o.batch);
      o.closed+=n;o.paid+=n*p.debit;
      o.slip+=n*(p.debit-(p.credit+p.debit)/2);
      if(o.closed===o.filled)o.phase='Closed';
    }
    return;
  }
  if(o.phase!=='Working'&&o.phase!=='Open')return;
  if(o.phase==='Working'&&p.credit>=o.limit){
    const n=Math.min(o.qty-o.filled,o.batch);
    o.filled+=n;o.gross+=n*p.credit;
    o.slip+=n*(o.mid-p.credit);
    if(o.filled===o.qty)o.phase='Open';
  }
  if(o.phase==='Open'&&o.take){
    const {target,stop}=shadowLevels(o);
    if(target<500||stop>=o.width){o.take=0;o.reason='Invalid exit levels · manual only';return;}
    if(p.debit<=target||p.debit>=stop){
      o.maxDebit=p.debit<=target?target:stop;
      o.reason=p.debit<=target?'Target':'Stop';
      o.phase='Closing';
    }
  }
}
function shadowSession(day,now){
  const et=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',weekday:'short'});
  const t=Object.fromEntries(et.formatToParts(now).map(x=>[x.type,x.value]));
  const m=Number(t.hour)*60+Number(t.minute);
  return day===t.year+'-'+t.month+'-'+t.day&&!['Sat','Sun'].includes(t.weekday)&&m>=570&&m<960;
}
(() => {
  const field=k=>el('sh'+k), number=k=>Number(field(k).value);
  const key='thinkandwin.shadow.v1',pts=v=>(v/10000).toFixed(4).replace(/00$/,'');
  const status=v=>field('Status').textContent=v;
  let book,raw,chain,draft,poll,expiry,version=0,visible=false;
  function save(order,history=book.history){
    if(localStorage.getItem(key)!==raw)throw Error('Shadow journal changed. Reopen this tab.');
    const next=JSON.stringify({order,history});
    localStorage.setItem(key,next);
    raw=next;book=JSON.parse(next);
  }
  function pair(o){
    if(!chain||chain.date!==o.date||!shadowSession(o.date,Date.now()))throw Error('Use fresh same-day quotes during the regular session.');
    return paperPair(chain,o.short,o.long,Date.now());
  }
  function describe(o,p){
    const n=o.filled-o.closed,avg=o.filled?o.gross/o.filled:0;
    const lines=[o.date+' · '+o.phase+' · '+o.short+' / '+o.long,
      o.filled+' of '+o.qty+' filled at ≥ '+pts(o.limit)+' · '+n+' open · '+o.closed+' closed'];
    if(o.filled){
      lines.push('Avg credit '+pts(avg)+' · Est. round trip '+dollars(o.fee*4*o.filled)+' · Slippage '+dollars(o.slip));
      if(!n||p)lines.push('Est. net P&L '+dollars(o.gross-o.paid-(n?p.debit*n:0)-o.fee*4*o.filled)+
        (n?' · Debit '+pts(p.debit)+' · Captured '+((1-p.debit/avg)*100).toFixed(1)+'%':''));
      if(o.phase==='Working')lines.push('Exits paused until entry completes or remainder is canceled.');
      if(o.phase==='Open'&&o.take){
        const {target,stop}=shadowLevels(o);
        lines.push('Target ≤ '+pts(target)+' · Stop ≥ '+pts(stop));
      }
    }
    if(o.reason)lines.push(o.reason+(o.phase==='Closing'?' · Limit '+pts(o.maxDebit):''));
    return lines.join('\n');
  }
  function render(p){
    clearTimeout(expiry);
    const o=book.order;
    field('Ticket').hidden=field('Review').hidden=!!o;
    field('Submit').hidden=!draft||!!o;
    field('Edit').hidden=field('Replace').hidden=!(o?.phase==='Working'&&!o.filled||o?.phase==='Closing'&&!o.closed);
    field('Cancel').hidden=!['Working','Closing'].includes(o?.phase);
    field('Close').hidden=o?.phase!=='Open';
    field('Reset').hidden=!o||(!['Closed','Canceled'].includes(o.phase)&&shadowSession(o.date,Date.now()));
    field('Summary').textContent=o?describe(o,p):draft?.summary||'';
    field('History').textContent=book.history.join('\n\n')||'No archived simulations.';
    if(p)expiry=setTimeout(()=>{draft=null;render();status('Quotes expired.');},Math.max(0,Math.min(p.shortTime,p.longTime)+15000-Date.now()));
  }
  function run(action){
    try{action();}catch(e){draft=null;if(book)render();status(e.message||'Shadow unavailable.');}
  }
  async function fetchQuotes(){
    clearTimeout(poll);
    const token=++version;
    chain=draft=null;render();status('Fetching quotes…');
    try{
      const data=await window.__TAURI__.core.invoke('schwab_snapshot');
      if(token!==version||!visible)return;
      chain=data;
      status('Received '+new Date().toLocaleTimeString());
      if(book.order){
        const o={...book.order},p=pair(o);
        shadowTick(o,p);save(o);render(p);
      }else review();
    }catch(e){if(token===version){render();status(chain?e.message:'Quotes unavailable. No simulated fills.');}}
    finally{if(token===version&&visible&&['Working','Open','Closing'].includes(book.order?.phase))poll=setTimeout(fetchQuotes,10000);}
  }
  function review(){
    draft=null;render();
    if(book.order||!chain)throw Error('Fetch quotes first.');
    const side=field('Side').value,w=number('Width'),qty=number('Qty'),batch=number('Batch'),take=number('Take'),stop=number('Stop');
    if(![w,qty,batch,take].every(Number.isSafeInteger)||w<1||qty<1||qty>30||batch<1||batch>30||take<0||take>99||![1.5,2,3].includes(stop))throw Error('Check quantity, batch size and exit settings.');
    if(number('Delta'))field('Strike').value=matchDelta(chain,side,w,number('Delta'),Date.now())?.strike??'';
    const k=number('Strike'),find=x=>chain.quotes.find(q=>q.side===side&&q.strike===x)?.symbol;
    const short=find(k),long=find(k+(side==='P'?-w:w)),date=chain.date;
    if(!short||!long)throw Error('Choose a listed strike and width.');
    const p=pair({date,short,long}),fee=contractCost(field('Fee').value);
    const limit=field('Price').value?Math.round(number('Price')*10000):Math.ceil(p.credit/500)*500;
    if(!Number.isSafeInteger(limit)||limit<500||limit%500||limit>=p.width||p.credit<=0||p.debit>=p.width)throw Error('Check quotes and minimum credit in 0.05 steps.');
    const risk=(p.width-limit)*qty;
    const {target,stop:trigger}=shadowLevels({gross:limit,filled:1,take,stop});
    if(take&&(target<500||trigger>=p.width))throw Error('Exit levels must fit inside the spread. Adjust capture or select manual.');
    if(!(risk<=number('Cap')*100))throw Error('Gross max loss '+dollars(risk)+' exceeds the simulation cap.');
    const order={short,long,date,cap:number('Cap')*100,qty,batch,take,stop,fee,limit,width:p.width,mid:(p.credit+p.debit)/2,st:p.shortTime,lt:p.longTime,
      filled:0,closed:0,gross:0,paid:0,slip:0,phase:'Working'};
    draft={order,summary:qty+' × '+short+' / '+long+' · Limit '+pts(limit)+' · Natural '+pts(p.credit)+' · Mid '+pts(order.mid)+
      '\nMax loss before fees '+dollars(risk)+' · '+costPreview(p,limit,qty,take,fee)};
    render(p);
  }
  field('Ticket').oninput=e=>{if(e.target===field('Strike'))field('Delta').value='';draft=null;render();};
  field('Review').onclick=()=>run(review);
  field('Fetch').onclick=fetchQuotes;
  field('Submit').onclick=()=>run(()=>{
    if(!draft||book.order)return;
    const o=draft.order;pair(o);save(o);draft=null;fetchQuotes();
  });
  field('Replace').onclick=()=>run(()=>{
    const o={...book.order},p=pair(o),limit=Math.round(number('Limit')*10000);
    if(!Number.isSafeInteger(limit)||limit<500||limit%500||limit>=o.width)throw Error('Choose a nickel limit below width.');
    if(o.phase==='Working'&&!o.filled){
      const {target,stop}=shadowLevels({...o,gross:limit,filled:1});
      if((o.width-limit)*o.qty>o.cap||o.take&&(target<500||stop>=o.width))throw Error('Replacement exceeds cap or has invalid exits.');
      o.limit=limit;o.mid=(p.credit+p.debit)/2;
    }else if(o.phase==='Closing'&&!o.closed)o.maxDebit=limit;
    else throw Error('Only unfilled limits can be replaced.');
    save({...o,st:p.shortTime,lt:p.longTime});field('Limit').value='';fetchQuotes();
  });
  field('Cancel').onclick=()=>run(()=>{
    const o={...book.order};
    if(!['Working','Closing'].includes(o.phase))return;
    if(o.phase==='Closing')o.take=0;
    o.phase=o.filled?'Open':'Canceled';
    o.reason=o.closed||o.maxDebit?'Close canceled · manual only':'Entry remainder canceled';
    save(o);render();fetchQuotes();
  });
  field('Close').onclick=()=>run(()=>{
    const o={...book.order},p=pair(o);
    const maxDebit=Math.ceil(p.debit/500)*500;
    if(o.phase!=='Open'||maxDebit<=0||maxDebit>=o.width)throw Error('Fresh closing debit required.');
    save({...o,phase:'Closing',reason:'Manual',maxDebit,st:p.shortTime,lt:p.longTime});fetchQuotes();
  });
  field('Reset').onclick=()=>run(()=>{
    const o=book.order;
    if(!o||(!['Closed','Canceled'].includes(o.phase)&&shadowSession(o.date,Date.now())))return;
    save(null,[describe(o),...book.history]);version++;clearTimeout(poll);chain=null;render();status('Archived without assuming any additional fills.');
  });
  window.showShadow=on=>{
    visible=on;version++;clearTimeout(poll);clearTimeout(expiry);draft=chain=null;
    if(!on)return;
    run(()=>{
      raw=localStorage.getItem(key);book=raw?JSON.parse(raw):{order:null,history:[]};
      render();status('Fetch real quotes to review a simulation.');
      if(book.order)fetchQuotes();
    });
  };
})();
