'use strict';

// While data is being read: a bar across the top, the logo's bars moving, and
// after a moment a small note of what is happening. A long read shows rows
// taking shape where the list will be.
(() => {
  const lines = ['8개국 차트를 훑어보는 중', '조회수 변화를 계산하는 중', '뜨는 키워드를 추리는 중', '채널과 영상을 짝짓는 중',
    '순위를 정렬하는 중', '썸네일을 맞춰 넣는 중'];
  const quiet = ['/api/account/session', '/api/notice', '/api/account/candidates'];
  const root = document.documentElement;
  const bar = document.createElement('div');
  bar.className = 'load-bar';
  bar.setAttribute('aria-hidden', 'true');
  const toast = document.createElement('div');
  toast.className = 'load-toast';
  toast.setAttribute('aria-hidden', 'true');
  const pulse = document.createElement('span');
  pulse.className = 'load-pulse';
  pulse.append(document.createElement('i'), document.createElement('i'), document.createElement('i'));
  const text = document.createElement('span');
  toast.append(pulse, text);
  let active = 0, progress = 0, tick, speak, shape, line = 0, skeleton;

  function place() {
    if (!bar.isConnected && document.body) document.body.append(bar, toast);
  }
  function advance() {
    // Each step covers part of what is left, so the bar slows but never stops or completes early.
    progress += (92 - progress) * .09;
    bar.style.setProperty('--load', progress.toFixed(1) + '%');
  }
  function say() {
    text.textContent = lines[line++ % lines.length] + '…';
    toast.classList.add('shown');
  }
  function sketch() {
    const anchor = document.getElementById('message');
    if (!anchor || skeleton) return;
    skeleton = document.createElement('div');
    skeleton.className = 'load-skeleton';
    skeleton.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < 6; index++) {
      const row = document.createElement('div');
      row.append(document.createElement('i'), document.createElement('b'), document.createElement('span'), document.createElement('em'));
      skeleton.append(row);
    }
    // The rows take shape where the list will be, below the notes that are already on the page.
    const score = document.getElementById('scoreSection'), list = document.getElementById('analysisFilters');
    if (score && !score.hidden) score.after(skeleton);
    else if (list) list.before(skeleton);
    else anchor.after(skeleton);
  }
  function start() {
    if (active++ > 0) return;
    place();
    progress = 6;
    line = 0;
    bar.classList.remove('done');
    bar.style.setProperty('--load', '6%');
    root.classList.add('is-loading');
    tick = setInterval(advance, 260);
    speak = setTimeout(() => { say(); speak = setInterval(say, 2200); }, 1100);
    shape = setTimeout(sketch, 450);
  }
  function finish() {
    if (active === 0 || --active > 0) return;
    clearInterval(tick);
    clearTimeout(speak);
    clearInterval(speak);
    clearTimeout(shape);
    skeleton?.remove();
    skeleton = null;
    bar.style.setProperty('--load', '100%');
    bar.classList.add('done');
    toast.classList.remove('shown');
    root.classList.remove('is-loading');
  }

  // Any line that says something is being read ("… 중…") is drawn as a live signal:
  // a turning scan ring, light passing through the words and a beam under them.
  const waiting = /(?:중…|중\.\.\.|불러오는 중|불러오는 중입니다\.)$/;
  function mark(node) {
    if (node?.nodeType !== 1 || node.childElementCount) return;
    const text = node.textContent.trim();
    node.classList.toggle('signal-wait', text.length <= 60 && waiting.test(text));
  }
  new MutationObserver(changes => {
    for (const change of changes) {
      mark(change.type === 'characterData' ? change.target.parentElement : change.target);
      for (const added of change.addedNodes) {
        mark(added);
        if (added.nodeType === 1) for (const inner of added.querySelectorAll('p, div, span, small, strong, h2, h3, button, li, td, summary')) mark(inner);
      }
    }
  }).observe(document, {subtree: true, childList: true, characterData: true});

  const read = window.fetch;
  window.fetch = function (input, options) {
    let path = '';
    try { path = new URL(typeof input === 'string' ? input : input.url, location.href).pathname; } catch {}
    const method = (options?.method ?? 'GET').toUpperCase();
    if (!path.startsWith('/api/') || method !== 'GET' || quiet.includes(path)) return read.apply(this, arguments);
    start();
    const request = read.apply(this, arguments);
    // The list is drawn after the body is read, slightly later than the response arrives.
    request.then(() => setTimeout(finish, 150), finish);
    return request;
  };
})();
