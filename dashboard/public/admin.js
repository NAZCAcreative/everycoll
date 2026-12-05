'use strict';

(() => {
  const get = id => document.getElementById(id);
  const count = new Intl.NumberFormat('ko-KR');
  const dateTime = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul', dateStyle:'medium', timeStyle:'short'});
  const day = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul', dateStyle:'medium'});
  const number = value => value === null || value === undefined ? '—' : count.format(value);
  const when = (value, format = dateTime) => value && !Number.isNaN(Date.parse(value)) ? format.format(new Date(value)) : '—';
  const messages = {
    forbidden: '관리자 권한이 없습니다.',
    signed_out: '로그인이 만료되었습니다. 다시 로그인해 주세요.',
    different_account: '로그인한 계정이 바뀌었습니다. 새로고침해 주세요.',
    protected: '변경할 수 없습니다. 관리자 계정과 본인 계정은 바꿀 수 없고, 수집 국가는 하나 이상 남아야 합니다.',
    missing: '대상을 찾을 수 없습니다.',
    unavailable: '관리자 정보를 불러올 수 없습니다. 잠시 후 다시 시도해 주세요.'
  };
  const countryNames = new Map();
  let actor = null, term = '', loaded = 0, busy = false;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function status(text, failed = false) {
    get('adminStatus').textContent = text;
    get('adminStatus').classList.toggle('error', failed);
  }
  function tiles(list, entries) {
    list.replaceChildren(...entries.map(([label, value, detail]) => {
      const tile = element('div'), figure = element('dd', value);
      if (detail) figure.append(element('small', detail));
      tile.append(element('dt', label), figure);
      return tile;
    }));
  }
  function state(text, kind) { return element('span', text, 'admin-state' + (kind ? ' ' + kind : '')); }
  function row(cells) {
    const line = element('tr');
    for (const [content, className] of cells) {
      const cell = element('td', undefined, className);
      cell.append(content);
      line.append(cell);
    }
    return line;
  }
  function emptyRow(body, columns, text) {
    const cell = element('td', text, 'empty');
    cell.colSpan = columns;
    const line = element('tr');
    line.append(cell);
    body.replaceChildren(line);
  }
  const country = code => code ? (countryNames.get(code) ? countryNames.get(code) + ' (' + code + ')' : code) : '—';

  async function request(path, body) {
    const response = await fetch('/api/admin/' + path, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
      headers: {'X-Everycoll-Account': actor, ...(body && {'Content-Type': 'application/json'})},
      ...(body && {body: JSON.stringify(body)})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(data.error || 'unavailable'), {code: data.error});
    return data;
  }
  const explain = error => Object.hasOwn(messages, error.code) ? messages[error.code] : messages.unavailable;

  function showOverview(data) {
    tiles(get('memberTiles'), [
      ['전체 회원', number(data.members), '관리자 ' + number(data.admins) + '명'],
      ['최근 7일 가입', number(data.newMembers)],
      ['최근 7일 로그인', number(data.recentMembers)],
      ['로그인된 기기', number(data.sessions)],
      ['저장된 후보', number(data.candidates)],
      ['브리핑 구독', number(data.subscriptions)],
      ['차단된 회원', number(data.blocked)]
    ]);
    const runs = data.runs ?? {}, collected = data.collection ?? {};
    tiles(get('collectionTiles'), [
      ['최근 수집일', collected.archiveDate ?? '—', '보관 ' + number(collected.availableDates?.length ?? 0) + '일'],
      ['24시간 수집 성공', number(runs.succeeded ?? 0)],
      ['24시간 수집 실패', number(runs.failed ?? 0)],
      ['진행 중', number(runs.running ?? 0)],
      ['지원되지 않음', number(runs.unsupported ?? 0)]
    ]);
    const switches = data.countries ?? [];
    for (const item of switches) countryNames.set(item.code, item.name);
    if (!switches.length) emptyRow(get('countryRows'), 4, '수집 국가 설정을 불러올 수 없습니다.');
    else get('countryRows').replaceChildren(...switches.map(item => {
      const actions = element('div', undefined, 'admin-actions');
      const button = element('button', item.enabled ? '수집 중지' : '수집 재개', 'admin-button');
      button.type = 'button';
      button.onclick = () => confirmAction('country', {code: item.code, enabled: !item.enabled},
        item.name + (item.enabled ? ' 수집 중지' : ' 수집 재개'),
        item.enabled ? item.name + ' 수집을 중지합니다. 다음 수집부터 빠지고 사이트 목록에서 숨겨집니다.'
          : item.name + ' 수집을 재개합니다. 다음 수집부터 포함되고 사이트 목록에 다시 표시됩니다.', button.textContent);
      actions.append(button);
      return row([[country(item.code)], [item.enabled ? state('수집 중', 'good') : state('중지됨')],
        [when(item.updatedAt)], [actions]]);
    }));
    const review = collected.review;
    get('reviewNote').textContent = review ? review.day + ' 기준 · ' + when(review.reviewedAt) + ' 점검' : '점검 기록을 불러올 수 없습니다.';
    if (!review?.countries.length) emptyRow(get('reviewRows'), 7, '점검 기록이 없습니다.');
    else get('reviewRows').replaceChildren(...review.countries.map(item => {
      const incomplete = item.incompleteRuns > 0, short = item.shortfall > 0;
      const mark = item.verifiedVideos === null || item.verifiedVideos === undefined ? state('확인 전')
        : incomplete ? state('미완료 ' + number(item.incompleteRuns) + '건', 'bad')
        : short ? state('목표 미달', 'warn') : state('목표 달성', 'good');
      return row([[country(item.code)], [number(item.target), 'num'], [number(item.verifiedVideos ?? item.uniqueVideos), 'num'],
        [number(item.shortfall), 'num'], [number(item.uniqueChannels), 'num'], [number(item.topicCount), 'num'], [mark]]);
    }));
    const failures = data.failures ?? [];
    get('failureNote').textContent = failures.length ? '최근 실패 ' + failures.length + '건' : '최근 3일 동안 실패한 수집이 없습니다.';
    get('failureTable').hidden = !failures.length;
    get('failureRows').replaceChildren(...failures.map(item => row([[when(item.scheduledFor)], [item.platform], [item.source],
      [country(item.country)], [item.error || '—']])));
  }

  function memberRow(member) {
    const name = element('span', member.username);
    name.append(element('span', member.id, 'admin-id'));
    const mark = member.admin ? state('관리자', 'good') : member.blocked ? state('차단됨', 'bad') : state('이용 중');
    const actions = element('div', undefined, 'admin-actions');
    if (!member.admin && member.id !== actor) {
      const add = (label, action, title, text) => {
        const button = element('button', label, 'admin-button');
        button.type = 'button';
        button.onclick = () => confirmAction('member', {id: member.id, action}, title, text, label);
        actions.append(button);
      };
      if (member.sessions > 0) add('로그아웃', 'signOut', '모든 기기에서 로그아웃',
        member.username + ' 회원을 로그인된 모든 기기에서 로그아웃합니다. 회원은 다시 로그인할 수 있습니다.');
      if (member.blocked) add('차단 해제', 'unblock', '차단 해제', member.username + ' 회원이 다시 로그인할 수 있게 합니다.');
      else add('차단', 'block', '회원 차단', member.username + ' 회원을 로그아웃하고 다시 로그인하지 못하게 합니다.');
    }
    return row([[name], [when(member.createdAt, day)], [when(member.lastLogin)], [number(member.sessions), 'num'],
      [number(member.candidates), 'num'], [member.briefingCountry ? country(member.briefingCountry) : '—'], [mark], [actions]]);
  }
  async function loadMembers(reset) {
    if (reset) loaded = 0;
    const data = await request('members?' + new URLSearchParams({search: term, offset: loaded}));
    const rows = data.members.map(memberRow);
    if (reset) get('memberRows').replaceChildren(...rows);
    else get('memberRows').append(...rows);
    loaded += data.members.length;
    if (!loaded) emptyRow(get('memberRows'), 8, term ? '검색 결과가 없습니다.' : '회원이 없습니다.');
    get('memberNote').textContent = (term ? '검색 결과 ' : '전체 ') + number(data.total) + '명 중 ' + number(loaded) + '명 표시';
    get('memberMore').hidden = loaded >= data.total || !data.members.length;
  }

  const dialog = get('adminConfirm');
  let pending = null;
  function confirmAction(path, body, title, text, label) {
    pending = {path, body};
    get('adminConfirmTitle').textContent = title;
    get('adminConfirmText').textContent = text;
    dialog.querySelector('[data-confirm]').textContent = label;
    dialog.showModal();
  }
  dialog.querySelector('[data-cancel]').onclick = () => dialog.close();
  dialog.querySelector('[data-confirm]').onclick = async () => {
    const change = pending;
    dialog.close();
    if (!change) return;
    await run(async () => {
      await request(change.path, change.body);
      await Promise.all([request('overview').then(showOverview), loadMembers(true)]);
      status('변경했습니다.');
    });
  };
  dialog.addEventListener('close', () => { pending = null; });

  async function run(task) {
    if (busy) return;
    busy = true;
    for (const button of document.querySelectorAll('.admin-main button')) button.disabled = true;
    try { await task(); }
    catch (error) { status(explain(error), true); }
    finally {
      busy = false;
      for (const button of document.querySelectorAll('.admin-main button')) button.disabled = false;
    }
  }
  function refresh() {
    return run(async () => {
      status('불러오는 중…');
      const user = await window.EverycollAccount.current().catch(() => null);
      if (!user?.admin) throw Object.assign(new Error('forbidden'), {code: user ? 'forbidden' : 'signed_out'});
      actor = user.id;
      if (!countryNames.size) {
        const options = await fetch('/api/briefing/options').then(response => response.json()).catch(() => null);
        for (const item of options?.countries ?? []) countryNames.set(item.code, item.name);
      }
      const [overview] = await Promise.all([request('overview'), loadMembers(true)]);
      showOverview(overview);
      status(when(new Date().toISOString()) + ' 기준');
    });
  }

  get('adminRefresh').onclick = refresh;
  get('memberMore').onclick = () => run(() => loadMembers(false));
  get('memberSearch').onsubmit = event => {
    event.preventDefault();
    term = get('memberTerm').value.trim();
    run(() => loadMembers(true));
  };
  window.addEventListener('everycoll-account-change', event => {
    if (event.detail.known && event.detail.user?.id !== actor && actor) location.reload();
  });
  refresh();
})();
