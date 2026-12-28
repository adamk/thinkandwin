'use strict';
(() => {
  const client=el('accountId'), secret=el('accountSecret'), redirect=el('accountCallback');
  const status=el('accountStatus'), step=el('accountReturn');
  const controls=[client,secret,redirect,...['Begin','Finish','Check','Forget'].map(x=>el('account'+x))];
  let busy=false;
  const wipe=()=>{client.value=secret.value=redirect.value='';};
  const invoke=(command,args={})=>window.__TAURI__.core.invoke(command,args);
  async function act(action) {
    if(busy) return;
    if(action!=='check')window.entryArm?.bind();
    busy=true;
    const args=action==='begin'?{client:client.value,secret:secret.value}:
      action==='finish'?{callback:redirect.value}:{};
    wipe();
    controls.forEach(x=>x.disabled=true);
    status.textContent='Working…';
    step.hidden=true;
    try {
      if(action==='begin') {
        await invoke('account_begin',args);
        step.hidden=false;
        status.textContent='Continue in your browser, then paste the redirect here.';
      } else if(action==='forget') {
        await invoke('account_forget');
        status.textContent='Local account credentials removed. Revoke authorization separately at Schwab.';
      } else {
        if(action==='finish') await invoke('account_finish',args);
        const count=await invoke('account_check');
        if(!Number.isSafeInteger(count)||count<0) throw Error();
        status.textContent=count?'Verified · '+count+' linked account'+(count===1?'':'s')+' · Account verified':
          'No linked accounts returned. Check your account selection at Schwab.';
      }
    } catch(e) {
      status.textContent=typeof e==='string' && !/[\/?=&]/.test(e) && e.length<120 ?
        e:'Account check unavailable. Retry sign-in from the desktop app.';
    } finally {
      busy=false;
      controls.forEach(x=>x.disabled=false);
    }
  }
  for(const key of ['Begin','Finish','Check','Forget'])
    el('account'+key).onclick=()=>act(key.toLowerCase());
  el('accounts').ontoggle=()=>{if(!el('accounts').open) wipe();};
})();
