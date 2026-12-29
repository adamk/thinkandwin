'use strict';
// Local review only. These derived values must never enter a ticket or monitor.
function journalRanks(frame,histories,reference,bench){
  const rows=[];
  if(frame.close!==960)return rows;
  const id=(side,strike)=>'SPXW  '+frame.day+side+String(strike).padStart(5,'0')+'000';
  for(const width of bench.widths){
    const state=histories.get(width);
    if(!state||state.failure)continue;
    const samples=reference?.lookup(frame,false,width)||[];
    const quotes=frame.byWidth[width];
    for(const delta of bench.deltas){
      for(const side of ['P','C','I']){
        const key=side+delta,q=quotes[key];
        if(!q)continue;
        const stats=bench.rating(q.credit,key,state.rows,samples,width);
        if(stats.rank==null)continue;
        const symbols=(side==='I'?['P','C']:[side]).flatMap(s=>{
          const pair=quotes[s+delta];
          return [id(s,pair.short),id(s,pair.long)];
        });
        rows.push({symbols,delta,rank:stats.rank,count:stats.n,sampled:stats.source==='ThetaData'});
      }
    }
  }
  return rows;
}

function journalDelta(context){
  const legs=context?.legs;
  if(!legs?.length||legs.some(l=>!Number.isFinite(l.greeks?.delta)||
    !Number.isFinite(l.greeks.time)||context.at<l.greeks.time||context.at-l.greeks.time>=5000))return null;
  const times=legs.map(l=>l.greeks.time);
  if(Math.max(...times)-Math.min(...times)>1500)return null;
  return legs.reduce((sum,l)=>sum+(l.short?-1:1)*l.greeks.delta,0);
}

function journalEntry(events,fee,paid=null){
  const sent=events.find(e=>e.data.event==='dispatch');
  const fill=events.find(e=>e.data.event==='state'&&e.data.complete&&e.data.filled>0);
  const context=sent?.data.context,observed=fill?.data.context;
  if(!context?.legs?.length||!fill)return null;
  const {filled:qty,price,status}=fill.data;
  const closed=Number.isFinite(context.basis);
  const gross=closed&&Number.isFinite(price)&&Number.isInteger(qty)&&qty<=context.remaining?
    (context.reverse?-1:1)*(context.basis-price)*qty*100:null;
  const costs=Number.isFinite(fee)&&fee>=0&&fee<100?qty*context.legs.length*2*fee:null;
  const market=sent.data.market;
  const credit=sent.data.kind.startsWith('Opening')!==sent.data.kind.endsWith(' RIC');
  const slip=Number.isFinite(price)&&Number.isFinite(market?.bid)&&Number.isFinite(market?.ask)?
    (credit?market.bid-price:price-market.ask)*100*qty:null;
  const actual=gross!=null&&Number.isFinite(paid)&&paid>=0?paid:null;
  return {id:sent.id,group:observed?.group??context.group,actual,net:actual==null?null:gross-actual,kind:sent.data.kind,status,qty,price,submitted:sent.data.submitted.wall,
    confirmed:fill.at.wall,context,observed,gross,slip,closed,
    estimatedCosts:closed?costs:null,estimatedNet:gross!=null&&costs!=null?gross-costs:null};
}

function journalText(row){
  const num=(x,d=2)=>Number.isFinite(x)?x.toFixed(d):'—';
  const money=x=>Number.isFinite(x)?(x<0?'−$':'$')+Math.abs(x).toFixed(2):'—';
  const time=t=>Number.isFinite(t)?new Date(t).toLocaleString('en-US',{timeZone:'America/New_York',hour12:false})+' ET':'—';
  const lines=[time(row.submitted)+' · '+row.kind+' · '+row.status+' · '+row.qty+' × '+num(row.price,3),
    'Fill observed '+time(row.confirmed)+' · Adverse slippage vs natural '+money(row.slip)];
  if(row.actual!=null)lines.push('Gross P&L '+money(row.gross)+' · Entered round-trip costs '+money(row.actual)+' · Net P&L '+money(row.net));
  else if(row.closed)lines.push('Gross P&L '+money(row.gross)+' · Est. round-trip costs '+money(row.estimatedCosts)+' · Est. net P&L '+money(row.estimatedNet));
  const m=row.context.marks;
  if(m&&row.qty===row.context.remaining)lines.push('Monitored gross P&L · Best '+money(m.best)+' · Worst '+money(m.worst)+' · '+m.samples+' samples');
  function snapshot(c,label){
    if(!c)return;
    const f=c.chain,p=c.premium;
    lines.push(label+' · '+time(c.at)+' · SPX '+num(f?.spot)+' · ATM straddle EM '+num(f?.straddle)+' · Chain '+time(f?.time));
    for(const l of c.legs){
      const g=l.greeks;
      lines.push((l.short?'Short ':'Long ')+l.symbol+' · Δ '+num(g?.delta,4)+' · IV (%) '+num(g?.iv,3)+' · Γ '+num(g?.gamma,5)+' · Greek reference quote '+time(g?.time));
      if(l.quote)lines.push('Bid / ask '+num(l.quote.bid)+' / '+num(l.quote.ask)+' · '+time(l.quote.time));
    }
    const delta=journalDelta(c);
    lines.push('Position Δ per spread '+num(delta,4)+' · $ / SPX point for filled quantity '+num(delta==null?null:delta*row.qty*100));
    if(f?.spot&&f.straddle>0&&c.legs.length===2){
      const id=c.legs.find(l=>l.short)?.symbol;
      if(id){
        const otm=(Number(id.slice(13))/1000-f.spot)*(id[12]==='P'?-1:1);
        lines.push('Short OTM '+num(otm)+' pts · '+num(otm/f.straddle)+' × straddle EM');
      }
    }
    if(p){
      const band=p.rank<10?'Very thin':p.rank<25?'Thin':p.rank<75?'Normal':p.rank<90?'Rich':'Very rich';
      lines.push('Premium '+p.delta+'Δ · '+band+' P'+p.rank+' · '+(p.sampled?'ThetaData sampled':'Schwab')+' n='+p.count+' · '+time(p.time));
    }else lines.push('Exact premium benchmark —');
    for(const index of ['SPX','NDX']){
      const x=f?.gex?.[index];
      if(!x)lines.push(index+' GEX —');
      else lines.push(index+' GEX '+num(x.net,4)+' · Regime '+(x.regime||'—')+' · Flip '+num(x.flip)+' · Put / call walls '+num(x.putWall)+' / '+num(x.callWall)+
        ' · Top +/− '+num(x.positive)+' / '+num(x.negative)+' · '+time(x.time));
    }
  }
  snapshot(row.context,'Dispatch');
  snapshot(row.observed,'Fill observation');
  return lines.join('\n');
}

if(typeof module!=='undefined')module.exports={journalRanks,journalDelta,journalEntry,journalText};
if(typeof document!=='undefined'){
  const panel=document.getElementById('tradeJournal');
  const output=document.getElementById('journalOutput');
  const fee=document.getElementById('journalFee');
  let records=[],busy=false,lost=0;
  const node=(tag,text)=>{
    const item=document.createElement(tag);
    item.textContent=text;
    return item;
  };
  function render(){
    const cards=[];
    if(lost)cards.push(node('small','Observation gaps: '+lost));
    for(const events of records){
      const key='thinkandwin.journal.paid.'+events.find(e=>e.data.event==='dispatch').id;
      let paid=null;
      try{
        const raw=localStorage.getItem(key);
        if(raw!==null&&raw!=='')paid=Number(raw);
      }catch{/* Estimates remain available. */}
      const row=journalEntry(events,fee.valueAsNumber,paid);
      if(!row)continue;
      const card=node('details','');
      const [heading,...details]=journalText(row).split('\n');
      const legs=row.context.legs.map(l=>Number(l.symbol.slice(13))/1000+l.symbol[12]).join(' / ');
      const summary=node('summary',heading+' · '+legs+(row.group?' · Group '+row.group.slice(0,8):''));
      const body=node('pre',details.join('\n'));
      body.style.whiteSpace='pre-wrap';
      card.append(summary,body);
      if(row.gross!=null){
        const label=node('label','Actual round-trip fees allocated to this close ($) ');
        const amount=document.createElement('input');
        amount.type='number';amount.min='0';amount.step='0.01';amount.placeholder='Use estimate';
        if(row.actual!=null)amount.value=String(row.actual);
        const note=node('small','');
        amount.onchange=()=>{
          if(!amount.checkValidity())return;
          try{
            if(amount.value==='')localStorage.removeItem(key);
            else localStorage.setItem(key,amount.value);
            const updated=journalEntry(events,fee.valueAsNumber,amount.value===''?null:amount.valueAsNumber);
            body.textContent=journalText(updated).split('\n').slice(1).join('\n');
            note.textContent='Saved locally';
          }catch{note.textContent='Unable to save fees';}
        };
        label.append(amount);
        card.append(label,note);
      }
      cards.push(card);
    }
    output.replaceChildren(...cards);
    if(!records.length)output.textContent='No terminal fills with context recorded on this device yet.';
  }
  async function refresh(){
    if(!panel.open||busy)return;
    busy=true;
    try{
      const data=await window.__TAURI__.core.invoke('execution_snapshot');
      const rows=data.records.map(events=>({events,row:journalEntry(events,null)})).filter(x=>x.row);
      records=rows.sort((a,b)=>b.row.submitted-a.row.submitted).map(x=>x.events);
      lost=data.lost;
      render();
    }catch{output.textContent='Local trade observations unavailable.';}
    finally{busy=false;}
  }
  if(panel){
    panel.ontoggle=refresh;
    document.getElementById('journalRefresh').onclick=refresh;
    fee.onchange=render;
  }
}
