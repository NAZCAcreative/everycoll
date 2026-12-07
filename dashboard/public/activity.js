'use strict';

// Tells the service which menu a member opened, so administrators can see what is used.
// Only the menu's name is sent: no address, search word or video.
(() => {
  const page = {'/studio': 'studio', '/briefing': 'briefing', '/my': 'my', '/admin': 'admin'}[location.pathname.replace(/\/$/, '') || '/studio'];
  function send(menu) {
    const account = window.EverycollAccount;
    Promise.resolve(account?.ready).then(() => {
      const user = account?.user;
      if (!user?.id) return;
      fetch('/api/account/activity', {method: 'POST', keepalive: true, credentials: 'same-origin',
        headers: {'Content-Type': 'application/json', 'X-Everycoll-Account': user.id}, body: JSON.stringify({menu})}).catch(() => {});
    });
  }
  function named(target) {
    const hit = selector => target.closest(selector);
    let found;
    if ((found = hit('.brief-nav a, .brief-nav button'))) {
      if (found.dataset.nav) return 'nav-' + found.dataset.nav;
      if (found.hasAttribute('data-open-candidates')) return 'nav-candidates';
      if (found.hasAttribute('data-admin-link')) return 'nav-admin';
      return {'/briefing': 'nav-briefing', '/my': 'nav-my', '/admin': 'nav-admin'}[new URL(found.href, location.href).pathname] ?? null;
    }
    if (hit('.header-actions [data-open-account]')) return 'nav-account';
    if (hit('.header-actions [data-subscribe]')) return 'nav-subscribe';
    if ((found = hit('[data-brief-tab]'))) return 'brief-' + found.dataset.briefTab;
    if ((found = hit('.admin-tabs [data-tab]'))) return 'admin-' + found.dataset.tab;
    if ((found = hit('#videoTabs [data-view]'))) return 'studio-' + found.dataset.view;
    if ((found = hit('#keywordLists [data-list]'))) return 'studio-keywords-' + found.dataset.list;
    if (hit('#openTopicKeywords')) return 'studio-keywords-topics';
    return null;
  }
  document.addEventListener('click', event => {
    const menu = event.target instanceof Element && named(event.target);
    if (menu) send(menu);
  }, true);
  if (page) send('open-' + page);
})();
