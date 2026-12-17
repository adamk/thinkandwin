'use strict';
function summary(rows) {
  let net=0, wins=0, fees=0;
  const curve=[0];
  for (const t of rows) {
    net+=t.pnl;
    if (t.pnl>0) wins++;
    fees+=t.fee;
    curve.push(net);
  }
  return {net,fees,wins,count:rows.length,curve};
}

function exitSummary(p,fmt) {
  if (!p) return 'Flat · No open paper spreads';
  if (!p.stop) return 'Open · Manual exit';
  function at(debit) {
    const points=(debit/10000).toFixed(4).replace(/(\.\d{2}\d*?)0+$/, '$1');
    const net=p.credit-debit-p.fee;
    return points+' ('+(net>0?'+':'')+fmt(net)+')';
  }
  return 'TP '+at(p.target)+' · SL '+at(p.stop);
}

function dashboard(book,fmt,mode) {
  const get = id => document.getElementById(id);
  const p=book.position;
  const totals=summary(book.history);
  get('realized').textContent=fmt(totals.net);
  get('realized').className=totals.net<0?'loss':'gain';
  get('winRate').textContent=totals.count?(100*totals.wins/totals.count).toFixed(1)+'%':'—';
  get('tradeCount').textContent=totals.count;
  get('feesPaid').textContent=fmt(totals.fees);
  get('riskNow').textContent=fmt(p?.risk || 0);
  get('guard').textContent=exitSummary(p,fmt);
  get('guard').title='Closing debit in points and estimated P&L after fees at each trigger. Actual fills may differ.';
  // Only the offline replay fixture still has editable single-spread rules.
  const take=get('take'),multiple=get('multiple');
  if(take&&multiple){
    take.disabled=multiple.disabled=!!p;
    if(p){
      take.value=String(p.stop?Math.round(100*(1-p.target/p.credit)):0);
      if(p.stop)multiple.value=String(p.stop/p.credit);
    }
  }
  const line=get('netLine');
  const min=totals.curve.reduce((a,b)=>Math.min(a,b),0);
  const max=totals.curve.reduce((a,b)=>Math.max(a,b),0);
  const y=v=>max===min?32:56-48*(v-min)/(max-min);
  line.setAttribute('points',totals.count ? totals.curve.map((v,i)=> (4+392*i/totals.count)+','+y(v)).join(' ') : '4,32 396,32');
  get('baseline').setAttribute('d','M4 '+y(0)+' H396');
  get('export').disabled=!totals.count;
  get('export').onclick=()=>{
    const csv=journalCSV(book.history);
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'}));
    a.download='thinkandwin-'+mode+'.csv';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
}
function journalCSV(rows) {
  const columns=['opened','closed','shortId','longId','credit','debit','fee','risk','target','stop','reason','levelCents','pnl','model','slippagePointsPerFill'];
  return [columns.join(',').replace('levelCents','settlementLevel'),...rows.map(t=>columns.map(k=>{
    if(k==='model') return t.model || 'Natural';
    if(k==='slippagePointsPerFill') return ((t.slip||0)/10000).toFixed(2);
    if (['opened','closed'].includes(k)) return new Date(t[k]).toISOString();
    return typeof t[k]==='number'?(t[k]/100).toFixed(2):t[k];
  }).join(','))].join('\r\n')+'\r\n';
}
function selectedRules() {
  const take=Number(document.getElementById('take').value);
  return take?{take,multiple:Number(document.getElementById('multiple').value)}:null;
}
