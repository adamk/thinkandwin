'use strict';
// Monotonic ticks are comparable only within one application run.
function executionDelay(start, end) {
  if (!start?.run || start.run !== end?.run || !Number.isFinite(start.tick) ||
      !Number.isFinite(end.tick) || end.tick < start.tick) return null;
  return end.tick - start.tick;
}
function executionOrder(events) {
  const first = type => events.find(e => e.data.event === type);
  const sent = first('dispatch');
  if (!sent) return null;
  const http = first('http'), transport = first('transport');
  const states = events.filter(e => e.data.event === 'state');
  const latest = states.at(-1), final = states.find(e => e.data.complete);
  const fill = states.find(e => e.data.status === 'FILLED' && e.data.complete);
  const price = latest?.data.price, market = sent.data.market;
  const at = sent.data.submitted;
  const credit = sent.data.kind.startsWith('Opening') !== sent.data.kind.endsWith(' RIC');
  return {kind:sent.data.kind, at:at.wall, dispatch:executionDelay(at,sent.at),
    ack:executionDelay(sent.at,http?.at), update:executionDelay(http?.at,states[0]?.at),
    fill:executionDelay(at,fill?.at), final:executionDelay(at,final?.at),
    filled:!!fill, rejected:final?.data.status === 'REJECTED', terminal:!!final,
    status:latest?.data.status ?? (transport ? 'Unconfirmed · '+transport.data.reason :
      http ? 'HTTP '+http.data.code+' · awaiting order state' : 'Awaiting HTTP response'),
    observed:latest?.at.wall, quantity:latest?.data.filled, limit:sent.data.limit, price, market,
    slip:Number.isFinite(price) && market ? (credit ? market.bid-price : price-market.ask) : null};
}
function latency(values) {
  const a=values.filter(Number.isFinite).sort((x,y)=>x-y);
  return [0.5,0.95,0.99].map(p=>a.length?a[Math.ceil(a.length*p)-1]:null);
}
function executionHealth(s, now, pending) {
  const recent = (t,ms) => t>0 && now>=t && now-t<=ms;
  const api = s.connect && s.connect >= s.api && recent(s.connect,60000) ? 'Disconnected' :
    (s.error && s.error>=s.api && recent(s.error,60000)) ? 'Degraded' : recent(s.api,60000)?'Healthy':'Unknown';
  const monitor = s.monitorError && s.monitorError>=s.monitor?'Degraded':
    recent(s.monitor,15000)?'Healthy':pending && s.monitor?'Degraded':'Unknown';
  return {api,monitor,quote:!s.quote?'Unknown':recent(s.quote,5000)?'Fresh':'Stale'};
}
if (typeof module !== 'undefined') module.exports={executionDelay,executionOrder,latency,executionHealth};
if (typeof document !== 'undefined') {
  const panel=document.getElementById('executionAnalytics');
  const body=document.getElementById('executionResults');
  const format=(v,d=0)=>Number.isFinite(v)?v.toFixed(d):'—';
  const time=t=>t?new Date(t).toLocaleString():'—';
  let busy=false;
  async function refresh() {
    if (!panel.open || !panel.getClientRects().length || document.hidden || busy) return;
    busy=true;
    try {
      const s=await window.__TAURI__.core.invoke('execution_snapshot');
      const rows=s.records.map(executionOrder).filter(Boolean).sort((a,b)=>b.at-a.at);
      const last=rows.reduce((v,r)=>Math.max(v,r.observed||0),0);
      const h=executionHealth(s,Date.now(),rows.some(r=>!r.terminal));
      const lines=[`Schwab API: ${h.api} · REST monitoring: ${h.monitor} · Execution quote: ${h.quote}`,
        `Last order update: ${time(last)} · Quote as of: ${time(s.quote)}`,
        `Latest API error: ${time(s.error)} · Timeout: ${time(s.timeout)}`];
      if(s.lost) lines.push(`Observation gaps: ${s.lost}`);
      for(const [label,group] of [['All submissions',rows],['Opening',rows.filter(r=>r.kind.startsWith('Opening'))],
        ['Closing',rows.filter(r=>!r.kind.startsWith('Opening'))],['Automated exits',rows.filter(r=>r.kind==='Automated exit')]]) {
        const rate=k=>group.length?format(100*group.filter(r=>r[k]).length/group.length,1)+'%':'—';
        const distribution=k=>latency(group.map(r=>r[k])).map(v=>format(v)).join(' / ')+' ms (n='+group.filter(r=>Number.isFinite(r[k])).length+')';
        lines.push('',label+' · '+group.length+' submissions',
          'HTTP response p50 / p95 / p99: '+distribution('ack'),'Confirmed fill p50 / p95 / p99: '+distribution('fill'),
          'Filled '+rate('filled')+' · Rejected '+rate('rejected')+' · Unresolved '+group.filter(r=>!r.terminal).length);
      }
      for(const r of rows.slice(0,10)) lines.push('',time(r.at)+' · '+r.kind+' · '+r.status,
        'Filled qty '+format(r.quantity)+' · Limit '+format(r.limit,2)+' · Fill '+format(r.price,3),
        'Submission bid / ask '+format(r.market?.bid,2)+' / '+format(r.market?.ask,2)+' · Adverse slippage '+format(r.slip,3)+' pts',
        'Submit → dispatch '+format(r.dispatch)+' ms · HTTP → first update '+format(r.update)+' ms · Submit → terminal '+format(r.final)+' ms');
      body.textContent=lines.join('\n');
    } catch { body.textContent='Execution observations unavailable.'; } finally { busy=false; }
  }
  panel.addEventListener('toggle',refresh);
  setInterval(refresh,10000);
}
