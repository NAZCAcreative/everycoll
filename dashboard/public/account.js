'use strict';

window.EverycollAccount = (() => {
  const dialog = document.createElement('dialog');
  dialog.className = 'account-dialog';
  dialog.id = 'accountDialog';
  dialog.setAttribute('aria-labelledby', 'accountTitle');
  dialog.innerHTML = `
    <header><h2 id="accountTitle" tabindex="-1">로그인</h2><button type="button" class="account-close" aria-label="계정 창 닫기">×</button></header>
    <p id="accountIntro"></p>
    <div id="accountGoogleOptions" hidden>
      <button type="button" class="account-google" id="accountGoogle" disabled>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48" focusable="false">
          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
          <path fill="#FBBC05" d="M10.53 28.59A14.4 14.4 0 0 1 9.8 24c0-1.59.27-3.13.73-4.59l-7.97-6.19A23.7 23.7 0 0 0 0 24c0 3.87.93 7.52 2.56 10.78l7.97-6.19z"/>
          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.9-5.81l-7.73-6c-2.15 1.45-4.92 2.31-8.17 2.31-6.26 0-11.57-4.22-13.47-9.91l-7.97 6.19C6.51 42.62 14.62 48 24 48z"/>
        </svg>
        Google 계정으로 계속하기
      </button>
      <small id="accountGoogleHint" hidden>현재 Google 로그인을 사용할 수 없습니다.</small>
    </div>
    <button type="button" class="account-primary" id="accountLogout" hidden>로그아웃</button>
    <button type="button" class="account-primary" id="accountRetry" hidden>다시 연결</button>
    <p id="accountError" class="account-error" role="alert" hidden></p>`;
  document.body.append(dialog);
  const get = id => dialog.querySelector('#' + id);
  const openers = [...document.querySelectorAll('[data-open-account]')];
  const googleButton = get('accountGoogle');
  const googleMessages = {
    rate_limit: '로그인 시도가 많습니다. 10분 뒤 다시 시도해 주세요.',
    cancelled: 'Google 로그인을 취소했습니다.',
    unavailable: '지금은 Google 로그인에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.',
    account: '계정 상태가 바뀌었습니다. 현재 계정을 확인한 후 다시 시도해 주세요.',
    failed: 'Google 로그인을 완료하지 못했습니다. 다시 시도해 주세요.'
  };
  const messages = {
    different_account: '로그인 상태가 바뀌었습니다. 현재 계정을 다시 확인해 주세요.',
    rate_limit: '시도가 많습니다. 10분 뒤 다시 시도해 주세요.',
    unavailable: '계정 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'
  };
  let user = null, known = false, version = 0, inFlight, busy = false, mode;
  let googleSignIn = false, leaving = false;
  let channel;
  try { channel = new BroadcastChannel('everycoll-account'); } catch {}

  function showError(message = '') {
    get('accountError').textContent = message;
    get('accountError').hidden = !message;
  }
  function updateGoogleButton() {
    googleButton.disabled = busy || !googleSignIn;
    get('accountGoogleHint').hidden = googleSignIn;
    if (googleSignIn) googleButton.removeAttribute('aria-describedby');
    else googleButton.setAttribute('aria-describedby', 'accountGoogleHint');
  }
  function show(next) {
    mode = next;
    const titles = {login:'로그인', member:'내 계정', offline:'계정 연결 확인', loading:'로그인 상태 확인'};
    const intros = {login:'Google 계정으로 로그인하면 저장한 기획 후보와 브리핑을 다른 기기에서도 확인할 수 있습니다.',
      member:'Google 계정으로 로그인했습니다.',
      offline:messages.unavailable, loading:'로그인 상태를 불러오는 중입니다.'};
    get('accountTitle').textContent = titles[next];
    get('accountIntro').textContent = intros[next];
    get('accountGoogleOptions').hidden = next !== 'login';
    get('accountLogout').hidden = next !== 'member';
    get('accountRetry').hidden = next !== 'offline';
    showError();
    if (dialog.open) (next === 'login' && googleSignIn ? googleButton : get('accountTitle')).focus();
  }
  function displayState() { show(known ? (user ? 'member' : 'login') : 'offline'); }
  function apply(next, confirmed) {
    const changed = user?.id !== next?.id || known !== confirmed;
    user = next; known = confirmed;
    for (const el of openers) el.textContent = user ? '내 계정' : '로그인';
    showAdminLink();
    if (confirmed) try { sessionStorage.setItem('everycoll-admin', user?.admin === true ? '1' : '0'); } catch {}
    // These pages are for signed-in members; a confirmed sign-out returns to the entry page.
    if (confirmed && !user && !leaving) {
      leaving = true;
      location.replace('/?' + new URLSearchParams({next:location.pathname + location.search}));
    }
    if (changed) {
      if (dialog.open && !busy) displayState();
      window.dispatchEvent(new CustomEvent('everycoll-account-change', {detail:{user, known}}));
    }
  }
  function showAdminLink(admin = user?.admin === true) {
    const nav = document.querySelector('.brief-nav');
    let link = nav?.querySelector('[data-admin-link]');
    if (!nav || Boolean(link) === admin) return;
    if (link) return link.remove();
    link = document.createElement('a');
    link.href = '/admin';
    link.dataset.adminLink = '';
    link.textContent = '관리자';
    nav.append(link);
  }
  async function api(path, method = 'GET', body, actor) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (actor) headers['X-Everycoll-Account'] = actor;
    const response = await fetch('/api/account/' + path, {method, headers, credentials:'same-origin', cache:'no-store',
      ...((path === 'session' || path === 'interests') && {signal:AbortSignal.timeout(45_000)}),
      ...(body !== undefined && {body:JSON.stringify(body)})});
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || 'unavailable'), {code:data.error});
    return data;
  }
  function refresh() {
    if (inFlight) return inFlight;
    const seq = version;
    const check = api('session').then(data => {
      if (seq !== version) return;
      googleSignIn = data.googleSignIn === true;
      updateGoogleButton();
      apply(data.user, true);
    })
      .catch(error => { if (seq === version) apply(null, false); throw error; })
      .finally(() => { if (inFlight === check) inFlight = null; });
    inFlight = check;
    return check;
  }
  // The menu starts as it was on the last page, so it does not shift when the session is confirmed.
  try { if (sessionStorage.getItem('everycoll-admin') === '1') showAdminLink(true); } catch {}
  const ready = refresh().catch(() => {});
  async function current() {
    await ready;
    if (inFlight) await inFlight;
    if (!known) await refresh();
    if (!known) throw new Error('unavailable');
    return user;
  }
  async function memberRequest(path, method, body, actor) {
    if (!actor || actor !== (await current())?.id) throw new Error('different_account');
    try { return await api(path, method, body, actor); }
    catch (error) {
      if (['signed_out','different_account'].includes(error.code)) await refresh().catch(() => {});
      throw error;
    }
  }
  function announce() {
    if (channel) channel.postMessage('changed');
    else { try { localStorage.setItem('everycoll-account-change', String(Date.now())); } catch {} }
  }
  const sync = () => refresh().catch(() => {});
  function recheckIdentity() {
    ++version; inFlight = null;
    apply(null, false);
    if (dialog.open && !busy) show('loading');
    sync().then(() => { if (dialog.open && mode === 'loading' && !busy) displayState(); });
  }
  if (channel) channel.onmessage = recheckIdentity;
  window.addEventListener('storage', event => { if (event.key === 'everycoll-account-change') recheckIdentity(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  window.addEventListener('pageshow', event => { if (event.persisted) recheckIdentity(); });
  function setBusy(value) {
    busy = value;
    for (const el of dialog.querySelectorAll('button')) el.disabled = value;
    updateGoogleButton();
  }
  async function logout() {
    if (busy) return;
    setBusy(true); showError();
    try {
      const result = await api('logout', 'POST', undefined, user?.id);
      ++version; inFlight = null;
      leaving = true;
      apply(result.user, true); announce();
      dialog.close();
      location.assign('/');
    } catch (error) {
      if (error.code === 'different_account') { await sync(); displayState(); }
      showError(messages[error.code] || messages.unavailable);
    } finally { setBusy(false); }
  }
  async function open() {
    if (dialog.open) return;
    dialog.showModal(); show('loading');
    try { await refresh(); } catch {}
    if (dialog.open && mode === 'loading') displayState();
  }
  function close() { dialog.close(); }
  for (const el of openers) el.onclick = open;
  googleButton.onclick = () => {
    if (busy || !googleSignIn) return;
    const returnTo = location.pathname + location.search + location.hash;
    try { sessionStorage.setItem('everycoll-google-pending', '1'); } catch {}
    location.assign('/api/account/google/start?' + new URLSearchParams({returnTo}));
  };
  get('accountLogout').onclick = logout;
  get('accountRetry').onclick = async () => { show('loading'); await sync(); if (dialog.open) displayState(); };
  dialog.querySelector('.account-close').onclick = close;
  dialog.addEventListener('cancel', event => { event.preventDefault(); if (!busy) close(); });
  dialog.addEventListener('close', () => {
    showError();
    if (location.hash === '#login') history.replaceState(history.state,'',location.pathname + location.search);
  });
  window.addEventListener('hashchange', () => { if (location.hash === '#login') open(); });
  const returned = new URL(location.href);
  const googleError = returned.searchParams.get('googleError');
  if (googleError !== null) {
    returned.searchParams.delete('googleError');
    history.replaceState(history.state, '', returned);
    open().then(() => {
      if (dialog.open) showError(Object.hasOwn(googleMessages, googleError) ? googleMessages[googleError] : googleMessages.failed);
    });
  } else if (location.hash === '#login') open();
  try {
    if (sessionStorage.getItem('everycoll-google-pending')) {
      sessionStorage.removeItem('everycoll-google-pending');
      if (googleError === null) ready.then(() => { if (user) announce(); });
    }
  } catch {}
  // A notice the administrator switched on sits above every member page.
  const header = document.querySelector('.brief-header');
  if (header) {
    // The notice seen on the last page is in place from the start, so a page does not jump when the answer arrives.
    let bar = null;
    function show(notice, arriving) {
      if (!notice?.message) { bar?.remove(); bar = null; return; }
      if (!bar) {
        bar = document.createElement('p');
        bar.setAttribute('role', 'status');
        header.before(bar);
        if (arriving) bar.classList.add('arriving');
      }
      bar.className = 'site-notice' + (notice.level === 'warn' ? ' warn' : '') + (bar.classList.contains('arriving') ? ' arriving' : '');
      bar.textContent = notice.message;
    }
    let kept = null;
    try { kept = JSON.parse(sessionStorage.getItem('everycoll-notice') ?? 'null'); } catch {}
    show(kept, false);
    ready.then(async () => {
      if (!user) return show(null, false);
      const data = await fetch('/api/notice', {credentials:'same-origin', cache:'no-store'})
        .then(response => response.ok ? response.json() : null).catch(() => null);
      if (!data) return;
      show(data.notice, true);
      try {
        if (data.notice?.message) sessionStorage.setItem('everycoll-notice', JSON.stringify({level:data.notice.level, message:data.notice.message}));
        else sessionStorage.removeItem('everycoll-notice');
      } catch {}
    });
  }
  return {get user() { return user; }, get known() { return known; }, ready, current, refresh, memberRequest};
})();
