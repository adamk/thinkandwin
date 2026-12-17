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
  function paperIdle(){
    try{
      const raw=localStorage.getItem('thinkandwin.shadow.v1');
      if(raw===null)return true;
      const book=JSON.parse(raw);
      return book.order===null||['Closed','Canceled'].includes(book.order?.phase);
    }catch{return false;}
  }
  install.onclick=async()=>{
    if(!offered||check.disabled||install.disabled)return;
    if(!paperIdle()){
      status.textContent='Finish Paper orders and positions before restarting. Check the Paper journal.';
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
    check.disabled=true;
    install.hidden=true;
    offered=null;
    status.textContent='Checking for updates…';
    try{
      const version=await window.__TAURI__.core.invoke('check_updates');
      offered=version;
      install.hidden=!version;
      badge.hidden=!version;
      if(releases)releases.hidden=!version;
      status.textContent=version?'Version '+version+' available. Update and Restart will close and reopen the app. Finish trading first.':'You’re up to date.';
    }catch{
      status.textContent='Could not check for updates. Try again later.';
    }finally{check.disabled=false;}
  }
  check.onclick=checkUpdates;
  if(window.__TAURI__?.core)void checkUpdates();
  for (const link of about.querySelectorAll('a')) {
    link.onclick = async event => {
      if (!window.__TAURI__?.core || !/Macintosh|Windows/.test(navigator.userAgent)) return;
      event.preventDefault();
      try {
        await window.__TAURI__.core.invoke('open_project', {site: link.dataset.site});
      } catch {
        about.querySelector('output').textContent = 'Open in your browser — ' + link.href;
      }
    };
  }
})();
