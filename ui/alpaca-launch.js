'use strict';
// Two fixed destinations. This control changes views, never a broker binding.
(()=>{
  const picker=document.getElementById('brokerSelector');
  const status=document.getElementById('brokerSwitchStatus');
  const home=picker.dataset.current;
  const fromMain=home==='schwab';
  const destination=fromMain?'alpaca':'schwab';
  // Schwab has one eligible source. The picker is never a routing input.
  const market=document.getElementById('marketDataSelector');
  if(fromMain&&market){
    market.value='schwab';
    market.onchange=()=>{
      status.textContent=market.value==='schwab'?'':'Schwab requires Schwab market data. Cross-broker data is disabled.';
      market.value='schwab';
    };
  }
  picker.value=home;
  picker.onchange=async()=>{
    const choice=picker.value;
    // Each view must always identify its own broker, even during a slow launch.
    picker.value=home;
    if(picker.disabled||choice!==destination)return;
    picker.disabled=true;
    status.textContent='';
    if(fromMain){
      const bar=document.getElementById('exitBar');
      if(window.paperMonitoringActive?.()||bar&&!bar.hidden&&bar.classList?.contains('monitorAlarm')){
        status.textContent='Schwab stays visible while Paper orders are active or a Live alert needs attention.';
        picker.disabled=false;
        return;
      }
    }
    // Avoid a second interaction with the outgoing desk during native view creation.
    if(document.body)document.body.inert=true;
    try{
      for(const field of document.querySelectorAll?.('input[type=password]')??[])field.value='';
      if(fromMain){
        if(!document.getElementById('portfolio').hidden)window.entryArm.lock();
        await window.__TAURI__.core.invoke('open_alpaca_paper',{});
      }else{
        await window.__TAURI__.core.invoke('focus_main_window',{broker:'alpaca'});
      }
    }catch(error){
      if(fromMain&&error==='Schwab monitoring active'){
        status.textContent='Schwab stays visible while Live monitoring or order recovery is active. Entries are locked.';
        return;
      }
      status.textContent=fromMain?'Could not open Alpaca Local Paper. Check Schwab entry status.':
        'Could not show Schwab. Use Show Schwab in the app menu or Help menu.';
    }finally{
      if(document.body)document.body.inert=false;
      picker.value=home;
      picker.disabled=false;
    }
  };
})();
