import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const src=readFileSync('ui/costs.js','utf8')+'\n'+readFileSync('ui/benchmark.js','utf8');
test('read-only connection benchmark renders explicit limits', async () => {
  const elements = {
    runMarketBenchmark:{disabled:false},
    marketBenchmarkOutput:{textContent:''},
  };
  const calls=[];
  const sandbox={
    el:id=>elements[id],
    window:{__TAURI__:{core:{invoke:async name=>{
      calls.push(name);
      return {kind:'read-only-schwab-spxw-chain-v1',attempted:5,successes:4,
        medianMs:245,p95Ms:390,p99Ms:390,oldestQuoteAgeMaxMs:800,failures:1,
        errors:['Rate limited.']};
    }}}},
  };
  runInNewContext(src,sandbox);
  await elements.runMarketBenchmark.onclick();
  assert.deepEqual(calls,['benchmark_market']);
  assert.match(elements.marketBenchmarkOutput.textContent,/Median app-observed request: 245 ms/);
  assert.match(elements.marketBenchmarkOutput.textContent,/NOT broker order latency/);
  assert.match(elements.marketBenchmarkOutput.textContent,/Rate limited/);
  assert.equal(elements.runMarketBenchmark.disabled,false);
});
test('no order-command strings in read-only benchmark client',()=>{
  assert.doesNotMatch(src,/send_vertical|replace_live|manual_close|cancel_live|account_begin/);
});

test('diagnostic honors the shared entry pause and propagates a longer retry instruction',async()=>{
  const nodes={runMarketBenchmark:{},marketBenchmarkOutput:{}};
  let count=0;
  const ctx={el:id=>nodes[id],Date:{now:()=>1000},window:{__TAURI__:{core:{invoke:async()=>{
    count++;
    return {kind:'read-only-schwab-spxw-chain-v1',errors:['Rate limited. Schwab. Retry in 120 seconds.']};
  }}}}};
  runInNewContext(src,ctx);
  await nodes.runMarketBenchmark.onclick();
  await nodes.runMarketBenchmark.onclick();
  assert.equal(count,1);
  assert.match(nodes.marketBenchmarkOutput.textContent,/Retry in 120s/);
});
