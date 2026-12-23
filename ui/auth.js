'use strict';
(() => {
  const field = el('callback');
  const status = el('authStatus');
  let pending = false;
  let busy = false;
  async function act(command) {
    if (busy) return;
    busy = true;
    pending = false;
    const args = command === 'finish_login' ? {callback: field.value} : {};
    if(command==='begin_login' && (el('marketClient').value||el('marketSecret').value)){
      args.client=el('marketClient').value||'';
      args.secret=el('marketSecret').value||'';
    }
    el('marketClient').value=el('marketSecret').value='';
    field.value = '';
    field.disabled = el('login').disabled = el('forget').disabled = el('finish').disabled = true;
    window.clearMarket();
    window.premiumFeed?.reset();
    status.textContent = 'Working…';
    try {
      await window.__TAURI__.core.invoke(command, args);
      pending = command === 'begin_login';
      status.textContent = pending ? 'Waiting for the browser redirect.' :
        command === 'finish_login' ? 'Signed in. Fetch a snapshot to verify data access.' :
        'Saved market sign-in removed. This does not revoke access at Schwab.';
    } catch (err) {
      status.textContent = typeof err === 'string' && !err.includes('://') ?
        err : 'Sign-in unavailable. Check the desktop setup instructions.';
    } finally {
      busy = false;
      field.disabled = el('finish').disabled = !pending;
      el('login').disabled = el('forget').disabled = false;
    }
  }
  el('auth').ontoggle=()=>{
    if(!el('auth').open)el('marketClient').value=el('marketSecret').value=field.value='';
  };
  el('login').onclick = () => act('begin_login');
  el('finish').onclick = () => act('finish_login');
  el('forget').onclick = () => act('forget_login');
})();
