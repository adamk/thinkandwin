'use strict';
// Market-data diagnostics only. Never invoke account or order APIs here.
(() => {
  const button = el('runMarketBenchmark');
  const output = el('marketBenchmarkOutput');
  if (!button || !output) return;
  let running = false;
  const ms = n => Number.isFinite(n) ? Math.round(n) + ' ms' : '—';
  button.onclick = async () => {
    if (running) return;
    if (entryWait()) {
      output.textContent = 'Quote refresh paused. Retry in ' + Math.ceil(entryWait()/1000) + 's.';
      return;
    }
    running = true;
    button.disabled = true;
    output.textContent = 'Measuring read-only SPXW chain retrieval…';
    try {
      if (!window.__TAURI__?.core?.invoke) throw Error('Open the desktop app.');
      const report = await window.__TAURI__.core.invoke('benchmark_market');
      if (report?.kind !== 'read-only-schwab-spxw-chain-v1') throw Error('Unexpected diagnostic reply.');
      if (Array.isArray(report.errors)) report.errors.forEach(entryPause);
      const lines = [
        'Schwab SPXW chain (read-only)',
        'Successful: ' + report.successes + '/' + report.attempted,
        'Median app-observed request: ' + ms(report.medianMs),
        'P95 / P99 (small sample): ' + ms(report.p95Ms) + ' / ' + ms(report.p99Ms),
        'Oldest observed quote age: ' + ms(report.oldestQuoteAgeMaxMs),
        'Failed requests: ' + report.failures,
        ...(Array.isArray(report.errors) ? report.errors.map(e => 'Request issue: ' + e) : []),
        '',
        'NOT broker order latency. First sample is not necessarily a cold TLS connection.',
        'Five samples cannot establish stable tail latency. Repeat under consistent network conditions.'
      ];
      output.textContent = lines.join('\n');
    } catch (error) {
      output.textContent = typeof error === 'string' ? error : String(error?.message || 'Benchmark failed.');
    } finally {
      running = false;
      button.disabled = false;
    }
  };
})();
