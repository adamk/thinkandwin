'use strict';
(() => {
  const panel=el('riskDisclosure'), accept=el('acceptRisk'), status=el('riskNotice');
  const checks=['realMoney','exitRisk','ownRisk'].map(id=>el(id));
  const call=(cmd,args)=>window.__TAURI__.core.invoke(cmd,args);
  let busy=false;
  function update(){
    accept.disabled=busy||!checks.every(box=>box.checked);
  }
  function show(timestamp){
    const ok=Number.isSafeInteger(timestamp)&&timestamp>0;
    el('liveTicket').hidden=!ok;
    el('riskAnswers').hidden=ok;
    panel.open=!ok;
    el('riskSummaryText').textContent=ok?'Live trading risks · Accepted '+new Date(timestamp).toLocaleString():'Before opening a Live trade';
    status.textContent=ok?'':'You can still cancel orders and manage existing positions.';
    return ok;
  }
  window.checkDisclosure=async()=>{
    if(busy)return;
    busy=true;
    el('liveTicket').hidden=true;
    for(const box of checks)box.checked=false;
    update();
    try{show(await call('live_disclosure'));}
    catch{show(null);status.textContent='Cannot read secure storage. New entries are locked. Closing and cancellation remain available.';}
    finally{busy=false;update();}
  };
  for(const box of checks)box.onchange=update;
  el('returnPaper').onclick=()=>el('paperTab').click();
  accept.onclick=async()=>{
    update();
    if(accept.disabled||el('portfolio').hidden)return;
    busy=true;
    update();
    for(const box of checks)box.disabled=true;
    try{
      if(!show(await call('accept_disclosure',{answers:checks.map(box=>box.checked)})))throw Error();
    }catch{
      show(null);
      status.textContent='Could not save acknowledgment. Check secure storage and retry. Closing and cancellation remain available.';
    }finally{
      busy=false;
      for(const box of checks)box.disabled=false;
      update();
    }
  };
})();
