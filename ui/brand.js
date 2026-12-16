'use strict';
(() => {
  const about = document.getElementById('aboutApp');
  document.getElementById('brandButton').onclick = () => about.showModal();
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
