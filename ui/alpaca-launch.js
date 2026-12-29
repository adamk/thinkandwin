'use strict';
(()=>{
  const button=document.getElementById('alpacaPaper');
  button.onclick=async()=>{
    button.disabled=true;
    const status=document.getElementById('alpacaStatus');
    try{
      await window.__TAURI__.core.invoke('open_alpaca_paper',{});
      status.textContent='Separate simulation · No broker orders';
    }catch{
      status.textContent='Alpaca Paper unavailable. Schwab is unchanged.';
    }finally{button.disabled=false;}
  };
})();
