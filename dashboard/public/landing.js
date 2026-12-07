'use strict';

// Preserve bookmarks to the briefing sections and dialogs that previously lived at /.
function openBookmarkedBriefing() {
  if (['#discovery', '#preview', '#subscribe', '#login'].includes(location.hash)) {
    location.replace('/briefing' + location.search + location.hash);
  }
}
openBookmarkedBriefing();
window.addEventListener('hashchange', openBookmarkedBriefing);

// The charts are for signed-in members. The entry button signs the visitor in
// with Google and then opens the page they asked for.
const enter = document.getElementById('enter');
fetch('/api/collection-scope').then(response => response.ok ? response.json() : null).then(scope => {
  if (!Number.isInteger(scope?.activeCountries) || scope.activeCountries < 0) return;
  document.getElementById('activeCountryCount').textContent = String(scope.activeCountries);
  document.getElementById('landingScope').hidden = false;
}).catch(() => {});
const entryNote = document.getElementById('entryNote');
const entry = new URLSearchParams(location.search);
const signInMessages = {
  rate_limit: '로그인 시도가 많습니다. 10분 뒤 다시 시도해 주세요.',
  cancelled: 'Google 로그인을 취소했습니다.',
  unavailable: '지금은 Google 로그인에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.',
  account: '계정 상태가 바뀌었습니다. 다시 로그인해 주세요.',
  blocked: '이 계정은 이용이 제한되었습니다. 관리자에게 문의해 주세요.',
  failed: 'Google 로그인을 완료하지 못했습니다. 다시 시도해 주세요.'
};

function memberPage(value) {
  try {
    const url = new URL(value || '/my', location.origin);
    if (url.origin !== location.origin ||
      !['/studio', '/studio/', '/briefing', '/briefing/', '/admin', '/admin/', '/my', '/my/'].includes(url.pathname)) return '/my';
    return url.pathname + url.search + url.hash;
  } catch { return '/my'; }
}
function note(text) {
  entryNote.textContent = text;
  entryNote.hidden = !text;
}

const destination = memberPage(entry.get('next'));
const signInError = entry.get('googleError');
// Every entry link signs in first; each area's link then opens that area.
const entries = [...document.querySelectorAll('[data-enter]')];
const target = link => link.dataset.enter || destination;
enter.href = '/api/account/google/start?' + new URLSearchParams({returnTo: destination});
for (const link of entries) link.href = '/api/account/google/start?' + new URLSearchParams({returnTo: target(link)});
if (signInError !== null) {
  note(Object.hasOwn(signInMessages, signInError) ? signInMessages[signInError] : signInMessages.failed);
  entry.delete('googleError');
  history.replaceState(history.state, '', location.pathname + (entry.size ? '?' + entry : '') + location.hash);
} else if (entry.has('next')) {
  note('로그인한 뒤 이용할 수 있습니다.');
}
fetch('/api/account/session', {credentials: 'same-origin', cache: 'no-store'}).then(response => response.json()).then(data => {
  if (data.user) {
    enter.href = destination;
    document.getElementById('enterLabel').textContent = '들어가기';
    for (const link of entries) {
      link.href = target(link);
      if (link.dataset.signedIn) (link.querySelector('span:last-child') ?? link).textContent = link.dataset.signedIn;
    }
    if (signInError === null) note('');
  } else if (data.googleSignIn !== true) {
    note(signInMessages.unavailable);
  }
}).catch(() => {});

const art = document.querySelector('.art');
const parallax = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');

function followPointer(event) {
  art.style.setProperty('--shift-x', (event.clientX / innerWidth - .5) * 16 + 'px');
  art.style.setProperty('--shift-y', (event.clientY / innerHeight - .5) * 12 + 'px');
}

function resetPosition() {
  art.style.removeProperty('--shift-x');
  art.style.removeProperty('--shift-y');
}

function syncParallax() {
  if (parallax.matches) {
    window.addEventListener('pointermove', followPointer);
    document.documentElement.addEventListener('pointerleave', resetPosition);
  } else {
    window.removeEventListener('pointermove', followPointer);
    document.documentElement.removeEventListener('pointerleave', resetPosition);
    resetPosition();
  }
}
parallax.addEventListener('change', syncParallax);
syncParallax();
