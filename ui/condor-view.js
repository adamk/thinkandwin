'use strict';
const condorView=(()=>{
  const pts=n=>(n/10000).toFixed(4).replace(/00$/,'');
  const name=o=>o.kind==='IC'?'Iron condor':'Reverse iron condor';
  const entry=o=>o.kind==='IC'?'credit':'debit';
  const exit=o=>o.kind==='IC'?'debit':'credit';
  const legs=o=>o.strikes.map((k,i)=>(condor.buys(o,i)?'Long ':'Short ')+k+(i<2?'P':'C'));
  function fields(f,o,live=false){
    const kind=o?.kind??f('Side').value,ic=['IC','RIC'].includes(kind),reverse=kind==='RIC';
    f('Vertical').hidden=f('VerticalRules').hidden=ic;
    f('Condor').hidden=!ic;
    if(live)f('Manual').hidden=!ic;
    f('Plan').hidden=!ic||(live&&f('After').value!=='auto');
    f('Premium').textContent=reverse?'Max debit (pts)':'Limit credit (pts)';
    if(!live){
      f('CloseLabel').textContent=reverse?'Min credit (pts)':'Max debit (pts)';
      f('Debit').placeholder=reverse?'Natural rounded down':'Natural rounded up';
    }
    if(!ic)return;
    f('WingRow').hidden=reverse;
    f('GoalLabel').textContent=reverse?'Target credit':'Target debit';
    f('BarrierLabel').textContent=reverse?'Stop credit':'Stop debit';
    const mode=f('Rule').value;
    for(const k of ['Put','Call']){
      f(k+'Label').textContent=k+(mode==='em'?' EM multiple':mode==='delta'?' delta (1–50)':reverse?' long strike':' short strike');
      f(k).placeholder=mode==='manual'?'Strike':mode==='delta'?'e.g. 10':'e.g. 3';
    }
    for(const opt of f('Timer').options??[])opt.textContent=exitTime(exchangeClock().day,Number(opt.value));
  }
  function optional(f,k){
      const input=f(k);
      if(input.validity?.badInput||input.value&&!/^(?:\d+|\d*\.\d{1,2})$/.test(input.value))
        throw Error('Use positive limits in nickel steps.');
      return input.value?Math.round(Number(input.value)*10000):null;
  }
  function readPlan(f,kind){
    return {target:optional(f,'Goal'),stop:optional(f,'Barrier'),minutes:Number(f('Timer').value),
      sideStop:kind==='IC'?optional(f,'WingStop'):null};
  }
  // Paper prices use account cents. Native Live orders use hundredths of a point.
  function livePlan(f,kind,day,width,limit){
    const plan=readPlan(f,kind);
    if(!spxwClose(day)||!['30','20','15','10','0'].includes(f('Timer').value))throw Error('Check the expiration session and exit time.');
    if(!plan.minutes&&!plan.stop&&!plan.target&&!plan.sideStop)
      throw Error('Choose a target, stop or scheduled exit, or select manual exits.');
    const date='20'+day.slice(0,2)+'-'+day.slice(2,4)+'-'+day.slice(4);
    condor.plan({kind,date,width:width*100,limit:limit*100,plan});
    const points=x=>x===null?null:x/100;
    return {target:points(plan.target),stop:points(plan.stop),sideStop:points(plan.sideStop),minutes:plan.minutes};
  }
  function liveSummary(kind,day,levels){
    if(!levels)return 'Manual exits';
    const {target,stop,sideStop,minutes}=levels;
    const reverse=kind==='RIC',unit=reverse?'credit':'debit';
    const value=n=>(n/100).toFixed(2);
    return [target&&'Target '+unit+(reverse?' ≥ ':' ≤ ')+value(target),
      stop&&'Stop '+unit+(reverse?' ≤ ':' ≥ ')+value(stop),
      sideStop&&'Either side debit ≥ '+value(sideStop),exitTime(day,minutes)].filter(Boolean).join(' · ');
  }
  function editor(f,o,expired){
    const edit=f('CondorEdit'),plan=f('Plan');
    const show=o?.kind&&o.phase==='Open'&&!expired;
    if(show&&edit.hidden){
      f('PlanEditor').append(plan);
      f('PlanNote').textContent='Changes apply on the next fresh snapshot after saving.';
      f('Goal').value=o.plan.target?pts(o.plan.target):'';
      f('Barrier').value=o.plan.stop?pts(o.plan.stop):'';
      f('WingStop').value=o.plan.sideStop?pts(o.plan.sideStop):'';
      f('Timer').value=String(o.plan.minutes);
    }else if(!show&&!edit.hidden){
      f('Ticket').insertBefore(plan,f('Risk'));
      edit.open=false;
      for(const k of ['Goal','Barrier','WingStop'])f(k).value='';
      f('Timer').value='20';
    }
    edit.hidden=!show;
  }
  function read(f,chain,now,settings,live=true){
    const kind=f('Side').value,number=k=>Number(f(k).value);
    const o={...condor.select(kind,chain,{mode:f('Rule').value,put:number('Put'),call:number('Call'),
      pw:number('PW'),cw:number('CW')},now),...settings,phase:'Working',filled:0,closed:0,gross:0,
      paid:0,slip:0,entryFees:0,exitFees:0,log:[],plan:live?null:readPlan(f,kind)};
    const getQuote=live===false?condor.paperQuote:condor.quote;
    const p=getQuote(o,chain,now),mode=f('Pricing').value;
    o.times=p.times;
    if(!['Mid','Natural','Custom'].includes(mode))throw Error('Choose package pricing.');
    o.limit=condor.limit(o,mode==='Custom'?optional(f,'Price'):mode==='Natural'?condor.natural(o,p.entry,true):Math.round(p.mid/500)*500);
    if(mode!=='Custom')f('Price').value=pts(o.limit);
    return {o,p};
  }
  function rules(o){
    const {target,stop,sideStop,minutes}=o.plan;
    return [target&&'Target '+pts(target),stop&&'Stop '+pts(stop),sideStop&&'Either side ≥ '+pts(sideStop),
      exitTime(condor.plan(o).day,minutes)].filter(Boolean).join(' · ');
  }
  function summary(o,p){
    const gap=p.longTime-p.shortTime;
    return o.qty+' × SPXW '+name(o)+' · '+legs(o).join(' / ')+
      '\nLimit '+entry(o)+' '+pts(o.limit)+' · Total '+entry(o)+' '+dollars(o.limit*o.qty)+' · Natural '+pts(p.entry)+' · Mid '+pts(p.mid)+
      ' · Closing '+exit(o)+' '+pts(p.exit)+(o.em?' · '+o.atm+' ATM straddle '+o.em.toFixed(2):'')+
      (gap>condor.strictGap?'\nPaper only · Quote gap '+gap+' ms exceeds the Live limit of '+condor.strictGap+' ms.':
        p.ageAtCheck>=condor.strictAge?'\nPaper only · Oldest quote '+p.ageAtCheck+' ms at review. Live requires under '+condor.strictAge+' ms.':'')+
      (o.plan?'\n'+rules(o):'');
  }
  function history(o){
    const t=paperTotals(o);
    return [o.date+' · '+name(o)+' · '+o.phase+' · '+(o.reason||''),
      o.legs.map((id,i)=>(condor.buys(o,i)?'Buy ':'Sell ')+id).join(' / '),
      o.filled+' of '+o.qty+' filled · '+o.closed+' closed · Limit '+entry(o)+' '+pts(o.limit),
      'Realized gross '+dollars(t.realized)+' · Net '+dollars(t.realizedNet)+' · Fees '+dollars(t.fees)+
      ' · Slippage vs fill mid '+dollars(o.slip),
      ...o.log.map(row=>new Date(row.time).toISOString()+' '+row.action+' × '+row.n+' @ '+pts(row.price)+' · Mid '+pts(row.mid)+
        ' · Bid/ask '+row.quotes.map(q=>q.join('/')).join(' | '))].join('\n');
  }
  function card(box,o,p,t,end,add){
    const open=o.filled-o.closed;
    add(box,'strong','SPXW · '+name(o)+' · '+o.strikes.join(' / '),'posHeading');
    add(box,'div',(end?'Expired':o.phase)+' · '+open+' open · '+o.closed+' closed · '+o.filled+' of '+o.qty+' entered','posState');
    add(box,'div',legs(o).join(' · '));
    if(o.reason)add(box,'div',o.reason,'posOrder');
    if(!end&&o.phase==='Working')add(box,'div','Entry '+entry(o)+' limit '+pts(o.limit)+(o.scaling?' · Unfilled additions are canceled on an exit trigger.':' · Exits wait for entry completion or cancellation of the remainder.'),'posWarning');
    if(!end&&o.phase==='Closing')add(box,'div','Closing '+exit(o)+' limit '+pts(o.closeLimit)+' · '+(o.closeTo-o.closed)+' remaining','posWarning');
    if(open&&!end&&(o.phase==='Open'||o.scaling&&o.phase==='Working'))add(box,'div',rules(o),'posOrder');
    if(o.filled){
      const grid=add(box,'div','','posGrid');
      for(const [label,value] of [['Trade net P&L',t.net==null?'—':dollars(t.net)],['Realized net',dollars(t.realizedNet)],
        ['Avg entry '+entry(o),pts(Math.abs(o.gross/o.filled))],['Closing '+exit(o),p&&open?pts(p.exit):'—'],
        ['Fees',dollars(t.fees)],['Slippage vs mid',dollars(o.slip)],['Avg exit / settlement',o.closed?pts(Math.abs(o.paid/o.closed)):'—'],
        ['Open after entry fees',open&&t.unrealizedNet!=null?dollars(t.unrealizedNet):'—']]){
        const cell=add(grid,'div','');add(cell,'small',label);add(cell,'strong',value);
      }
    }
    if(p&&open)add(box,'small','Put '+exit(o)+' '+pts(o.kind==='IC'?p.put.ask:p.put.bid)+' · Call '+exit(o)+' '+pts(o.kind==='IC'?p.call.ask:p.call.bid));
    const details=add(box,'details','');
    add(details,'summary','Contracts and execution details');add(details,'pre',history(o));
  }
  function chart(box,o,previewTime='',stale=false){
    box.hidden=true;box.replaceChildren();
    if(!o||o.phase==='Canceled'||o.filled&&o.closed===o.filled)return;
    const n=o.filled?o.filled-o.closed:o.qty,v=o.filled?Math.abs(o.gross/o.filled):o.limit;
    const [a,b,c,d]=o.strikes,pad=(d-a)*.08;
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 600 184');svg.setAttribute('role','img');
    svg.setAttribute('aria-label','SPX at expiration, strikes '+o.strikes.join(', '));
    const x=k=>6+588*(k-a+pad)/(d-a+2*pad);
    const y=amount=>12+100*(o.kind==='IC'?amount/o.width:1-amount/o.width);
    const line=(points,color,size)=>{
      const path=document.createElementNS(svg.namespaceURI,'polyline');
      path.setAttribute('points',points);path.setAttribute('fill','none');path.setAttribute('stroke',color);
      path.setAttribute('stroke-width',size);svg.append(path);
    };
    const label=(at,baseline,value,size,color)=>{
      const text=document.createElementNS(svg.namespaceURI,'text');
      text.setAttribute('x',at);text.setAttribute('y',baseline);
      text.setAttribute('text-anchor','middle');text.setAttribute('font-size',size);
      text.setAttribute('fill',color);text.textContent=String(value);svg.append(text);
    };
    // Move labels only. Keep the payoff and tick marks on the true strike scale.
    const labels=o.strikes.map(x);
    for(let i=1;i<4;i++)labels[i]=Math.max(labels[i],labels[i-1]+60);
    labels[3]=Math.min(568,labels[3]);
    for(let i=2;i>=0;i--)labels[i]=Math.min(labels[i],labels[i+1]-60);
    line('6,122 594,122','#547184',1);
    o.strikes.forEach((strike,i)=>{
      const at=x(strike);
      line(at+',12 '+at+',122','#354c60',1);
      line(at+',122 '+labels[i]+',134','#8daabb',1.25);
      label(labels[i],151,strike,16,'#e2eff8');
    });
    label(300,176,'SPX at expiration',14,'#b4c8d7');
    line('6,'+y(v)+' 594,'+y(v),'#889fb4',1);
    line([a-pad,a,b,c,d,d+pad].map(k=>x(k)+','+y(condor.payoff(o,k*100))).join(' '),stale?'#90a7bb':'#64e3bf',3);
    const caption=document.createElement('small'),list=document.createElement('div');
    list.className='icLegs';
    for(const label of legs(o)){const item=document.createElement('strong');item.textContent=label;list.append(item);}
    const be=[v<=(b-a)*10000&&(b-v/10000).toFixed(2),v<=(d-c)*10000&&(c+v/10000).toFixed(2)].filter(Boolean);
    caption.textContent='Expiration P&L × '+n+' before fees · Break-even '+be.join(' / ')+
      ' · Put tail / center / call tail '+[a,b,d].map(k=>dollars(condor.sign(o)*(v-condor.payoff(o,k*100))*n)).join(' / ');
    if(previewTime){
      const note=document.createElement('small');
      if(stale)note.setAttribute('style','color:#ffcc80');
      note.textContent=(stale?'Last preview · For reference only':'Preview')+' · '+previewTime+' · '+entry(o)+' limit '+pts(v);
      box.append(note);
    }
    box.append(list,svg,caption);box.hidden=false;
  }
  return {rules,fields,editor,readPlan,livePlan,liveSummary,read,summary,history,card,chart};
})();
