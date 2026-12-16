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
  function showPractice(on) {
    desk.hidden=on;
    practice.hidden=!on;
    el('deskTab').setAttribute('aria-pressed',String(!on));
    el('practiceTab').setAttribute('aria-pressed',String(on));
    if(on && el('liveMark').hidden) window.stopPaperMonitor();
    window.syncDesk();
    window.scrollTo(0,0);
  }
  el('deskTab').onclick=()=>showPractice(false);
  el('practiceTab').onclick=()=>showPractice(true);
  window.syncDesk();
})();
