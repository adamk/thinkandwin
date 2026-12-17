import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('initial ticket, cent precision, invalidation and delayed replies', async () => {
  const html = readFileSync('tests/fixtures/legacy.html','utf8');
  const fields = {};
  for (const [,id,,value] of html.matchAll(/id=(\w+)([^>]*?)\bvalue=([^ >]+)/g))
    fields[id] = {value};
  for (const [,id] of html.matchAll(/id=(\w+)/g)) fields[id] ??= {setAttribute() {}};
  fields.side.value = 'P';
  fields.scenario.value = 'ok';
  let input;
  const pending = [];
  const document = {getElementById: id => fields[id], addEventListener: (_,fn) => input = fn};
  const invoke = (cmd,{ticket}) => new Promise(resolve => pending.push({cmd,ticket,resolve}));
  runInNewContext(readFileSync('ui/payoff.js','utf8') + '\n' + readFileSync('ui/app.js','utf8'),{document,window:{__TAURI__:{core:{invoke}}}});
  assert.equal(pending[0].cmd,'preview');
  assert.equal(pending[0].ticket.credit,100);
  fields.fee.value = '0.01';
  const update = input();
  assert.equal(pending[1].ticket.fee,1);
  pending[1].resolve({short:'A',long:'B',gross:190000,risk:190001,gain:9999,breakeven:67990001,remaining:1,blocks:[]});
  await update;
  assert.match(fields.metrics.textContent,/1,900.01/);
  fields.qty.value = '';
  await input();
  pending[0].resolve({blocks:[]});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fields.legs.textContent,'');
  assert.match(fields.status.textContent,/Blocked/);
});

test('expiration P&L across both wings with fees and two contracts', () => {
  const settle = runInNewContext(readFileSync('ui/payoff.js','utf8') + '\nsettlement');
  for (const side of ['P', 'C']) {
    const t = {side, strike: 6800, width: 20, qty: 2};
    const p = {gain: 19500, risk: 380500};
    const direction = side === 'P' ? -1 : 1;
    for (const [distance, expected] of [[-30,19500],[0,19500],[0.01,19300],[10,-180500],[20,-380500],[30,-380500]]) {
      const g = settle(t, p, 6800 + direction * distance);
      assert.equal(g.pnl, expected);
      assert.ok(g.y >= 12 && g.y <= 104);
    }
  }
});
