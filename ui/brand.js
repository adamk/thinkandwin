'use strict';
(() => {
  const about = document.getElementById('aboutApp');
  document.getElementById('brandButton').onclick = () => about.showModal();
  const check=document.getElementById('checkUpdates');
  const status=document.getElementById('updateStatus');
  const badge=document.getElementById('updateBadge');
  const releases=document.getElementById('releaseLink');
  async function checkUpdates(){
    if(check.disabled)return;
    check.disabled=true;
    status.textContent='Checking for updates…';
    try{
      const version=await window.__TAURI__.core.invoke('check_updates');
      badge.hidden=!version;
      if(releases)releases.hidden=!version;
      status.textContent=version?'Version '+version+' available. Open View releases to download it when monitoring is no longer needed.':'You’re up to date.';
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
