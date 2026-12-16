'use strict';
const el = id => document.getElementById(id);
const dollars = cents => (cents / 100).toLocaleString('en-US', {
  style: 'currency', currency: 'USD'
});
function readTicket() {
  const t = {side: el('side').value, scenario: el('scenario').value};
  for (const key of ['strike','width','qty','credit','cap','total','used','fee']) {
    const value = el(key).value;
    const whole = ['strike','width','qty'].includes(key);
    if (!(whole ? /^\d+$/ : /^\d+(\.\d{1,2})?$/).test(value))
      throw Error('Check ' + key + ' input');
    const [units, fraction = ''] = value.split('.');
    t[key] = whole ? Number(units) : Number(units + fraction.padEnd(2, '0'));
    if (t[key] > 4294967295) throw Error('Value too large');
  }
  return t;
}
function draw(ticket, p) {
  const raw = el('spot').value;
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(raw)) throw Error('Check settlement price');
  const g = settlement(ticket, p, Number(raw));
  el('curve').setAttribute('d', g.curve);
  el('zero').setAttribute('d', 'M8 ' + g.zero + ' H392');
  el('dot').setAttribute('cx', g.x);
  el('dot').setAttribute('cy', g.y);
  el('dot').setAttribute('visibility', g.x < 8 || g.x > 392 ? 'hidden' : 'visible');
  el('low').textContent = g.low;
  el('high').textContent = g.high;
  el('profit').textContent = dollars(g.pnl);
  el('payoff').hidden = false;
}
let revision = 0;
async function render() {
  const current = ++revision;
  const status = el('status');
  status.className = 'bad';
  status.textContent = 'Checking…';
  el('payoff').hidden = true;
  el('legs').textContent = el('metrics').textContent = '';
  try {
    if (!window.__TAURI__) throw Error('Open in the desktop app');
    const ticket = readTicket();
    const p = await window.__TAURI__.core.invoke('preview', {ticket});
    if (current !== revision) return;
    draw(ticket, p);
    el('legs').textContent = 'SELL × ' + ticket.qty + '  ' + p.short + '\nBUY  × ' + ticket.qty + '  ' + p.long;
    el('metrics').textContent = [
      ['Max loss before fees', dollars(p.gross)], ['Risk incl. fees', dollars(p.risk)],
      ['Max gain incl. fees', dollars(p.gain)], ['Break-even', (p.breakeven / 10000).toFixed(4)],
      ['Total cap remaining', dollars(p.remaining)]
    ].map(([key,value]) => key.padEnd(23) + value).join('\n');
    status.textContent = p.blocks.join(' · ') || 'Within simulated limits';
    if (!p.blocks.length) status.className = '';
  } catch (error) {
    if (current === revision) status.textContent = 'Blocked · ' + String(error);
  }
}
document.addEventListener('input', event => {
  if (event?.target?.closest?.('#portfolio')) return;
  if (!event?.target?.closest?.('#market')) return render();
});
render();
