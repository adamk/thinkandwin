'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const book = createBook();
  const fmt = v => (v/100).toLocaleString('en-US',{style:'currency',currency:'USD'});
  let tick = 0, movement = 0;
  function snapshot() {
    const side = $('side').value;
    const width = Number($('width').value);
    const time = Date.UTC(2026,11,16,16,0,tick*5);
    const bid = Math.max(5, Math.min(width*100-20,width*5 + movement));
    const quotes = [6800,6800+(side==='P'?-width:width)].map((strike,i) => {
      const price = i ? 100 : 110 + bid;
      return {symbol:'SPXW  261216'+side+String(strike*1000).padStart(8,'0'),
        side,strike,time,bid:price/100,ask:(price+10)/100};
    });
    return {date:'2026-12-16',received:time,quotes};
  }
  function cents(id) {
    const v = $(id).value;
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(v)) throw Error('Check cap and fees.');
    return Math.round(Number(v)*100);
  }
  function draw() {
    const d = snapshot();
    const [s,l] = d.quotes;
    const p = book.position;
    const q = paperPair(d,s.symbol,l.symbol,d.received);
    for (const id of ['side','width','cap','fees','enter']) $(id).disabled = !!p;
    $('better').disabled = !p || q.credit <= 500;
    $('worse').disabled = !p || q.debit >= q.width;
    $('exit').disabled = !p || p.received === d.received;
    $('clock').textContent = 'Replay · +' + tick*5 + ' seconds';
    $('short').textContent = 'Sell ' + s.strike+s.side;
    $('long').textContent = 'Buy ' + l.strike+l.side;
    for (const [id,price] of Object.entries({sb:s.bid,sa:s.ask,lb:l.bid,la:l.ask}))
      $(id).textContent = price.toFixed(2);
    $('history').textContent = book.history.map((t,i) =>
      '#' + (i+1) + '  ' + t.shortId + ' / ' + t.longId + '\n' +
      fmt(t.credit) + ' credit − ' + fmt(t.debit) + ' debit − ' + fmt(t.fee) + ' fees = ' + fmt(t.pnl)
    ).reverse().join('\n\n') || 'No trades yet.';
    $('result').className = '';
    $('risk').textContent = '';
    try {
      const fee = cents('fees');
      const risk = q.width - q.credit + fee;
      const pnl = p && p.credit - q.debit - p.fee;
      $('result').textContent = p ? fmt(pnl) + ' P&L at exit' : fmt(q.credit) + ' entry credit';
      $('risk').textContent = p ?
        'Opening credit   ' + fmt(p.credit) + '\nClosing debit    ' + fmt(q.debit) + '\nFees             ' + fmt(p.fee) :
        'Maximum gain     ' + fmt(q.credit-fee) + '\nMaximum loss     ' + fmt(risk) + '\nFees             ' + fmt(fee);
      if (!p && (risk > cents('cap') || fee >= q.credit)) throw Error('Blocked by risk cap or fees');
      if (p && pnl < 0) $('result').className = 'bad';
    } catch (err) {
      $('enter').disabled = true;
      $('result').className = 'bad';
      $('result').textContent = err.message;
    }
  }
  for (const id of ['side','width','cap','fees']) $(id).oninput = draw;
  $('enter').onclick = () => {
    const d = snapshot();
    try {
      book.open(d,d.quotes[0].symbol,d.quotes[1].symbol,d.received,cents('fees'),cents('cap'));
      draw();
    } catch (err) { $('result').textContent = err.message; }
  };
  function advance(delta) {
    const width = Number($('width').value);
    movement = Math.max(5-width*5,Math.min(width*95-20,movement+delta));
    tick++;
    draw();
  }
  $('better').onclick = () => advance(-25);
  $('worse').onclick = () => advance(25);
  $('exit').onclick = () => {
    const d = snapshot();
    try {
      book.close(d,d.received);
      movement = 0;
      tick++;
      draw();
    } catch (err) { $('result').textContent = err.message; }
  };
  draw();
})();
