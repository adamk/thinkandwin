'use strict';
window.spreadVisual=function(field,chain,p,qty,credit,blocked){
  const box=field('Visual');
  clearTimeout(box.expiry);
  box.hidden=true;
  box.replaceChildren();
  if(!p)return;
  const [a,b]=[p.shortId,p.longId].map(id=>chain.quotes.find(q=>q.symbol===id));
  if(!a||!b)return;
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
