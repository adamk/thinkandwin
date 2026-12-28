'use strict';
(() => {
  const paper=el('shadow'), live=el('portfolio');
  let current;
  function select(next) {
    if(current===next)return;
    const real=next===live;
    current=next;
    live.hidden=!real;
    paper.hidden=real;
    window.renderGex?.();
    el('paperTab').setAttribute('aria-pressed',String(!real));
    el('liveTab').setAttribute('aria-pressed',String(real));
    el('modeBadge').textContent=real?'● Live · Real Schwab orders':'● Paper · Simulated';
    if(real){
      window.showShadow?.(false);
      window.clearMarket?.();
      el('auth').open=false;
      el('callback').value='';
      window.checkDisclosure?.();
      window.loadPortfolio();
    }else{
      window.entryArm?.bind();
      window.clearPortfolio?.();
      el('accounts').open=false;
      for(const id of ['accountId','accountSecret','accountCallback','resumeCode'])el(id).value='';
      window.showShadow?.(true);
    }
    window.scrollTo(0,0);
  }
  el('paperTab').onclick=()=>select(paper);
  el('liveTab').onclick=()=>select(live);
  select(paper);
})();
