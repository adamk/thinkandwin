'use strict';
(() => {
  const desk=el('market'), practice=el('practice');
  const replay=el('replayLink');
  window.syncDesk=()=>{
    const active=!el('liveMark').hidden;
    replay.hidden=active;
    el('practiceNotice').textContent=active?
      'Paper spread open · '+(el('watch').checked?'Monitoring continues.':'Monitoring paused.')+' Return to Paper desk to manage it.':
      'Offline replay uses a separate journal.';
    el('deskTab').textContent=active?'Paper desk ●':'Paper desk';
  };
  function showPractice(on,live=false,shadow=false) {
    el('shadow').hidden=!shadow;
    el('shadowTab').setAttribute('aria-pressed',String(shadow));
    window.showShadow?.(shadow);
    el('portfolio').hidden=!live;
    el('liveTab').setAttribute('aria-pressed',String(live));
    el('modeBadge').textContent=shadow?'● Shadow · Simulated':live?'● Live · Real account':'● Simulation';
    if(live) window.loadPortfolio();
    else window.clearPortfolio?.();
    desk.hidden=on||live||shadow;
    practice.hidden=!on;
    el('deskTab').setAttribute('aria-pressed',String(!on&&!live&&!shadow));
    el('practiceTab').setAttribute('aria-pressed',String(on));
    if(on && el('liveMark').hidden) window.stopPaperMonitor();
    window.syncDesk();
    window.scrollTo(0,0);
  }
  el('shadowTab').onclick=()=>showPractice(false,false,true);
  el('liveTab').onclick=()=>showPractice(false,true);
  el('deskTab').onclick=()=>showPractice(false);
  el('practiceTab').onclick=()=>showPractice(true);
  window.syncDesk();
})();
