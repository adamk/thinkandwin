'use strict';
(() => {
  const button = el('fetchChain');
  const status = el('chainStatus');
  const body = el('quotes');
  const clock = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hourCycle: 'h23',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  let timer;
  let generation = 0;
  window.clearMarket = () => {
    generation++;
    clearEntryFlight();
    window.stopPaperMonitor?.();
    clear();
    status.textContent = 'Disconnected';
    window.paperDesk?.update(null);
  };
  function clear() {
    clearTimeout(timer);
    body.replaceChildren();
  }
  function paint(snapshot) {
    clear();
    const now = Date.now();
    const rows = snapshot.quotes.filter(q => q.time <= now && now - q.time < 60000);
    window.paperDesk?.update({...snapshot, quotes:rows});
    if (!rows.length) {
      status.textContent = 'Snapshot expired. Fetch again.';
      return;
    }
    let deadline = Infinity;
    for (const q of rows) {
      deadline = Math.min(deadline, q.time + 60000);
      const tr = document.createElement('tr');
      for (const value of [q.symbol, q.bid.toFixed(2), q.ask.toFixed(2), Number.isFinite(q.delta)?q.delta.toFixed(3):"—", clock.format(q.time)]) {
        const td = document.createElement('td');
        td.textContent = value;
        tr.append(td);
      }
      body.append(tr);
    }
    status.textContent = snapshot.date + ' · ' + rows.length + ' contracts · Received ' +
      clock.format(snapshot.received) + ' ET';
    timer = setTimeout(() => paint(snapshot), Math.max(1, deadline - Date.now()));
  }
  button.onclick = async () => {
    if (button.disabled) return;
    clear();
    const request = ++generation;
    window.paperDesk?.update(null);
    button.disabled = true;
    status.textContent = 'Requesting snapshot…';
    try {
      if (!window.__TAURI__) throw 'Open in the desktop app.';
      const data = await requestEntryChain();
      if (generation === request) paint(data);
    } catch (error) {
      if (generation !== request) return;
      clear();
      window.stopPaperMonitor?.();
      status.textContent = entryWait() ? 'Quote refresh paused. Retry in '+Math.ceil(entryWait()/1000)+'s.' :
        typeof error === 'string' ? error : 'Snapshot unavailable.';
    } finally {
      button.disabled = false;
    }
  };
})();
