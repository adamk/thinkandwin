import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('manual snapshot clears expired rows and failed refreshes', async () => {
  const node = () => ({
    children: [], append(x) {this.children.push(x);},
    replaceChildren() {this.children = [];}
  });
  const elements = {quotes:node(), fetchChain:node(), chainStatus:node()};
  let now = 1797436800000;
  let timer;
  let count = 0;
  const invoke = async name => {
    assert.equal(name,'schwab_snapshot');
    if (++count === 3) throw 'Unavailable';
    return {received:now, date:'2026-12-16', quotes:[0,61000].map(age => ({
      time:now-age, symbol:'SPXW  261216P06800000', bid:1, ask:1.1
    }))};
  };
  runInNewContext(readFileSync('ui/costs.js','utf8')+'\n'+readFileSync('ui/market.js','utf8'),{
    el:id=>elements[id], document:{createElement:node}, Date:{now:()=>now},
    setTimeout:fn=>{timer=fn;}, clearTimeout:()=>{}, window:{__TAURI__:{core:{invoke}}}
  });
  assert.equal(count,0);
  await elements.fetchChain.onclick();
  assert.equal(elements.quotes.children.length,1);
  now += 60000;
  timer();
  assert.equal(elements.quotes.children.length,0);
  await elements.fetchChain.onclick();
  assert.equal(elements.quotes.children.length,1);
  await elements.fetchChain.onclick();
  assert.equal(elements.quotes.children.length,0);
  assert.equal(elements.chainStatus.textContent,'Unavailable');
});
