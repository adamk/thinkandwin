import demo from './demo.mjs';
import { synchronizedPair } from './market.mjs';
import { buildSpreads, chooseDelta, spreadRisk, expirationPnl, normalizeWorkbenchFile } from './workbench.mjs';
import { PAPER_KEY, createPaperDesk, paperMetrics, paperCsv } from './paper.mjs';
const $ = id => document.getElementById(id);
let data = null, selected = null;
let paperDesk = null, paperError = null, demoTick = 0;
let journalKey, nativeReady=false;
const market=$('marketDataSelector');
const nativeSelected=()=>market.value==='opra'||market.value==='indicative';
function loadedSource(){
  if(journalKey===PAPER_KEY+'.native')return data.source.feedRequested;
  return journalKey===PAPER_KEY+'.imported'?'imported':'synthetic';
}
function quoteActionsReady(){
  return market.value===loadedSource()&&(!nativeSelected()||nativeReady);
}
// Replays use their capture clock. Native actions must still have a valid
// snapshot and a synchronized pair when the user clicks.
function requireCurrentPair(terms){
  if(market.value!==loadedSource())throw Error('Load the selected market data before simulating a fill.');
  if(journalKey!==PAPER_KEY+'.native')return;
  const leg=symbol=>data.rows.find(r=>r.symbol===symbol);
  if(!nativeReady||nativeRequest||!terms||!synchronizedPair(leg(terms.short),leg(terms.long),Date.now())){
    throw Error('Refresh Alpaca quotes. Both legs must be fresh and within 1.5s of each other.');
  }
}
function selectJournal(source){
  const key=PAPER_KEY+'.'+source;
  if(key===journalKey)return;
  journalKey=key;
  paperDesk=null;
  paperError=null;
  try { paperDesk=createPaperDesk(window.localStorage,{key}); }
  catch(e){ paperError=e.message; }
  $('journalSource').textContent=source==='synthetic'?'Synthetic journal':
    source==='native'?'Native quote journal':'Imported snapshot journal';
}

const money = n => Number.isFinite(n) ? n.toLocaleString('en-US',{style:'currency',currency:'USD'}) : '—';
const fixed = (n,p=2) => Number.isFinite(n) ? n.toFixed(p) : '—';
const esc = s => String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const when = n => Number.isFinite(n) ? new Date(n).toLocaleString('en-US',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',month:'short',day:'numeric',hour12:true})+' ET':'Unavailable';
let available = [];
function paint(){
  if (!data) return;
  const now=Date.parse(data.capturedAt);
  const side=$('side').value,width=Number($('width').value),delta=Number($('delta').value);
  const qty=Number($('qty').value), fee=Number($('fee').value);
  const spot=Number.isFinite(data.spot)?data.spot:null;
  available=buildSpreads(data.rows,{side,width,spot,now,expirationCode:data.expirationCode});
  $('spot').textContent=spot==null?'UNAVAILABLE':spot.toLocaleString('en-US',{maximumFractionDigits:2});
  $('spotTime').textContent=data.spotTime?when(data.spotTime):'No entitlement / unavailable';
  $('contractCount').textContent=data.rows.length.toLocaleString();
  $('captured').textContent=when(now).split(' ET')[0];
  $('date').textContent='Expiration '+data.date;
  const fresh=data.rows.filter(r=>Number.isFinite(r.time)&&now>=r.time&&now-r.time<15000).length;
  $('dataQuality').textContent=`${fresh} / ${data.rows.length}`;
  $('qualityDesc').textContent='Rows <15s old at capture · Pairs ≤1.5s apart';
  $('sourceBadge').textContent=loadedSource()==='synthetic'?'SYNTHETIC DEMO':
    (loadedSource()==='imported'?'FILE · ':'ALPACA · ')+data.source.feedRequested.toUpperCase();
  $('sourceDetails').textContent=`${data.source.provider} · ${data.source.pages??1} page(s) · ${data.rows.length} usable quotes`;
  $('warning').textContent=[...(data.warnings??[]),'No API writes or orders. Price improvement, queue position, and combo fills are unverified.'].join(' ');
  let requestedStrike=Number($('strike').value);
  let active = delta ? chooseDelta(available,delta) : available.find(p=>p.shortStrike===requestedStrike);
  if (selected && selected.side===side && selected.width===width && available.some(p=>p.short===selected.short)) {
    active = available.find(p=>p.short===selected.short);
  }
  // Deliberately retain manual row if previously clicked; changing side, width, or delta clears it.
  selected=active||null;
  $('pairCount').textContent=`${available.length} PAIRS`;
  const rows=available.slice().sort((a,b)=>Math.abs(a.shortDelta??1)-Math.abs(b.shortDelta??1));
  $('table').innerHTML=rows.length?rows.map((p,i)=>`<tr data-index="${i}" class="${p.short===selected?.short?'selected':''}">
    <td><strong>${esc(p.shortStrike)} / ${esc(p.longStrike)} ${p.side}</strong><small>${p.width}-point vertical</small></td>
    <td>${p.shortDelta==null?'N/A':fixed(100*Math.abs(p.shortDelta),1)+' Δ'}</td>
    <td>${p.distance==null?'SPX spot unavailable':fixed(p.distance,1)+' pts'}</td>
    <td>${fixed(p.naturalCredit)}</td><td>${fixed(p.midpoint)}</td>
    <td>${p.maxDisplayedLots??'UNKNOWN'}</td>
    <td><span class="tag">${p.referenceOnly?'REFERENCE':'OPRA REQUEST'}</span></td>
  </tr>`).join(''):'<tr><td colspan="7">No fresh and valid pairs at this width in the selected expiration. Refresh a full snapshot or load the synthetic demo.</td></tr>';
  for (const tr of $('table').querySelectorAll('tr[data-index]')) {
    tr.onclick=()=>{selected=rows[Number(tr.dataset.index)];$('delta').value='0';$('strike').value=selected.shortStrike;paint();};
  }
  if (!selected){
    $('selectionMsg').textContent=available.length?'No delta match. Select Manual strike or click a pair.':'No eligible SPXW pair. Check quote age and the 1.5s leg timing limit.';
    for(const id of ['shortLeg','longLeg','natural','mid','credit','maxProfit','maxLoss','breakeven','scenarioPnl'])$(id).textContent='—';
    $('pairDetails').textContent='Select an eligible spread';$('chart').replaceChildren();return;
  }
  const credit=$('pricing').value==='mid'?selected.midpoint:selected.naturalCredit;
  const risk=spreadRisk(selected,{credit,quantity:qty,feePerContractPerSide:fee});
  $('shortLeg').textContent=`${selected.shortStrike} ${side==='P'?'PUT':'CALL'}`;
  $('longLeg').textContent=`${selected.longStrike} ${side==='P'?'PUT':'CALL'}`;
  $('pairDetails').textContent=`${selected.shortDelta==null?'Delta not available':fixed(Math.abs(selected.shortDelta)*100,1)+'-delta short'} · ${selected.distance==null?'Distance unknown':selected.distance+' pts from SPX'} · Legs ${selected.skewMs} ms apart · As of ${when(now)}`;
  $('natural').textContent=fixed(selected.naturalCredit);
  $('mid').textContent=fixed(selected.midpoint,3);
  $('credit').textContent=fixed(credit,3);
  $('maxProfit').textContent=risk?money(risk.maxProfitAfterEstimatedFees):'INVALID';
  $('maxLoss').textContent=risk?money(risk.feeAdjustedMaxLoss):'INVALID';
  $('breakeven').textContent=risk?fixed(risk.breakEvenAtExpiration):'—';
  const s=Number($('futureSpot').value);
  const pnl=expirationPnl(selected,{credit,quantity:qty,feePerContractPerSide:fee,spotAtExpiration:s});
  $('scenarioPnl').textContent=money(pnl);
  $('scenarioPnl').style.color=pnl===null?'var(--text)':pnl>=0?'#a3eed5':'var(--red)';
  $('selectionMsg').textContent=selected.referenceOnly?'Reference-only feed: do NOT infer trade execution quality.':
    `Spread selected. ${selected.maxDisplayedLots==null?'Displayed size unavailable.':`Min. displayed leg size ${selected.maxDisplayedLots} lots.`} Quoted market does not guarantee a complex-order fill.`;
  drawChart(selected,credit,qty,fee,spot||s);
}
function drawChart(spread,credit,qty,fee,center){
  const svg=$('chart'); svg.replaceChildren();
  const NS='http://www.w3.org/2000/svg';
  const add=(tag,attrs,text)=>{const x=document.createElementNS(NS,tag);Object.entries(attrs).forEach(([k,v])=>x.setAttribute(k,v));if(text!=null)x.textContent=text;svg.append(x);return x;};
  const left=Math.min(spread.longStrike,spread.shortStrike,center)-spread.width*2;
  const right=Math.max(spread.longStrike,spread.shortStrike,center)+spread.width*2;
  const x=s=>60+(s-left)/(right-left)*790;
  const y0=expirationPnl(spread,{credit,quantity:qty,feePerContractPerSide:fee,spotAtExpiration:left});
  const y1=expirationPnl(spread,{credit,quantity:qty,feePerContractPerSide:fee,spotAtExpiration:right});
  const maxAbs=Math.max(Math.abs(y0??0),Math.abs(y1??0),100);
  const y=p=>135-(p/maxAbs)*93;
  for(let p of [-maxAbs,0,maxAbs]){add('line',{x1:55,y1:y(p),x2:856,y2:y(p),stroke:p===0?'#83b5ae':'#2a414d','stroke-width':p===0?1.5:1});add('text',{x:5,y:y(p)+4,fill:'#a1b8bc','font-size':'11'},money(p).replace(/\.00$/,''));}
  for(const strike of [spread.longStrike,spread.shortStrike]){add('line',{x1:x(strike),y1:30,x2:x(strike),y2:237,stroke:'#597786','stroke-dasharray':'3 6'});add('text',{x:x(strike)-16,y:258,fill:'#a1b8bc','font-size':'11'},String(strike));}
  let d='';for(let i=0;i<=150;i++){const at=left+(right-left)*i/150;const pnl=expirationPnl(spread,{credit,quantity:qty,feePerContractPerSide:fee,spotAtExpiration:at});d+=`${i===0?'M':'L'}${x(at).toFixed(2)} ${y(pnl).toFixed(2)} `;}
  add('path',{d,stroke:'#78d9c2',fill:'none','stroke-width':3,'stroke-linejoin':'round'});
  const point=expirationPnl(spread,{credit,quantity:qty,feePerContractPerSide:fee,spotAtExpiration:center});
  add('circle',{cx:x(center),cy:y(point),r:5,fill:'#e3b578',stroke:'#fff','stroke-width':1});
}
async function load(dataObj, {keepSelection=false,native=false,imported=false}={}) {
  try {
    data=normalizeWorkbenchFile(dataObj);
    nativeReady=native;
    selectJournal(native?'native':imported?'imported':'synthetic');
    market.value=loadedSource();
    if(!native)$('nativeStatus').textContent='Offline quotes. Choose an Alpaca feed above to test or fetch it.';
    updateFeedControls(false);
    if (!keepSelection) {selected=null;$('strike').value='';}
    if (!keepSelection) $('futureSpot').value=data.spot||6900;
    paint();
    if (paperDesk) {
      try {paperDesk.observe(data);} catch(e) {paperError=e.message;}
    }
    renderPaper();
  }
  catch(e){$('warning').textContent='Cannot load snapshot: '+e.message;throw e;}
}
async function loadDemo(){await load(structuredClone(demo));}
$('demo').onclick=()=>{cancelNativePolling();
loadDemo().catch(e=>$('warning').textContent=e.message);};
$('file').onchange=async ev=>{
  const f=ev.target.files?.[0];
  if(!f)return;
  ev.target.value='';
  cancelNativePolling();
  const generation=nativeGeneration;
  if(f.size>8*1024*1024){$('warning').textContent='Snapshot exceeds 8 MB.';return;}
  try{
    const body=await f.text();
    if(generation===nativeGeneration)await load(JSON.parse(body),{imported:true});
  }catch{
    if(generation===nativeGeneration)$('warning').textContent='Could not load a valid Alpaca snapshot.';
  }
};
for(const id of ['side','width','delta'])$(''+id).onchange=()=>{selected=null;paint();};
for(const id of ['qty','pricing','fee','strike','futureSpot'])$(id).oninput=()=>{if(id==='strike'){selected=null;$('delta').value='0';}paint();};

function renderPaper(){
  const availableDesk=Boolean(paperDesk)&&!paperError;
  for(const id of ['paperEntry','paperClose','paperCancel','paperExport','paperReset','paperSettle'])$(id).disabled=!availableDesk;
  if(!availableDesk){$('paperNotice').textContent=paperError||'Persistent Paper storage unavailable; no simulated orders allowed.';return;}
  const s=paperDesk.snapshot(),m=paperMetrics(s);
  $('paperBalance').textContent=money(m.balance);
  $('paperEquity').textContent=money(m.equity);
  $('paperPnl').textContent=money(m.pnl);
  $('paperTrades').textContent=String(m.trades);
  $('paperNotice').textContent=quoteActionsReady()?s.lastNotice:'Quote simulation paused. Load the selected source to resume.';
  $('paperArchives').textContent=s.previousAccounts.length ? s.previousAccounts.map(x=>`Previous account: ${money(x.seed)} → ${money(x.finalBalance)} (${x.closedTrades} closed trades)`).join(' · ') : 'No previous Paper accounts';
  const p=s.position,w=s.working;
  $('paperPosition').textContent=p ?
    `${p.terms.shortStrike}/${p.terms.longStrike} ${p.terms.side==='P'?'put':'call'} spread · ${p.qty} contract(s) · SIMULATED ${p.credit.toFixed(2)} credit\nClosing debit mark ${fixed(p.markDebit)} · Marked P&L ${money(m.unrealized)}${w?'\nWorking '+w.reason+' '+w.kind+' limit '+fixed(w.limit):'\nAwaiting newer quotes'}` :
    w ? `Working ${w.kind.toUpperCase()} ${w.terms.shortStrike}/${w.terms.longStrike} · Limit ${fixed(w.limit)} · ${w.qty} spread(s). Awaiting a NEW snapshot.` : 'No open Paper position or working order.';
  $('paperEntry').disabled=!quoteActionsReady()||!selected||Boolean(p||w)||data.source.feedRequested==='indicative';
  $('paperClose').disabled=!quoteActionsReady()||!p||Boolean(w)||data.source.feedRequested!==p.source;
  $('paperCancel').disabled=!w;
  $('paperReset').disabled=Boolean(p||w);
  $('paperSettle').disabled=!p||Boolean(w);
  drawPaperEquity(s, m);
  const events=s.history.slice(-20).reverse();
  $('paperHistory').innerHTML=events.length?events.map(x=>`<tr><td>${esc(x.at?when(x.at):'—')}</td><td>${esc(x.event)}</td><td>${esc(x.spread||'—')}</td><td>${x.price==null?'—':fixed(x.price)}</td><td>${x.pnl==null?'—':money(x.pnl)}</td></tr>`).join(''):'<tr><td colspan="5">No Paper activity</td></tr>';
}
function drawPaperEquity(s,m){
  const svg=$('paperEquityChart');svg.replaceChildren();
  const NS='http://www.w3.org/2000/svg';
  const create=(name,attrs,label)=>{const el=document.createElementNS(NS,name);
    for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));
    if(label!=null)el.textContent=label;svg.append(el);return el;};
  const points=[...s.equityCurve.map(x=>x.equity)];
  if(s.position)points.push(m.equity); // Unrealized last point is only a mark.
  const min=Math.min(...points),max=Math.max(...points);
  const span=Math.max(1,max-min),low=min-span*.12,high=max+span*.12;
  const X=i=>75+(points.length<2?0:i/(points.length-1)*775);
  const Y=n=>120-(n-low)/(high-low)*88;
  for(const tick of [min,max]){create('line',{x1:70,y1:Y(tick),x2:860,y2:Y(tick),stroke:'#294653'});
    create('text',{x:8,y:Y(tick)+3,fill:'#9eb5b9','font-size':10},money(tick).replace(/\.00$/,''));}
  const d=points.map((n,i)=>`${i?'L':'M'}${X(i)} ${Y(n)}`).join(' ');
  create('path',{d,fill:'none',stroke:'#FCD72B','stroke-width':3,'stroke-linecap':'round'});
  if(s.position)create('circle',{cx:X(points.length-1),cy:Y(m.equity),r:5,fill:'#e3b578'});
  create('text',{x:80,y:138,fill:'#9eb5b9','font-size':10},
    `${s.equityCurve.length-1} closed trade(s)${s.position?' · last dot is an unrealized mark':''}`);
}
function runPaper(action){
  if(!paperDesk){renderPaper();return;}
  try{action();paperError=null;}catch(e){paperError=null;$('paperNotice').textContent=e.message;return;}
  renderPaper();
}
$('paperEntry').onclick=()=>runPaper(()=>{
  if(!selected||!data)throw Error('Choose a fresh SPXW spread before queuing Paper entry.');
  requireCurrentPair(selected);
  const limit=$('pricing').value==='mid'?selected.midpoint:selected.naturalCredit;
  paperDesk.submitEntry({spread:selected,data,limitCredit:limit,qty:Number($('qty').value),
    fee:Number($('fee').value),take:Number($('paperTake').value),stop:Number($('paperStop').value),
    perTradeCap:Number($('paperCap').value),dailyLoss:Number($('paperDaily').value),
    dailyEntries:Number($('paperEntries').value)});
});
$('paperClose').onclick=()=>runPaper(()=>{
  if(!data)throw Error('Import a current quote snapshot first.');
  requireCurrentPair(paperDesk.snapshot().position?.terms);
  paperDesk.queueExit({data,limitDebit:Number($('paperCloseLimit').value),reason:'MANUAL'});
});
$('paperCancel').onclick=()=>runPaper(()=>paperDesk.cancelWorking());
$('paperReset').onclick=()=>runPaper(()=>{
  if(!confirm('Reset the local Paper account? Previous trade history will be archived locally.'))return;
  paperDesk.reset(Number($('paperSeed').value));
});
$('paperSettle').onclick=()=>runPaper(()=>{
  const s=paperDesk.snapshot(),p=s.position;
  if(!p)throw Error('No open Paper spread.');
  const spot=Number($('paperSettlementSpot').value);
  if(!Number.isFinite(spot)||spot<=0)throw Error('Enter a positive official final SPX level.');
  if(!confirm('Record a MANUAL Paper-only expiration settlement using SPX '+spot+'? This is not an official broker settlement.'))return;
  paperDesk.settle({spot,confirmation:'SETTLE '+p.date});
});
$('paperExport').onclick=()=>runPaper(()=>{
  const csv=paperCsv(paperDesk.snapshot());
  const blob=new Blob([csv],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download='thinkandwin-Alpaca-paper.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});
$('demoAdvance').onclick=()=>{
  if(!data||!quoteActionsReady()||loadedSource()!=='synthetic'){
    $('paperNotice').textContent='Advance synthetic ticks only after selecting Reset synthetic demo.';return;
  }
  const mode=$('demoMotion').value;
  const s=paperDesk?.snapshot(),terms=s?.working?.terms||s?.position?.terms||selected;
  const base=Date.parse(data.capturedAt);
  demoTick+=1;
  const rows=data.rows.map(r=>{
    const x={...r,time:r.time+20000};
    if(terms && r.symbol===terms.short && mode!=='flat') {
      const diff=mode==='entry'?0.20:mode==='favorable'?-0.20:0.35;
      x.bid=Math.max(0.01,Math.round((r.bid+diff)*100)/100);
      x.ask=Math.max(x.bid,Math.round((r.ask+diff)*100)/100);
    }
    return x;
  });
  load({...data,capturedAt:new Date(base+20000).toISOString(),rows,
    warnings:[`SYNTHETIC DEMO tick ${demoTick}. Manufactured prices are NOT real quotes or fills.`]},
    {keepSelection:true}).catch(e=>$('paperNotice').textContent=e.message);
};

// The webview can submit new keys but cannot retrieve stored values.
// Browser previews have no IPC and retain file-import/synthetic behavior only.
let nativeChain=false,connectionBusy=false;
let nativeTimer = null, nativeRequest = false, nativeGeneration = 0;
const hasNative = Boolean(window.__TAURI__?.core?.invoke);
$('nativeControls').hidden = !hasNative;
$('indicativeOption').disabled=$('opraOption').disabled=!hasNative;
function updateFeedControls(redraw=true){
  const blocked=!hasNative||!nativeSelected()||nativeRequest||connectionBusy;
  $('nativeFetch').disabled=$('feedCheck').disabled=blocked;
  $('nativeAuto').disabled=connectionBusy||!nativeSelected()||!nativeChain;
  if(redraw&&data)renderPaper();
}
function verifyNative(snapshot,feed){
  if(snapshot?.broker!=='alpaca'||snapshot.source?.provider!=='Alpaca'||
     snapshot.source.feedRequested!==feed)throw Error('Unexpected Alpaca feed.');
  normalizeWorkbenchFile(snapshot);
}
function cancelNativePolling() {
  nativeReady=false;
  nativeChain=false;
  nativeGeneration++;
  clearTimeout(nativeTimer);
  nativeTimer = null;
  $('nativeAuto').checked = false;
  updateFeedControls();
}
// Render known categories only. Never display raw IPC or provider details.
function feedFailure(error){
  const message=String(error);
  const code=/^(?:Error: )?(?:Alpaca )?HTTP (\d{3})\b/.exec(message)?.[1];
  const opra=market.value==='opra';
  const label=opra?'OPRA':'Indicative';
  const empty=message.includes('same-day SPXW');
  if(['401','403','429'].includes(code)||empty||message.includes('Alpaca credentials')){
    cancelNativePolling();
  }
  if(code==='401')return label+' · HTTP 401. Check your Alpaca paper keys in Connection.';
  if(code==='403')return label+' · HTTP 403. Access denied. '+(opra?
    'Check OPRA and SPXW access. Choose Indicative for reference quotes or Synthetic demo for practice.':
    'Check SPXW access for these keys or choose Synthetic demo for practice.');
  if(code==='429')return label+' · HTTP 429. Wait before fetching a new chain.';
  if(empty)return label+' · No eligible same-day SPXW quotes. Try again during the regular session.';
  if(message.includes('Alpaca credentials'))return 'Open Connection to add your Alpaca paper keys.';
  if(message.includes('secure storage')||message.includes('Alpaca record'))return 'Check Alpaca keys and secure storage in Connection.';
  if(message.includes('unsynchronized'))return label+' · Refresh both legs. Quotes must be fresh and within 1.5 seconds of each other.';
  return label+' unavailable. Check Connection and try again.';
}
function scheduleNative() {
  clearTimeout(nativeTimer);
  if (connectionBusy || !nativeChain || !hasNative || !$('nativeAuto').checked || data?.source?.provider !== 'Alpaca' || data?.source?.feedRequested !== market.value) return;
  nativeTimer = setTimeout(refreshNativePair, 10000);
}
async function refreshNativePair() {
  if (connectionBusy || !nativeChain || !hasNative || !$('nativeAuto').checked || nativeRequest || data?.source?.provider !== 'Alpaca' || data?.source?.feedRequested !== market.value) return;
  const generation = nativeGeneration;
  const s=paperDesk?.snapshot();
  const target=s?.working?.terms || s?.position?.terms || selected;
  if (!target?.short || !target?.long) {
    $('nativeStatus').textContent='Select a quoted SPXW spread before automatic pair refresh.';
    scheduleNative();return;
  }
  nativeRequest = true;
  try {
    const fresh=await window.__TAURI__.core.invoke('alpaca_pair', {
      broker:'alpaca',short:target.short,long:target.long,feed:market.value
    });
    if (generation !== nativeGeneration) return;
    verifyNative(fresh,market.value);
    if(fresh.date!==data.date || fresh.rows.length!==2 ||
       ![target.short,target.long].every(symbol=>fresh.rows.some(r=>r.symbol===symbol)))
      throw Error('Pair identity mismatch.');
    if(!synchronizedPair(fresh.rows[0],fresh.rows[1],Date.parse(fresh.capturedAt)))
      throw Error('Stale or unsynchronized Alpaca pair.');
    const rows=new Map(data.rows.map(row=>[row.symbol,row]));
    for(const row of fresh.rows)rows.set(row.symbol,row);
    // Retain other cached symbols for the board, but the existing 15s freshness
    // check immediately excludes older quotes from selection and Paper fills.
    await load({...fresh,rows:[...rows.values()],spot:data.spot,spotTime:data.spotTime,
      source:{...data.source,feedRequested:fresh.source.feedRequested},
      warnings:fresh.warnings},{keepSelection:true,native:true});
    $('nativeStatus').textContent='Read-only selected-pair refresh: '+new Date().toLocaleTimeString()+
      ' · '+fresh.rows.length+' legs · no orders';
  } catch(error) {
    if(generation===nativeGeneration){
      nativeReady=false;
      $('nativeStatus').textContent=feedFailure(error);
    }
  } finally {nativeRequest=false; updateFeedControls(); if(generation===nativeGeneration)scheduleNative();}
}
$('nativeFetch').onclick=async()=>{
  if(!hasNative||!nativeSelected()||nativeRequest||connectionBusy)return;
  cancelNativePolling();nativeRequest=true;nativeChain=false;
  const generation=nativeGeneration;
  updateFeedControls();
  $('nativeStatus').textContent='Retrieving read-only same-day SPXW chain…';
  try {
    const feed=market.value;
    const snap=await window.__TAURI__.core.invoke('alpaca_chain',{broker:'alpaca',feed});
    if(generation!==nativeGeneration)return;
    verifyNative(snap,feed);
    await load(snap,{native:true});nativeChain=true;
    $('nativeStatus').textContent='Chain loaded · '+snap.rows.length+' quotes · '+(feed==='opra'?'OPRA access unverified':'Indicative · reference only');
  }catch(error){if(generation===nativeGeneration)$('nativeStatus').textContent=feedFailure(error);}
  finally {nativeRequest=false;updateFeedControls();}
};
$('nativeAuto').onchange=()=>{
  nativeGeneration++;
  clearTimeout(nativeTimer);
  if($('nativeAuto').checked && (connectionBusy || !nativeChain || data?.source?.provider !== 'Alpaca' || data?.source?.feedRequested !== market.value)){
    $('nativeAuto').checked=false;
    $('nativeStatus').textContent='Fetch a live Alpaca chain before enabling automatic pair refresh.';
  }
  else scheduleNative();
};
market.onchange=()=>{
  $('brokerSwitchStatus').textContent='';
  if(market.value==='imported'){
    // A canceled file chooser must not replace the active source or journal.
    market.value=loadedSource();
    updateFeedControls();
    $('file').click();
    return;
  }
  if(market.value==='synthetic')return $('demo').onclick();
  if(!hasNative||!nativeSelected()){
    market.value=loadedSource();
    updateFeedControls();
    $('brokerSwitchStatus').textContent='Unavailable source. Cross-broker data is disabled.';
    return;
  }
  cancelNativePolling();
  $('nativeStatus').textContent='Showing '+$('sourceBadge').textContent+'. Fetch a fresh chain to use the selected feed.';
  if(!nativeRequest&&!connectionBusy)$('nativeFetch').focus?.();
};

loadDemo().catch(e=>$('warning').textContent=e.message);

// Keep credential operations separate from the simulation and its journal.
function clearKeys(){
  $('keyId').value='';
  $('keySecret').value='';
}
async function connection(command){
  const test=command==='alpaca_check_feed',status=command==='alpaca_key_status';
  const output=$(test?'nativeStatus':'keyStatus');
  if(!hasNative||connectionBusy||nativeRequest){
    if(!status)output.textContent='Wait for the current request and try again.';
    return;
  }
  const args={broker:'alpaca'};
  if(command==='alpaca_save_keys'){
    args.keyId=$('keyId').value;
    args.secret=$('keySecret').value;
    clearKeys();
    if(![args.keyId,args.secret].every(v=>/^[!-~]{1,512}$/.test(v))){
      output.textContent='Enter both values without spaces or control characters.';
      return;
    }
  }
  if(test&&!nativeSelected())return;
  if(test)args.feed=market.value;
  if(!status&&!test){
    cancelNativePolling();
    $('nativeStatus').textContent='Quote refresh stopped. Fetch a new chain before resuming.';
  }
  const generation=nativeGeneration;
  const controls=['keySave','keyForget','feedCheck','nativeFetch','keyId','keySecret'];
  connectionBusy=true;
  $('nativeAuto').disabled=true;
  controls.forEach(id=>$(id).disabled=true);
  output.textContent=test?'Checking selected feed…':'Checking secure storage…';
  try{
    const result=await window.__TAURI__.core.invoke(command,args);
    if(test){
      if(generation!==nativeGeneration)return;
      const label=args.feed==='opra'?'OPRA':'Indicative';
      if(!result)cancelNativePolling();
      output.textContent=label+(result?
        ' request succeeded · SPXW snapshot returned.':
        ' request accepted · No same-day SPXW snapshot. Fetch a new chain during the regular session.')+
        (args.feed==='opra'?' Entitlement not independently verified.':' Reference only.');
    }else if(status){
      output.textContent=result?'Paper keys saved on this device.':'No paper keys saved.';
    }else{
      output.textContent=command==='alpaca_save_keys'?'Saved locally. Test the selected feed to check access.':'Saved keys removed from this device.';
    }
  }catch(error){
    // Never render a credential IPC exception or its argument values.
    if(!test)output.textContent='Could not verify secure storage. Check OS access and reopen Connection.';
    else if(generation===nativeGeneration)output.textContent=feedFailure(error);
  }finally{
    delete args.keyId;
    delete args.secret;
    connectionBusy=false;
    controls.forEach(id=>$(id).disabled=false);
    updateFeedControls();
    if(nativeChain&&$('nativeAuto').checked)scheduleNative();
  }
}
$('connection').ontoggle=()=>{
  if($('connection').open)return connection('alpaca_key_status');
  clearKeys();
};
$('keySave').onclick=()=>connection('alpaca_save_keys');
$('keyForget').onclick=()=>{
  clearKeys();
  if(confirm('Remove saved Alpaca keys from this device and stop quote polling?'))return connection('alpaca_forget_keys');
};
$('feedCheck').onclick=()=>connection('alpaca_check_feed');
window.addEventListener?.('pagehide',clearKeys);
