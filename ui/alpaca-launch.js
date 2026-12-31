'use strict';
// Two fixed destinations. This control changes focus, never a broker binding.
(()=>{
  const picker=document.getElementById('brokerSelector');
  const status=document.getElementById('brokerSwitchStatus');
  const home=picker.dataset.current;
  const fromMain=home==='schwab';
  const destination=fromMain?'alpaca':'schwab';
  picker.value=home;
  picker.onchange=async()=>{
    const choice=picker.value;
    // Each window must always identify its own broker, even during a slow launch.
    picker.value=home;
    if(picker.disabled||choice!==destination)return;
    picker.disabled=true;
    status.textContent='';
    try{
      if(fromMain){
        if(!document.getElementById('portfolio').hidden)window.entryArm.lock();
        await window.__TAURI__.core.invoke('open_alpaca_paper',{});
      }else{
        await window.__TAURI__.core.invoke('focus_main_window',{broker:'alpaca'});
      }
    }catch{
      status.textContent=fromMain?'Could not open Alpaca Local Paper. Check Schwab entry status.':
        'Could not focus the Schwab window. Alpaca remains Local Paper only.';
    }finally{
      picker.value=home;
      picker.disabled=false;
    }
  };
})();
