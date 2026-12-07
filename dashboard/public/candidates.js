'use strict';

window.EverycollCandidates = (() => {
  const account = window.EverycollAccount;
  const make = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const board = make('dialog', undefined, 'candidate-board');
  board.id = 'candidateBoard';
  board.setAttribute('aria-labelledby', 'candidateHeading');
  board.innerHTML = `<header><div><h2 id="candidateHeading">기획 후보 보관함</h2>
    <p id="candidateScope">이 브라우저에 저장한 영상과 기획 메모입니다.</p></div>
    <button type="button" class="candidate-close" aria-label="보관함 닫기">×</button></header>
    <details id="productionGuide" class="candidate-guide">
      <summary>영상 제작 가이드</summary>
      <ol>
        <li><strong>근거에서 질문 하나 고르기</strong><p>내 페이지나 브리핑에서 후보를 담고 서로 다른 채널의 원본 두 편을 열어 보세요. 두 영상이 같은 질문에 답하는지, 내가 직접 보여줄 장면이 있는지 확인하세요. 발견 국가와 영상 전체 조회수의 관측 기간을 따로 메모하세요.</p></li>
        <li><strong>내가 확인할 내용을 기획 메모에 쓰기</strong><p>‘누가 궁금해하는가 / 한 가지 질문 / 직접 찍을 비교 장면 / 판단 기준’을 채우세요. 게임 공략이라면 “처음 하는 사람이 같은 출발점에서 A와 B 중 어느 길로 가야 더 빨리 도착할까?”처럼 좁힐 수 있습니다. 여행이라면 “역에서 행사장까지 초행길에 찾기 쉬운 출구는?”을 고르고 갈림길 표지판과 실제 도보 시간을 찍어 보세요.</p></li>
        <li><strong>40초 비교 영상 찍기</strong><p>예시 촬영 순서입니다. 0–3초에는 두 갈래 길을 나란히 보여주고 질문을 던집니다. 3–10초에는 출발점과 장비를 보여줍니다. 10–28초에는 같은 조건에서 각 길을 세 번씩 직접 달린 화면을 편집합니다. 28–36초에는 실제 기록을 나란히 놓고, 36–40초에는 어느 상황에 어떤 길을 고를지 한 문장으로 답합니다.</p></li>
        <li><strong>편집하고 발행하기</strong><p>두 화면의 출발 프레임을 맞추고 A·B와 실측 시간을 자막으로 넣으세요. 제목은 ‘초보자 첫 이동, A길과 B길을 각각 세 번 달려봤습니다’처럼 영상에서 확인할 내용을 약속하세요. 썸네일에는 갈림길과 두 경로를 담으세요.</p></li>
        <li><strong>다음 편에 한 가지 반영하기</strong><p>사용한 후보에 ‘촬영에 사용’을 체크하세요. 발행 7일 뒤 내 채널의 비슷한 길이 영상과 비교해 보세요. 시청 지속 시간 그래프에서 이탈이 두드러지는 장면이 있다면 다음 편에서 바꿀 점을 기획 메모에 남기세요. <a href="https://support.google.com/youtube/answer/9314415?hl=ko" target="_blank" rel="noopener noreferrer">YouTube 시청 지속 시간 도움말</a></p></li>
      </ol>
    </details>
    <button type="button" id="candidateImport" hidden>이 브라우저의 후보 가져오기</button>
    <p class="candidate-feedback" role="status"></p>
    <p class="candidate-empty">영상 옆의 ‘후보 담기’를 누르면 여기에 모입니다.</p>
    <ul class="candidate-list"></ul>`;
  document.body.append(board);
  const list = board.querySelector('.candidate-list');
  const productionGuide = board.querySelector('#productionGuide');
  const feedback = board.querySelector('[role=status]');
  const importButton = board.querySelector('#candidateImport');
  const toast = make('p', '', 'candidate-toast');
  toast.setAttribute('role', 'status');
  toast.hidden = true;
  let toastTimer;
  let database;
  let saved = new Map();
  let readVersion = 0;
  let owner;
  const labels = new Map();
  const loadingLabels = new Set();
  let updates;
  try { updates = new BroadcastChannel('everycoll-candidates'); } catch {}

  function notify(message) {
    if (board.open) { feedback.textContent = message; return; }
    const openDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    (openDialog || document.body).append(toast);
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 3000);
  }
  const storageError = () => notify(owner === null ? '보관함을 읽거나 저장하지 못했습니다. 브라우저의 사이트 저장 공간을 확인해 주세요.' :
    '계정 보관함에 연결하지 못했습니다. 로그인 상태를 확인한 뒤 다시 시도해 주세요.');

  function openDatabase() {
    if (!database) {
      database = new Promise((resolve, reject) => {
        const request = indexedDB.open('everycoll-candidates', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('videos', { keyPath: 'videoId' });
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); database = null; };
          resolve(db);
        };
      }).catch(error => { database = null; throw error; });
    }
    return database;
  }

  async function localEntries() {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const request = db.transaction('videos').objectStore('videos').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function refresh() {
    const version = ++readVersion;
    const member = await account.current();
    if (version !== readVersion) return;
    const entries = member ? (await account.memberRequest('candidates','GET',undefined,member.id)).entries : await localEntries();
    if (version !== readVersion || member?.id !== account.user?.id) return;
    owner = member?.id || null;
    saved = new Map(entries.map(entry => [entry.videoId, entry]));
    updateDisplay();
  }
  function updateDisplay() {
    for (const opener of document.querySelectorAll('[data-open-candidates]')) {
      opener.textContent = saved.size ? '후보함 ' + saved.size : '후보함';
      opener.setAttribute('aria-label', '기획 후보 보관함 열기 · ' + saved.size + '편');
    }
    document.querySelectorAll('[data-candidate-id]').forEach(updateButton);
    if (board.open) renderBoard();
  }

  // Each mutation reads the latest record inside its write transaction. Notes and
  // filming status edited in separate tabs can therefore be saved independently.
  async function changeLocal(id, action, fields) {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('videos', 'readwrite');
      const store = tx.objectStore('videos');
      let changed = false;
      const request = store.get(id);
      request.onsuccess = () => {
        const previous = request.result;
        if (action === 'POST' && !previous) store.put({videoId:id, savedAt:Date.now(), note:'', used:false});
        else if (action === 'PATCH' && previous) store.put({...previous,...fields});
        else if (action === 'DELETE' && previous) store.delete(id);
        else return;
        changed = true;
      };
      tx.oncomplete = () => resolve(changed);
      tx.onabort = () => reject(tx.error);
    });
  }
  async function change(id, action, fields = {}) {
    const expected = owner;
    const member = await account.current();
    if (expected !== undefined && expected !== (member?.id || null)) throw new Error('different_account');
    const written = member ? (await account.memberRequest('candidates',action,{videoId:id,...fields},member.id)).changed :
      await changeLocal(id,action,fields);
    if (written) updates?.postMessage(member?.id || 'guest');
    await refresh();
    if (member?.id !== account.user?.id) throw new Error('different_account');
    return written;
  }

  function updateButton(button) {
    const id = button.dataset.candidateId;
    const exists = saved.has(id);
    button.textContent = exists ? '✓ 담은 후보' : '+ 후보 담기';
    button.dataset.saved = String(exists);
    button.setAttribute('aria-label', (labels.get(id)?.title || '영상') + (exists ? ' · 보관함에서 보기' : ' · 기획 후보에 담기'));
  }

  function button(video) {
    const id = video?.videoId ?? video?.id;
    if (!/^[\w-]{11}$/.test(id || '')) return document.createDocumentFragment();
    if (video.title) labels.set(id, { title: video.title, channel: video.channel || labels.get(id)?.channel || '' });
    const action = make('button', '', 'candidate-save');
    action.type = 'button';
    action.dataset.candidateId = id;
    updateButton(action);
    action.onclick = async () => {
      if (saved.has(id)) { openBoard(id); return; }
      try {
        await change(id, 'POST');
        notify('기획 후보에 담았습니다.');
      } catch { storageError(); }
    };
    return action;
  }

  function createRow(id) {
    const row = make('li');
    row.dataset.videoId = id;
    const title = make('a', '', 'candidate-title');
    title.href = 'https://www.youtube.com/watch?v=' + id;
    title.target = '_blank';
    title.rel = 'noopener noreferrer';
    const channel = make('small', '', 'candidate-channel');
    const form = make('form', undefined, 'candidate-note');
    const label = make('label', '기획 메모');
    const note = make('input');
    note.type = 'text';
    note.maxLength = 8192;
    note.id = 'candidate-note-' + id;
    label.htmlFor = note.id;
    const save = make('button', '메모 저장');
    save.type = 'submit';
    form.append(label, note, save);
    form.onsubmit = async event => {
      event.preventDefault();
      const value = note.value;
      try {
        const written = await change(id, 'PATCH', {note:value});
        notify(written ? '기획 메모를 저장했습니다.' : '이 후보는 이미 삭제되었습니다.');
      } catch { storageError(); }
    };
    const actions = make('div', undefined, 'candidate-actions');
    const used = make('input');
    used.type = 'checkbox';
    const filmed = make('label');
    filmed.append(used, ' 촬영에 사용');
    used.onchange = async () => {
      const checked = used.checked;
      try { await change(id, 'PATCH', {used:checked}); }
      catch { used.checked = saved.get(id)?.used || false; storageError(); }
    };
    const remove = make('button', '후보 삭제');
    remove.type = 'button';
    remove.onclick = async () => {
      try {
        await change(id, 'DELETE');
        notify('보관함에서 삭제했습니다.');
        (list.querySelector('a') || board.querySelector('.candidate-close')).focus();
      } catch { storageError(); }
    };
    actions.append(filmed, remove);
    row.append(title, channel, form, actions);
    return row;
  }

  function renderBoard() {
    board.querySelector('#candidateScope').textContent = owner ? '내 계정에 저장한 영상과 기획 메모입니다.' :
      '이 브라우저에 저장한 영상과 기획 메모입니다.';
    importButton.hidden = !owner;
    const entries = [...saved.values()].sort((a, b) => b.savedAt - a.savedAt || a.videoId.localeCompare(b.videoId));
    board.querySelector('.candidate-empty').hidden = !!entries.length;
    const rows = new Map([...list.children].map(row => [row.dataset.videoId, row]));
    for (const [id, row] of rows) if (!saved.has(id)) row.remove();
    entries.forEach((entry, index) => {
      const id = entry.videoId;
      const row = rows.get(id) || createRow(id);
      const label = labels.get(id);
      row.querySelector('a').textContent = label?.title || 'YouTube 영상 · ' + id;
      row.querySelector('small').textContent = label?.channel || '';
      row.querySelector('[type=checkbox]').checked = entry.used;
      const note = row.querySelector('[type=text]');
      if (note.value === note.defaultValue) note.value = entry.note;
      note.defaultValue = entry.note;
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
    });
  }

  // Only the user's selection and edits persist. Resolve missing public titles
  // in batches when the board is opened, sending only the saved video IDs.
  async function loadLabels() {
    const ids = [...saved.keys()].filter(id => !labels.has(id) && !loadingLabels.has(id));
    for (let start = 0; board.open && start < ids.length; start += 50) {
      const batch = ids.slice(start, start + 50).filter(id => saved.has(id) && !labels.has(id) && !loadingLabels.has(id));
      if (!batch.length) continue;
      batch.forEach(id => loadingLabels.add(id));
      try {
        const res = await fetch('/api/candidate-videos?' + new URLSearchParams({ ids: batch.join(',') }));
        if (!res.ok) throw new Error();
        const { videos } = await res.json();
        for (const video of videos) labels.set(video.videoId, video);
        for (const id of batch) if (!labels.has(id)) labels.set(id, null);
        if (board.open) renderBoard();
      } catch {
        if (board.open) feedback.textContent = '일부 영상 제목을 불러오지 못했습니다. 원본 링크와 메모를 확인할 수 있습니다.';
        break;
      } finally { batch.forEach(id => loadingLabels.delete(id)); }
    }
  }
  async function openBoard(focusId) {
    if (!board.open) board.showModal();
    feedback.textContent = '';
    try {
      await refresh();
      if (!board.open) return;
      if (focusId) document.getElementById('candidate-note-' + focusId)?.focus();
      loadLabels();
    } catch { storageError(); }
  }
  importButton.onclick = async () => {
    if (!owner || importButton.disabled) return;
    const expected = owner;
    importButton.disabled = true;
    try {
      const entries = await localEntries();
      const eligible = entries.filter(entry => typeof entry.note === 'string' && entry.note.length <= 8192 && !entry.note.includes('\0'));
      const encoder = new TextEncoder();
      let added = 0, batch = [], bytes = 0;
      for (const entry of eligible) {
        const size = encoder.encode(JSON.stringify(entry)).length + 1;
        if (batch.length === 50 || bytes + size > 250 * 1024) {
          added += (await account.memberRequest('candidates/import','POST',{entries:batch},expected)).changed;
          batch = []; bytes = 0;
        }
        batch.push(entry); bytes += size;
      }
      if (batch.length) added += (await account.memberRequest('candidates/import','POST',{entries:batch},expected)).changed;
      if (expected !== account.user?.id) return;
      if (added) updates?.postMessage(expected);
      await refresh();
      if (expected !== account.user?.id) return;
      const skipped = entries.length - eligible.length;
      feedback.textContent = (added ? '새 후보 ' + added + '편을 계정에 가져왔습니다.' :
        eligible.length ? '이 브라우저의 후보가 이미 계정에 있습니다.' : '가져올 후보가 없습니다.') +
        (skipped ? ' 메모를 줄인 뒤 다시 가져올 후보가 ' + skipped + '편 있습니다.' : '');
      if (board.open) loadLabels();
    } catch { if (expected === account.user?.id) storageError(); }
    finally { importButton.disabled = false; }
  };
  board.querySelector('.candidate-close').onclick = () => board.close();
  board.addEventListener('close', () => { productionGuide.open = false; });
  for (const opener of document.querySelectorAll('[data-open-production-guide]')) opener.onclick = () => {
    productionGuide.open = true;
    openBoard();
    productionGuide.querySelector('summary').focus();
  };
  for (const opener of document.querySelectorAll('[data-open-candidates]')) opener.onclick = () => openBoard();
  const sync = () => refresh().then(() => { if (board.open) loadLabels(); }).catch(() => { if (board.open) storageError(); });
  window.addEventListener('everycoll-account-change', event => {
    const next = event.detail.user?.id || null;
    if (owner !== undefined && (owner !== next || !event.detail.known) && board.open) board.close();
    ++readVersion; owner = event.detail.known ? next : undefined;
    saved.clear(); list.replaceChildren(); feedback.textContent = ''; toast.hidden = true;
    importButton.hidden = !owner;
    updateDisplay();
    if (event.detail.known) sync();
  });
  if (updates) updates.onmessage = event => { if (event.data === (owner || 'guest')) sync(); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  sync();
  return { button };
})();
