'use strict';
(() => {
  const about = document.getElementById('aboutApp');
  document.getElementById('brandButton').onclick = () => about.showModal();
  const check=document.getElementById('checkUpdates');
  const status=document.getElementById('updateStatus');
  const badge=document.getElementById('updateBadge');
  const releases=document.getElementById('releaseLink');
  const install=document.getElementById('installUpdate');
  let offered=null;
  const confirm=document.getElementById('confirmPaperRestart');
  let pending=null;
  function resetConfirmation(){
    pending=null;
    confirm.hidden=true;
    install.hidden=!offered;
  }
  about.onclose=()=>{
    if(pending)status.textContent='Update postponed. Paper monitoring continues.';
    resetConfirmation();
  };
  function paperState(){
    try{
      const raw=localStorage.getItem('thinkandwin.shadow.v1');
      const saved=raw===null?null:JSON.parse(raw);
      if(saved?.others?.length)return 'multiple';
      const o=raw===null?null:saved.order;
      if(['Working','Closing'].includes(o?.phase))return 'working';
      if(window.paperJournalMatches?.(raw)===false)return 'unavailable';
      if(o===null||(['Closed','Canceled'].includes(o.phase)&&Number.isSafeInteger(o.filled)&&o.closed===o.filled))return 'idle';
      if(o.phase==='Open'&&o.filled>o.closed&&window.paperRestartReady?.(raw))
        return o.kind?raw:JSON.stringify([o.date,o.short,o.long,o.filled,o.closed,o.gross,o.take,o.stop]);
    }catch{}
    return 'unavailable';
  }
  install.onclick=()=>begin(false);
  confirm.onclick=()=>begin(true);
  async function begin(confirmed){
    if(!offered||check.disabled||install.disabled)return;
    const previous=pending;
    resetConfirmation();
    if(window.liveRestartBlocked){
      status.textContent='Check Live positions and orders. Refresh the account when flat before restarting.';
      return;
    }
    const state=paperState();
    if(state==='multiple'){status.textContent='Archive remaining Paper positions before restarting.';return;}
    if(state==='working'||state==='unavailable'){
      status.textContent=state==='working'?'Finish or cancel the working Paper order before restarting.':'Cannot verify the saved Paper position. Check the Paper journal before restarting.';
      return;
    }
    if(confirmed&&(!previous||state!==previous)){
      status.textContent='Paper position changed. Check Paper and try again.';
      return;
    }
    if(!confirmed&&state!=='idle'){
      pending=state;
      install.hidden=true;
      confirm.hidden=false;
      status.textContent='Your Paper position is saved. Monitoring pauses during restart and may miss exits. Checks resume automatically with fresh quotes for unexpired positions. Choose Done to stay here.';
      return;
    }
    const done=about.querySelector('form button');
    done.disabled=install.disabled=check.disabled=true;
    about.oncancel=event=>event.preventDefault();
    status.textContent='Downloading and verifying the update…';
    try{
      await window.__TAURI__.core.invoke('install_update',{version:offered});
    }catch(error){
      status.textContent=typeof error==='string'?error:'Update failed. Try again later.';
      about.oncancel=null;
      done.disabled=install.disabled=check.disabled=false;
    }
  };
  async function checkUpdates(){
    if(check.disabled)return;
    resetConfirmation();
    check.disabled=true;
    install.hidden=true;
    offered=null;
    status.textContent='Checking for updates…';
    try{
      const version=await window.__TAURI__.core.invoke('check_updates');
      offered=version;
      install.hidden=!version;
      badge.hidden=!version;
      if(releases)releases.hidden=!version||!!window.managedEdition;
      status.textContent=version?'Version '+version+' available. Verify Live is flat with no working orders before restarting.':'You’re up to date.';
    }catch{
      status.textContent='Could not check for updates. Try again later.';
    }finally{check.disabled=false;}
  }
  check.onclick=checkUpdates;
  const linux = /Linux/.test(window.navigator?.userAgent || '');
  if (linux && window.__TAURI__?.core) {
    check.hidden = true;
    status.textContent = 'Linux builds use manual updates. Check GitHub for newer source or packages.';
    if (releases) releases.hidden = false;
  } else if (window.__TAURI__?.core) void checkUpdates();
  for (const link of about.querySelectorAll('a')) {
    link.onclick = async event => {
      if (!window.__TAURI__?.core || !/Macintosh|Windows|Linux/.test(navigator.userAgent)) return;
      event.preventDefault();
      try {
        await window.__TAURI__.core.invoke('open_project', {site: link.dataset.site});
      } catch {
        about.querySelector('output').textContent = 'Open in your browser — ' + link.href;
      }
    };
  }
})();
