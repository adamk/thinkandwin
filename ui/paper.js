'use strict';
(() => {
  const book = localBook('snapshots');
  const short = el('paperShort'), long = el('paperLong');
  const msg = el('paperStatus');
  let data, interval;
  const watch = el('watch');
  watch.checked = false;
  watch.disabled = true;
  function monitor() {
    clearInterval(interval);
    if (!book.position) watch.checked = false;
    watch.disabled = !book.position;
    el('watchState').textContent = watch.checked ? 'Monitoring while this page is running.' :
      'Polling off. Fetch manually to evaluate exits.';
    if (watch.checked) interval = setInterval(() => {
      if (!book.position || !watch.checked) return;
      const fetch = el('fetchChain');
      if (!fetch.disabled) fetch.click();
    },10000);
  }
  watch.onchange = monitor;
  window.stopPaperMonitor = () => { watch.checked = false; monitor(); };
  if (book.position) {
    el('paperCap').value = String(book.position.cap/100);
    el('paperFee').value = String(book.position.fee/100);
    el('market').open = el('paper').open = true;
  }
  function options(select, rows) {
    const last = select.value;
    select.replaceChildren(new Option('Choose contract',''));
    for (const q of rows) {
      select.append(new Option(q.side + ' ' + q.strike + ' · ' +
        q.bid.toFixed(2) + ' / ' + q.ask.toFixed(2),q.symbol));
    }
    if (rows.some(q=>q.symbol === last)) select.value = last;
  }
  function wings() {
    const q = data?.quotes.find(x=>x.symbol === short.value);
    options(long, q ? data.quotes.filter(x=>x.side === q.side &&
      (q.side === 'C' ? x.strike > q.strike : x.strike < q.strike)) : []);
  }
  function paint() {
    const p = book.position;
    dashboard(book,dollars,'snapshots');
    el('expiry').hidden = !p;
    el('paperCap').disabled = el('paperFee').disabled = !!p;
    if (!p || watch.disabled) monitor();
    short.disabled = long.disabled = !!p;
    el('paperOpen').disabled = !!p || !long.value;
    el('paperClose').disabled = !p || !data?.quotes.length;
    el('paperActive').textContent = p ? 'Open · ' + p.shortId + ' / ' + p.longId +
      ' · Credit ' + dollars(p.credit) + ' · Risk ' + dollars(p.risk) : 'No open paper spread';
    el('paperHistory').textContent = book.history.map(h =>
      new Date(h.closed).toLocaleString() + ' · ' + h.reason + ' · ' + h.shortId + ' / ' + h.longId + '\n' + dollars(h.credit) + ' credit − ' +
      dollars(h.debit) + ' debit − ' + dollars(h.fee) + ' fees = ' + dollars(h.pnl)
    ).reverse().join('\n');
  }
  function cents(id) {
    const v = el(id).value;
    if (!/^\d{1,8}(\.\d{1,2})?$/.test(v)) throw Error('Enter dollars with up to two decimals.');
    return Math.round(Number(v) * 100);
  }
  function action(fn) {
    try { fn(); msg.textContent = 'Paper fill recorded locally.'; }
    catch (err) { msg.textContent = err.message; }
    paint();
  }
  short.onchange = () => { wings(); paint(); };
  long.onchange = paint;
  el('paperOpen').onclick = () => action(() =>
    book.open(data,short.value,long.value,Date.now(),cents('paperFee'),cents('paperCap'),selectedRules()));
  el('settle').onclick = () => action(() => book.settle(cents('finalLevel'),Date.now()));
  el('paperClose').onclick = () => action(() => book.close(data,Date.now()));
  window.paperDesk = {update(snapshot) {
    data = snapshot;
    if (data && book.position) {
      try {
        const closed = book.evaluate(data,Date.now());
        if (closed) msg.textContent = closed.reason + ' exit · ' + dollars(closed.pnl);
        else {
          const debit = book.mark(data,Date.now());
          msg.textContent = 'Snapshot exit P&L · ' + dollars(book.position.credit-debit-book.position.fee);
        }
      } catch(err) { msg.textContent = err.message; }
    } else if (book.position) msg.textContent = 'No current quotes. Position remains open.';
    options(short,data?.quotes || []);
    wings();
    paint();
  }};
  window.paperDesk.update(null);
})();
