'use strict';
if (window.__TAURI__?.core) {
  window.__TAURI__.core.invoke('managed_profile').then(version=>{
    if (!version) return;
    window.managedEdition=true;
    window.loadPremiumReference?.();
    el('aboutVersion').textContent='Version '+version+' · Private Mac';
    el('releaseLink').hidden=el('auth').hidden=el('gexPanel').hidden=true;
    el('feedMode').textContent='Managed quotes and GEX · Separate from account sign-in. Quotes expire after 60 seconds.';
    el('runMarketBenchmark').closest('details').querySelector('summary').textContent='Read-only connection benchmark · Managed quotes';
  }).catch(()=>{el('feedMode').textContent='Unable to identify the quote provider.';});
}
