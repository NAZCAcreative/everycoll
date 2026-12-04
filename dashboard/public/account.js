'use strict';

window.EverycollAccount = (() => {
  const dialog = document.createElement('dialog');
  dialog.className = 'account-dialog';
  dialog.id = 'accountDialog';
  dialog.setAttribute('aria-labelledby', 'accountTitle');
  dialog.innerHTML = `
    <header><h2 id="accountTitle" tabindex="-1">로그인</h2><button type="button" class="account-close" aria-label="계정 창 닫기">×</button></header>
    <p id="accountIntro"></p>
    <form id="accountForm" method="post" action="/api/account/login">
      <label for="accountName">아이디</label>
      <input id="accountName" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required>
      <small id="accountNameHint" hidden>한글, 영문, 숫자, 밑줄을 사용해 3~30자로 입력하세요.</small>
      <div id="accountRecoveryField" hidden><label for="accountRecovery">복구 코드</label><input id="accountRecovery" name="recovery" autocomplete="off" spellcheck="false"></div>
      <label for="accountPassword" id="accountPasswordLabel">비밀번호</label>
      <input id="accountPassword" name="password" type="password" autocomplete="current-password" required>
      <small id="accountPasswordHint" hidden>공백을 포함해 15~128자로 입력하세요.</small>
      <div id="accountConfirmField" hidden><label for="accountConfirm">비밀번호 확인</label><input id="accountConfirm" name="confirmation" type="password" autocomplete="new-password"></div>
      <button type="submit" class="account-primary" id="accountSubmit">로그인</button>
    </form>
    <div id="accountGoogleOptions" hidden>
      <div class="account-divider" aria-hidden="true">또는</div>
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
    <div id="accountLinks" class="account-links">
      <button type="button" class="account-link" data-mode="signup">회원가입</button>
      <button type="button" class="account-link" data-mode="recover">비밀번호 재설정</button>
      <button type="button" class="account-link" data-mode="login">로그인으로 돌아가기</button>
    </div>
    <div id="accountBackup" hidden>
      <label for="accountCode">내 복구 코드</label><input id="accountCode" readonly spellcheck="false" autocomplete="off">
      <button type="button" class="account-link" id="accountCopy">복사</button>
      <button type="button" class="account-primary" id="accountDone">확인</button>
    </div>
    <button type="button" class="account-primary" id="accountLogout" hidden>로그아웃</button>
    <button type="button" class="account-primary" id="accountRetry" hidden>다시 연결</button>
    <p id="accountError" class="account-error" role="alert" hidden></p>`;
  document.body.append(dialog);
  const get = id => dialog.querySelector('#' + id);
  const openers = [...document.querySelectorAll('[data-open-account]')];
  const form = get('accountForm');
  const name = get('accountName'), password = get('accountPassword'), confirmation = get('accountConfirm');
  const recovery = get('accountRecovery');
  const googleButton = get('accountGoogle');
  const googleMessages = {
    rate_limit: '로그인 시도가 많습니다. 10분 뒤 다시 시도해 주세요.',
    cancelled: 'Google 로그인을 취소했습니다.',
    unavailable: '지금은 Google 로그인에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.',
    account: '계정 상태가 바뀌었습니다. 현재 계정을 확인한 후 다시 시도해 주세요.',
    failed: 'Google 로그인을 완료하지 못했습니다. 다시 시도해 주세요.'
  };
  const messages = {
    username: '아이디는 한글, 영문, 숫자, 밑줄로 3~30자를 입력해 주세요.',
    password: '비밀번호는 공백을 포함해 15~128자로 입력해 주세요.',
    username_taken: '이미 사용 중인 아이디입니다.',
    invalid_login: '아이디와 비밀번호를 다시 확인해 주세요.',
    invalid_recovery: '아이디와 복구 코드가 일치하는지 확인해 주세요.',
    different_account: '로그인 상태가 바뀌었습니다. 현재 계정을 다시 확인해 주세요.',
    rate_limit: '시도가 많습니다. 10분 뒤 다시 시도해 주세요.',
    unavailable: '계정 서버에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.'
  };
  let user = null, known = false, version = 0, inFlight, busy = false, mode;
  let googleSignIn = false;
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
    const isForm = ['login', 'signup', 'recover'].includes(next);
    const newPassword = next === 'signup' || next === 'recover';
    password.value = ''; confirmation.value = ''; recovery.value = ''; get('accountCode').value = '';
    get('accountCopy').textContent = '복사';
    const titles = {login:'로그인', signup:'회원가입', recover:'비밀번호 재설정', member:'내 계정',
      backup:'복구 코드를 보관하세요', offline:'계정 연결 확인', loading:'로그인 상태 확인'};
    const intros = {login:'저장한 기획 후보와 브리핑을 다른 기기에서도 확인하세요.',
      signup:'기획 후보와 메모를 보관할 계정을 만드세요.',
      recover:'가입할 때 보관한 복구 코드와 새 비밀번호를 입력하세요.',
      member:(user?.username || '') + ' 계정으로 로그인했습니다.',
      backup:'비밀번호를 잊었을 때 사용하는 일회용 코드입니다. 이 창을 닫기 전에 안전한 곳에 보관하세요.',
      offline:messages.unavailable, loading:'로그인 상태를 불러오는 중입니다.'};
    get('accountTitle').textContent = titles[next];
    get('accountIntro').textContent = intros[next];
    form.hidden = !isForm; get('accountLinks').hidden = !isForm;
    get('accountGoogleOptions').hidden = next !== 'login' && next !== 'signup';
    get('accountBackup').hidden = next !== 'backup'; get('accountLogout').hidden = next !== 'member';
    get('accountRetry').hidden = next !== 'offline';
    get('accountNameHint').hidden = next !== 'signup';
    get('accountPasswordHint').hidden = !newPassword;
    name.setAttribute('aria-describedby', next === 'signup' ? 'accountNameHint' : '');
    password.setAttribute('aria-describedby', newPassword ? 'accountPasswordHint' : '');
    get('accountRecoveryField').hidden = recovery.disabled = next !== 'recover';
    recovery.required = next === 'recover';
    get('accountConfirmField').hidden = confirmation.disabled = !newPassword;
    confirmation.required = newPassword;
    get('accountPasswordLabel').textContent = next === 'recover' ? '새 비밀번호' : '비밀번호';
    password.autocomplete = newPassword ? 'new-password' : 'current-password';
    get('accountSubmit').textContent = next === 'signup' ? '계정 만들기' : next === 'recover' ? '새 비밀번호 저장' : '로그인';
    for (const link of dialog.querySelectorAll('[data-mode]')) link.hidden = (next === 'login') === (link.dataset.mode === 'login');
    showError();
    if (dialog.open) (isForm ? name : get('accountTitle')).focus();
  }
  function displayState() { show(known ? (user ? 'member' : 'login') : 'offline'); }
  function apply(next, confirmed) {
    const changed = user?.id !== next?.id || known !== confirmed;
    user = next; known = confirmed;
    for (const el of openers) el.textContent = user ? '내 계정' : '로그인';
    if (changed) {
      if (dialog.open && !busy) displayState();
      window.dispatchEvent(new CustomEvent('everycoll-account-change', {detail:{user, known}}));
    }
  }
  async function api(path, method = 'GET', body, actor) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (actor) headers['X-Everycoll-Account'] = actor;
    const response = await fetch('/api/account/' + path, {method, headers, credentials:'same-origin', cache:'no-store',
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
    form.setAttribute('aria-busy', String(value));
  }
  async function authenticate(action) {
    if (busy) return;
    if (action !== 'login' && action !== 'logout') {
      const length = [...password.value.normalize('NFC')].length;
      if (length < 15 || length > 128) { showError(messages.password); password.focus(); return; }
      if (password.value !== confirmation.value) { showError('두 비밀번호가 일치하지 않습니다.'); confirmation.focus(); return; }
    }
    const data = action === 'logout' ? undefined : {username:name.value, password:password.value};
    if (action === 'recover') data.recoveryCode = recovery.value;
    setBusy(true); showError();
    try {
      const result = await api(action, 'POST', data, action === 'logout' ? user?.id : undefined);
      ++version; inFlight = null;
      apply(result.user, true); announce(); form.reset();
      if (result.recoveryCode) {
        show('backup'); get('accountCode').value = result.recoveryCode;
      } else { dialog.close(); }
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
  function close() {
    form.reset(); get('accountCode').value = '';
    dialog.close();
  }
  for (const el of openers) el.onclick = open;
  for (const el of dialog.querySelectorAll('[data-mode]')) el.onclick = () => show(el.dataset.mode);
  form.onsubmit = event => { event.preventDefault(); authenticate(mode); };
  googleButton.onclick = () => {
    if (busy || !googleSignIn) return;
    const returnTo = location.pathname + location.search + location.hash;
    try { sessionStorage.setItem('everycoll-google-pending', '1'); } catch {}
    location.assign('/api/account/google/start?' + new URLSearchParams({returnTo}));
  };
  get('accountLogout').onclick = () => authenticate('logout');
  get('accountRetry').onclick = async () => { show('loading'); await sync(); if (dialog.open) displayState(); };
  get('accountCopy').onclick = async () => {
    const code = get('accountCode');
    try { await navigator.clipboard.writeText(code.value); get('accountCopy').textContent = '복사됨'; }
    catch { code.focus(); code.select(); showError('선택한 코드를 복사해 보관하세요.'); }
  };
  get('accountDone').onclick = close;
  dialog.querySelector('.account-close').onclick = close;
  dialog.addEventListener('cancel', event => { event.preventDefault(); if (!busy) close(); });
  dialog.addEventListener('close', () => {
    form.reset(); get('accountCode').value = ''; showError();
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
  return {get user() { return user; }, get known() { return known; }, ready, current, refresh, memberRequest};
})();
