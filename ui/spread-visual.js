'use strict';
window.spreadVisual=function(field,chain,p,qty,credit,blocked){
  const box=field('Visual');
  clearTimeout(box.expiry);
  if(!p){box.hidden=true;box.replaceChildren();return;}
  const [a,b]=[p.shortId,p.longId].map(id=>chain.quotes.find(q=>q.symbol===id));
  if(!a||!b){box.hidden=true;box.replaceChildren();return;}
  const points=n=>(n/10000).toFixed(2);
  const info=document.createElement('div');
  function row(text,tag='div'){
    const el=document.createElement(tag);
    el.textContent=text;
    info.append(el);
    return el;
  }
  row(a.strike+' / '+b.strike+' '+(a.side==='P'?'put':'call')+' · '+points(p.width)+' pts wide','strong');
  if(!p.position){
  row('Open · short bid '+a.bid.toFixed(2)+' − long ask '+b.ask.toFixed(2)+' = '+points(p.credit));
  row('Close · short ask '+a.ask.toFixed(2)+' − long bid '+b.bid.toFixed(2)+' = '+points(p.debit));
  row('Mid '+((p.credit+p.debit)/20000).toFixed(3)+' · Bid–ask gap '+points(p.debit-p.credit)+' pts');
  }else{
    row(p.position);
    row('Expiration payoff only · excludes fees and prior exits.');
  }
  box.replaceChildren();
  box.append(info);
  box.hidden=false;
  if(!p.position)box.expiry=setTimeout(()=>{box.hidden=true;box.replaceChildren();},Math.max(0,Math.min(p.shortTime,p.longTime)+15000-Date.now()));
  if(!(credit>0&&credit<p.width&&qty>0))return;
  const t={side:a.side,strike:a.strike,width:p.width/10000,qty};
  const amounts={gain:credit*qty,risk:(p.width-credit)*qty};
  const be=t.strike+(t.side==='P'?-1:1)*credit/10000;
  const graph=settlement(t,amounts,be);
  row((p.position?(p.pending?'Estimated credit ':'Avg fill credit '):blocked?'Blocked · hypothetical at natural ':'Preview at ')+(credit%100?(credit/10000).toFixed(4):points(credit))+' × '+qty,'strong');
  row('Break-even '+be.toFixed(2)+' · before fees');
  const chart=document.createElement('div');
  const label=document.createElement('strong');
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 400 128');
  svg.setAttribute('aria-hidden','true');
  function draw(tag,attrs,text){
    const el=document.createElementNS(svg.namespaceURI,tag);
    for(const [key,value] of Object.entries(attrs))el.setAttribute(key,value);
    if(text)el.textContent=text;
    svg.append(el);
    return el;
  }
  const put=t.side==='P',green='#61e1bd',red='#ff928a';
  const {low,high,x,zero}=graph;
  draw('path',{d:'M8 '+zero+' H392',stroke:'#8494a6','stroke-dasharray':'4 4'});
  for(const [pos,strike] of [[110,low],[290,high]]){
    draw('path',{d:'M'+pos+' 10 V106',stroke:'#455464'});
    draw('text',{x:pos,y:124,fill:'#ccdae5','text-anchor':'middle','font-size':13},String(strike));
  }
  for(const left of [true,false]){
    const win=left!==put,y=win?12:104,color=win?green:red;
    draw('path',{d:'M'+(left?8:392)+' '+y+' H'+(left?110:290)+' L'+x+' '+zero,stroke:color,'stroke-width':3,fill:'none'});
    draw('text',{x:left?8:392,y:win?31:95,fill:color,'text-anchor':left?'start':'end','font-size':13},dollars(win?amounts.gain:-amounts.risk));
  }
  if(!p.position&&Number.isFinite(chain.spot)&&chain.spot>0){
    const xSpot=settlement(t,amounts,chain.spot).x;
    const at=Math.max(8,Math.min(392,xSpot));
    draw('path',{d:'M'+at+' 7 V107',stroke:'#ffca75','stroke-dasharray':'3 3','stroke-width':1.5});
    draw('text',{x:at+(at>200?-4:4),y:63,fill:'#ffca75','text-anchor':at>200?'end':'start','font-size':12},
      (xSpot<8?'← ':'')+'SPX '+chain.spot.toFixed(2)+(xSpot>392?' →':''));
  }
  const dot=draw('circle',{r:5,fill:'white',stroke:'#172734'});
  const slider=document.createElement('input');
  slider.type='range';
  slider.min=low-t.width*102/180;
  slider.max=high+t.width*102/180;
  slider.step='any';
  const key=p.shortId+' / '+p.longId;
  if(box.pairKey!==key){box.pairKey=key;box.settlementSpot=null;}
  slider.value=box.settlementSpot??be;
  slider.setAttribute('aria-label','SPX settlement at expiration');
  slider.oninput=e=>{
    e?.stopPropagation();
    const spot=Math.round(Number(slider.value)*100)/100;
    if(e)box.settlementSpot=spot;
    const result=settlement(t,amounts,spot);
    dot.setAttribute('cx',result.x);
    dot.setAttribute('cy',result.y);
    label.textContent='Expiration P&L at '+spot.toFixed(2)+' · '+dollars(result.pnl);
  };
  slider.oninput();
  chart.append(label,svg,slider);
  box.append(chart);
};

// Position payoff uses contract terms and entry basis only. Quote expiry affects marks separately.
window.positionPayoff=function(box,position){
  const clear=()=>{box.hidden=true;box.chartKey=null;box.pairKey=null;box.replaceChildren();};
  if(!position)return clear();
  const {short,long,qty,credit,pending=false}=position;
  const leg=symbol=>({symbol,side:symbol[12],strike:Number(symbol.slice(13))/1000});
  const quotes=[leg(short),leg(long)];
  const width=Math.abs(quotes[0].strike-quotes[1].strike)*10000;
  if(!Number.isInteger(qty)||qty<=0||!(credit>0&&credit<width)||!['P','C'].includes(short[12]))return clear();
  const key=[short,long,qty,credit,pending].join('|');
  if(box.chartKey===key)return;
  const positionLabel=pending?'Working order · hypothetical if filled':qty+' open · remaining spreads only';
  window.spreadVisual(()=>box,{quotes},{shortId:short,longId:long,width,position:positionLabel,pending},qty,credit,false);
  box.chartKey=key;
};

// Only offer the displayed contracts. Never substitute another pair on click.
function nearbyPairs(chain,side,width,now,rule){
  const sign=side==='P'?-1:1;
  if(!Number.isFinite(chain.spot)||chain.spot<=0||!Number.isInteger(width)||width<=0)return [];
  const byStrike=new Map(),out=[];
  for(const q of chain.quotes)if(q.side===side)byStrike.set(q.strike,byStrike.has(q.strike)?null:q);
  for(const q of byStrike.values()){
    if(!q||sign*(q.strike-chain.spot)<=0||q.strike===rule.current)continue;
    const wing=byStrike.get(q.strike+sign*width);
    if(!wing)continue;
    try{
      const p=(rule.paper?paperPreviewPair:paperPair)(chain,q.symbol,wing.symbol,now);
      if(quoteIssue(p))continue;
      const price={value:rule.custom};
      const limit=entryCredit(k=>k==='Price'?price:{value:rule.mode},p);
      if(!(limit>0&&limit<p.width))continue;
      if(rule.take){
        const stop=rule.paper?paperTrigger(limit,1,rule.multiple):Math.ceil(limit*rule.multiple/500)*500;
        const cap=stop+rule.buffer;
        if((rule.take!==100&&!captureDebit(limit,1,rule.take))||p.debit>=stop||stop>=p.width||
           (!Number.isSafeInteger(cap)||cap%500||cap<stop||cap>=p.width))continue;
      }
      const delta=Number.isFinite(q.delta)&&sign*q.delta>0&&Math.abs(q.delta)<=1?Math.abs(q.delta)*100:null;
      out.push({strike:q.strike,wing:wing.strike,delta,limit,debit:p.debit,credit:p.credit,
        distance:Math.abs(q.strike-chain.spot),until:Math.min(p.shortTime,p.longTime)+(rule.paper?paperPreviewAge:15000)});
    }catch{continue;}
  }
  return out.sort((a,b)=>(rule.delta?
    (a.delta===null?101:Math.abs(a.delta-rule.delta))-(b.delta===null?101:Math.abs(b.delta-rule.delta)):0)||a.distance-b.distance);
}
// Keep the last Paper strike context in place without leaving clickable quotes.
window.pausePaperPicker=function(field){
  const box=field('Picker');
  if(box.hidden||box.hasAttribute?.('data-expired'))return;
  clearTimeout(box.expiry);
  box.toggleAttribute?.('data-expired',true);
  const badge=box.querySelector?.('strong'),summary=box.querySelector?.('summary');
  if(badge)badge.textContent='Last snapshot · '+badge.textContent;
  if(summary)summary.textContent='Nearby OTM spreads · Waiting for fresh quotes';
  for(const button of box.querySelectorAll?.('button')??[])button.disabled=true;
};
window.strikePicker=function(field,chain,paper,choose){
  const box=field('Picker');
  box.toggleAttribute?.('data-expired',false);
  clearTimeout(box.expiry);
  box.hidden=true;box.replaceChildren();
  if(!chain||!Number.isSafeInteger(chain.received))return;
  const now=Date.now(),age=now-chain.received;
  const lifetime=paper?paperPreviewAge:15000;
  if(age<0||age>=lifetime)return;
  const side=field('Side').value,w=Number(field('Width').value),k=Number(field('Strike').value);
  const spot=chain.spot;
  const add=(tag,text)=>{
    const el=document.createElement(tag);
    el.textContent=text;box.append(el);return el;
  };
  box.hidden=false;
  let until=chain.received+lifetime;
  const expire=()=>{if(paper)return window.pausePaperPicker(field);box.hidden=true;box.replaceChildren();};
  box.expiry=setTimeout(expire,until-now);
  if(!Number.isFinite(spot)||spot<=0){add('small','SPX unavailable · Cannot verify out-of-the-money strikes.');return;}
  const gap=(k-spot)*(side==='P'?-1:1);
  const state=gap===0?'ATM':gap>0?'OTM':'ITM';
  const badge=add('strong','SPX '+spot.toFixed(2)+(k>0?' · '+k+' '+(side==='P'?'put':'call')+' · '+state+' · '+Math.abs(gap).toFixed(2)+' pts ('+(100*Math.abs(gap)/spot).toFixed(2)+'%)':''));
  if(k>0&&gap<0)badge.className='strikeWarning';
  if(!(Number.isInteger(w)&&w>0))return;
  const mode=field('Pricing').value;
  const custom=field('Price').value;
  if(mode==='Custom'&&!custom){add('small','Enter your custom credit to compare pairs.');return;}
  const rule={current:k,delta:Number(field('Delta').value),mode,custom,
    take:Number(field('Take').value),paper,multiple:paper?Number(field('Stop').value==='custom'?field('StopCustom').value:field('Stop').value):Number(field('Stop').value)/10,
    buffer:field('Execution').value==='Buffered'?Math.round(Number(field('Buffer').value)*10000):0};
  const choices=nearbyPairs(chain,side,w,now,rule).slice(0,3);
  if(!choices.length){add('small','No other fresh OTM pair fits this width and exit settings.');return;}
  const details=add('details','');
  details.open=box.expanded??(!k||gap<=0);
  const summary=document.createElement('summary');
  summary.textContent='Nearby OTM spreads · '+w+' pts wide · select to preview';
  details.append(summary);
  details.ontoggle=()=>{if(details.isConnected)box.expanded=details.open;};
  const row=document.createElement('div');details.append(row);
  for(const c of choices){
    const button=document.createElement('button');
    button.type='button';
    button.textContent=c.strike+' / '+c.wing+(c.delta===null?'':' · '+c.delta.toFixed(1)+'Δ')+
      '\nNatural '+(c.credit/10000).toFixed(2)+' · Close '+(c.debit/10000).toFixed(2);
    until=Math.min(until,c.until);
    button.onclick=()=>{
      if(button.disabled||!button.isConnected||Date.now()>=until){expire();return;}
      box.expanded=false;
      choose(c.strike);
    };
    row.append(button);
  }
  clearTimeout(box.expiry);box.expiry=setTimeout(expire,Math.max(0,until-Date.now()));
};
