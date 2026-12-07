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
    busy: '이미 요청한 재실행이 진행 중입니다.',
    invalid_request: '입력한 내용을 확인해 주세요. 공지를 표시하려면 내용이 있어야 합니다.',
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

  // Statistics and system figures are read when their tab is first opened.
  const extra = {stats: {loaded: false, show: showStats}, system: {loaded: false, show: showSystem}};
  let openName = 'overview';
  async function loadExtra(name, force) {
    const part = extra[name];
    if (!part || !actor || (part.loaded && !force)) return;
    part.loaded = true;
    try { part.show(await request(name)); }
    catch (error) { part.loaded = false; status(explain(error), true); }
  }
  const shortDay = value => value.slice(5).replace('-', '.');
  const percent = (part, whole) => whole > 0 ? (part / whole * 100).toFixed(1) + '%' : '—';
  function size(bytes) {
    const value = Number(bytes) || 0;
    return value >= 1024 ** 3 ? (value / 1024 ** 3).toFixed(2) + ' GB' : value >= 1024 ** 2 ? (value / 1024 ** 2).toFixed(1) + ' MB'
      : count.format(Math.round(value / 1024)) + ' KB';
  }
  // Every day of the last thirty, with zero where nothing was recorded.
  function daily(today, list) {
    const known = new Map((list ?? []).map(item => [item.day, Number(item.count)]));
    return Array.from({length: 30}, (_, index) => {
      const day = new Date(Date.parse(today + 'T00:00:00Z') - (29 - index) * 86_400_000).toISOString().slice(0, 10);
      return {day, value: known.get(day) ?? 0};
    });
  }
  function bars(chart, read, points, top, describe, summary) {
    const box = get(chart), line = get(read);
    box.replaceChildren(...points.map(point => {
      const bar = element('span');
      bar.style.setProperty('--h', (top > 0 ? point.value / top * 100 : 0).toFixed(1) + '%');
      bar.tabIndex = 0;
      bar.title = describe(point);
      bar.onmouseenter = bar.onfocus = () => { line.textContent = describe(point); };
      bar.onmouseleave = bar.onblur = () => { line.textContent = summary; };
      return bar;
    }));
    box.setAttribute('aria-label', summary);
    line.textContent = summary;
  }
  function ranks(id, items, label) {
    const top = Math.max(1, ...items.map(item => item.count));
    const list = get(id);
    if (!items.length) return list.replaceChildren(element('li', '아직 고른 회원이 없습니다.', 'empty'));
    list.replaceChildren(...items.slice(0, 10).map(item => {
      const line = element('li'), bar = element('span', undefined, 'admin-rank-bar');
      bar.style.setProperty('--w', (item.count / top * 100).toFixed(1) + '%');
      line.append(element('span', label(item)), bar, element('span', number(item.count) + '명', 'num'));
      return line;
    }));
  }
  function showForecastStats(forecast, method) {
    const days = (forecast.days ?? []).filter(item => item.method === method);
    const places = (forecast.countries ?? []).filter(item => item.method === method);
    const sum = key => days.reduce((total, item) => total + Number(item[key]), 0);
    const ratio = (part, whole) => number(part) + ' / ' + number(whole);
    tiles(get('forecastTiles'), [
      ['예측 적중률', percent(sum('hits'), sum('size')), ratio(sum('hits'), sum('size')) + '개'],
      ['전날 순위 유지', percent(sum('baselineHits'), sum('baselineSize')), ratio(sum('baselineHits'), sum('baselineSize')) + '개'],
      ['새 진입 포착률', percent(sum('newHits'), sum('newTotal')), '실제 새 진입 ' + number(sum('newTotal')) + '개 중 ' + number(sum('newHits')) + '개'],
      ['측정한 날', number(days.length) + '일', days.length ? shortDay(days[0].day) + ' – ' + shortDay(days.at(-1).day) : undefined]
    ]);
    bars('forecastChart', 'forecastRead', days.map(item => ({...item, value: item.size ? item.hits / item.size * 100 : 0})), 100,
      point => shortDay(point.day) + ' · 적중률 ' + percent(point.hits, point.size) + ' (' + number(point.hits) + '/' + number(point.size) + ')',
      days.length ? '세로축 0–100% · 막대에 올리면 그날 적중률이 보입니다.' : '아직 결과가 확인된 예측이 없습니다.');
    if (!places.length) emptyRow(get('forecastRows'), 6, '선택한 유형에 채점된 기록이 없습니다.');
    else get('forecastRows').replaceChildren(...places.map(item => row([[item.name + ' (' + item.code + ')'], [number(item.days), 'num'],
      [ratio(item.hits, item.size), 'num'], [ratio(item.baselineHits, item.baselineSize), 'num'],
      [ratio(item.newHits, item.newTotal), 'num'], [ratio(item.hits50, item.size), 'num']])));
  }
  function showStats(data) {
    for (const [key, list, unit] of [['signup', data.signups, '명 가입'], ['login', data.logins, '명 로그인']]) {
      const points = daily(data.today, list), total = points.reduce((sum, point) => sum + point.value, 0);
      get(key + 'Total').textContent = '합계 ' + number(total) + '명';
      bars(key + 'Chart', key + 'Read', points, Math.max(1, ...points.map(point => point.value)),
        point => shortDay(point.day) + ' · ' + number(point.value) + unit,
        shortDay(points[0].day) + ' – ' + shortDay(points.at(-1).day) + ' · 막대에 올리면 그날 수치가 보입니다.');
    }
    const method = get('forecastMethod');
    method.onchange = () => showForecastStats(data.forecast ?? {}, method.value);
    method.onchange();
    const activity = data.activity;
    get('menuNote').textContent = activity ? '최근 30일 · 한국 시간' : '메뉴 사용 기록을 불러오지 못했습니다.';
    const clicks = (activity?.days ?? []).map(item => ({day: item.day, value: Number(item.clicks), members: Number(item.members)}));
    get('clickTotal').textContent = '합계 ' + number(clicks.reduce((sum, point) => sum + point.value, 0)) + '회';
    if (clicks.length) bars('clickChart', 'clickRead', clicks, Math.max(1, ...clicks.map(point => point.value)),
      point => shortDay(point.day) + ' · ' + number(point.value) + '회 · 회원 ' + number(point.members) + '명',
      shortDay(clicks[0].day) + ' – ' + shortDay(clicks.at(-1).day) + ' · 막대에 올리면 그날 수치가 보입니다.');
    else get('clickChart').replaceChildren();
    const menus = (activity?.menus ?? []).map(item => ({...item, count: Number(item.clicks)}));
    const most = Math.max(1, ...menus.map(item => item.count));
    get('menuRanks').replaceChildren(...(menus.length ? menus.map(item => {
      const line = element('li'), bar = element('span', undefined, 'admin-rank-bar');
      bar.style.setProperty('--w', (item.count / most * 100).toFixed(1) + '%');
      line.append(element('span', menuName(item.menu)), bar, element('span', number(item.count) + '회 · ' + number(item.members) + '명', 'num'));
      return line;
    }) : [element('li', '아직 기록된 클릭이 없습니다.', 'empty')]));
    const interests = data.interests ?? {};
    get('interestNote').textContent = '관심사를 설정한 회원 ' + number(interests.members ?? 0) + '명';
    ranks('interestCountries', interests.countries ?? [], item => item.name);
    ranks('interestTopics', interests.topics ?? [], item => item.name);
    ranks('interestTerms', interests.terms ?? [], item => item.term);
    const saved = data.candidates ?? [];
    if (!saved.length) emptyRow(get('savedRows'), 2, '아직 담긴 영상이 없습니다.');
    else get('savedRows').replaceChildren(...saved.map(item => {
      const link = element('a', item.title || item.videoId);
      link.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(item.videoId);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      return row([[link, 'wrap'], [number(item.count) + '명', 'num']]);
    }));
  }
  function meter(id, used, limit, text, detail) {
    const share = limit > 0 ? used / limit : 0;
    const box = get(id), track = element('div', undefined, 'admin-meter-track'), fill = element('span');
    fill.style.setProperty('--w', Math.min(100, share * 100).toFixed(1) + '%');
    track.append(fill);
    box.className = 'admin-meter' + (share >= .9 ? ' bad' : share >= .7 ? ' warn' : '');
    const head = element('p');
    head.append(element('strong', text), state(share >= .9 ? '한도에 가깝습니다' : share >= .7 ? '여유가 줄고 있습니다' : '여유 있음',
      share >= .9 ? 'bad' : share >= .7 ? 'warn' : 'good'));
    box.replaceChildren(head, track, element('small', detail));
  }
  const eventNames = {country_pause: '국가 수집 중지', country_resume: '국가 수집 재개', member_block: '회원 차단', member_unblock: '차단 해제',
    member_sign_out: '강제 로그아웃', notice_on: '공지 표시', notice_off: '공지 숨김', collection_retry: '실패한 수집 재실행 요청'};
  function showSystem(data) {
    const database = data.database ?? {}, quota = data.quota ?? {};
    meter('databaseMeter', database.bytes, database.limitBytes, size(database.bytes) + ' / ' + size(database.limitBytes),
      '사용률 ' + percent(database.bytes, database.limitBytes) + ' · 남은 공간 ' + size(Math.max(0, database.limitBytes - database.bytes)));
    get('tableRows').replaceChildren(...(database.tables ?? []).map(item => {
      const name = element('span', item.name, 'admin-id');
      return row([[name], [size(item.bytes), 'num'], [number(item.rows), 'num']]);
    }));
    const places = database.countries ?? [];
    if (!places.length) emptyRow(get('countrySizeRows'), 3, '저장된 수집 기록이 없습니다.');
    else get('countrySizeRows').replaceChildren(...places.map(item => row([[item.name + ' (' + item.code + ')'], [size(item.bytes), 'num'], [number(item.runs), 'num']])));
    const days = quota.days ?? [], today = days.find(item => item.day === quota.day) ?? {units: 0};
    meter('quotaMeter', today.units, quota.limit, '오늘 ' + number(today.units) + ' / ' + number(quota.limit) + ' 단위',
      '사용률 ' + percent(today.units, quota.limit) + ' · 할당량은 태평양 시간 자정(한국 시간 오후 5시)에 초기화됩니다.');
    if (!days.length) emptyRow(get('quotaRows'), 5, '최근 7일 호출 기록이 없습니다.');
    else get('quotaRows').replaceChildren(...days.map(item => row([[item.day], [number(item.units), 'num'],
      [percent(item.units, quota.limit), 'num'], [number(item.calls), 'num'], [number(item.searches), 'num']])));
    const events = data.events ?? [];
    if (!events.length) emptyRow(get('eventRows'), 4, '아직 기록된 활동이 없습니다.');
    else get('eventRows').replaceChildren(...events.map(item => row([[when(item.at)], [item.actor], [eventNames[item.action] ?? item.action],
      [item.detail?.message || (/^[A-Z]{2}$/.test(item.target ?? '') ? country(item.target) : item.target) || '—', 'wrap']])));
  }
  function showNotice(notice) {
    get('noticeEnabled').checked = notice?.enabled === true;
    get('noticeLevel').value = notice?.level ?? 'info';
    get('noticeMessage').value = notice?.message ?? '';
    get('noticeState').textContent = notice?.enabled ? '지금 표시 중 · ' + when(notice.updatedAt) + ' 변경' : '지금은 표시하지 않습니다.';
  }
  function showRetry(retry, failures) {
    const button = get('retryButton'), waiting = ['pending', 'started'].includes(retry?.status);
    button.dataset.locked = String(waiting);
    button.disabled = waiting;
    const result = retry?.result ?? {};
    get('retryNote').textContent = !retry ? (failures ? '수집 서버가 오늘 일정에서 실패한 수집만 다시 실행합니다.' : '실패한 수집이 없으면 다시 실행할 것이 없습니다.')
      : retry.status === 'pending' ? when(retry.requestedAt) + ' 요청함 · 수집 서버가 10분 안에 시작합니다.'
      : retry.status === 'started' ? when(retry.startedAt) + ' 재실행을 시작했습니다.'
      : result.expired ? '마지막 요청을 수집 서버가 가져가지 않아 만료되었습니다. 수집 서버 업데이트를 확인하세요.'
      : when(retry.finishedAt) + ' 재실행 완료 · 성공 ' + number(result.succeeded ?? 0) + ' · 실패 ' + number(result.failed ?? 0) +
        ' · 이미 완료 ' + number(result.skipped ?? 0);
  }

  // Each area is managed in its own tab; the address keeps the open one.
  const tabs = [...document.querySelectorAll('.admin-tabs [role=tab]')];
  function openTab(name, focus) {
    const chosen = tabs.find(tab => tab.dataset.tab === name) ?? tabs[0];
    for (const tab of tabs) {
      const on = tab === chosen;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      get(tab.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) chosen.focus();
    const hash = chosen === tabs[0] ? '' : '#' + chosen.dataset.tab;
    if (location.hash !== hash) history.replaceState(null, '', location.pathname + location.search + hash);
    openName = chosen.dataset.tab;
    loadExtra(openName);
  }
  for (const [index, tab] of tabs.entries()) {
    tab.onclick = () => openTab(tab.dataset.tab);
    tab.onkeydown = event => {
      const step = {ArrowRight: 1, ArrowLeft: -1}[event.key];
      const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : step && tabs[(index + step + tabs.length) % tabs.length];
      if (!next) return;
      event.preventDefault();
      openTab(next.dataset.tab, true);
    };
  }
  window.addEventListener('hashchange', () => openTab(location.hash.slice(1)));
  openTab(location.hash.slice(1));
  function tabCount(name, value, kind) {
    const mark = document.querySelector('[data-count="' + name + '"]');
    mark.hidden = !value;
    mark.textContent = value ? number(value) : '';
    mark.className = 'admin-tab-count' + (kind ? ' ' + kind : '');
  }

  // The overview opens with what needs a decision, each item leading to the tab that settles it.
  function showAttention(data) {
    const review = data.collection?.review?.countries ?? [], failures = data.failures ?? [];
    const paused = (data.countries ?? []).filter(item => !item.enabled);
    const short = review.filter(item => item.shortfall > 0 || item.incompleteRuns > 0);
    const items = [];
    if (failures.length) items.push(['bad', '최근 3일 수집 실패 ' + number(failures.length) + '건', '수집 탭에서 오류 내용을 확인하세요.', 'collection']);
    if (short.length) items.push(['warn', '목표에 못 미친 국가 ' + number(short.length) + '곳', short.map(item => country(item.code)).join(', '), 'collection']);
    if (paused.length) items.push(['', '수집을 중지한 국가 ' + number(paused.length) + '곳', paused.map(item => item.name).join(', '), 'collection']);
    if (data.blocked > 0) items.push(['', '차단된 회원 ' + number(data.blocked) + '명', '회원 탭에서 차단을 해제할 수 있습니다.', 'members']);
    if (!items.length) items.push(['good', '지금 확인할 일이 없습니다.', '수집과 회원 상태가 모두 정상입니다.']);
    get('attentionList').replaceChildren(...items.map(([kind, title, detail, tab]) => {
      const line = element('li'), copy = element('div');
      copy.append(state(title, kind), element('small', detail));
      line.append(copy);
      if (tab) {
        const button = element('button', '열기', 'admin-button');
        button.type = 'button';
        button.onclick = () => { openTab(tab); get('panel-' + tab).focus(); };
        line.append(button);
      }
      return line;
    }));
    tabCount('collection', failures.length || short.length, failures.length ? 'bad' : 'warn');
    tabCount('members', data.members);
  }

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
    showAttention(data);
    showNotice(data.notice);
    showRetry(data.retry, (data.failures ?? []).length);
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

  // The menus as they are named on the pages.
  const menuNames = {'nav-videos': '주 메뉴 · 동영상', 'nav-keywords': '주 메뉴 · 키워드', 'nav-briefing': '주 메뉴 · 브리핑', 'nav-my': '주 메뉴 · 내 페이지',
    'nav-candidates': '주 메뉴 · 후보함', 'nav-admin': '주 메뉴 · 관리자', 'nav-account': '내 계정', 'nav-subscribe': '구독하기',
    'open-studio': '차트 화면 열기', 'open-briefing': '브리핑 열기', 'open-my': '내 페이지 열기', 'open-admin': '관리자 열기',
    'studio-videos': '영상 순위', 'studio-topics': '분야별 영상', 'studio-cases': '채널별 제작 사례',
    'studio-keywords-recommended': '추천 키워드', 'studio-keywords-collected': '수집 키워드', 'studio-keywords-topics': '분야별 키워드',
    'brief-discovery': '브리핑 · 급상승 영상', 'brief-forecast': '브리핑 · 키워드 예측', 'brief-preview': '브리핑 · 분야별 키워드',
    'admin-overview': '관리자 · 개요', 'admin-collection': '관리자 · 수집', 'admin-members': '관리자 · 회원', 'admin-stats': '관리자 · 통계', 'admin-system': '관리자 · 시스템'};
  const menuName = id => menuNames[id] ?? id;
  function memberRow(member) {
    const name = element('span', member.username);
    // The Google address appears after the member's next sign-in.
    name.append(element('span', member.email || 'Google 계정은 다음 로그인 때 표시', 'admin-mail' + (member.email ? '' : ' none')), element('span', member.id, 'admin-id'));
    const used = element('span', number(member.clicks ?? 0) + '회');
    const top = (member.menus ?? []).slice(0, 3).map(item => menuName(item.menu) + ' ' + number(item.clicks)).join(' · ');
    if (top) used.append(element('span', top, 'admin-id'));
    used.title = (member.menus ?? []).map(item => menuName(item.menu) + ' ' + number(item.clicks) + '회').join('\n');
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
    return row([[name], [when(member.createdAt, day)], [when(member.lastLogin)], [member.lastClickAt ? when(member.lastClickAt) : '—'], [used], [number(member.sessions), 'num'],
      [number(member.candidates), 'num'], [member.briefingCountry ? country(member.briefingCountry) : '—'], [mark], [actions]]);
  }
  async function loadMembers(reset) {
    if (reset) loaded = 0;
    const data = await request('members?' + new URLSearchParams({search: term, offset: loaded}));
    const rows = data.members.map(memberRow);
    if (reset) get('memberRows').replaceChildren(...rows);
    else get('memberRows').append(...rows);
    loaded += data.members.length;
    if (!loaded) emptyRow(get('memberRows'), 10, term ? '검색 결과가 없습니다.' : '회원이 없습니다.');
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
      extra.system.loaded = false;
      await loadExtra(openName);
      status('변경했습니다.');
    });
  };
  dialog.addEventListener('close', () => { pending = null; });

  async function run(task) {
    if (busy) return;
    busy = true;
    for (const button of document.querySelectorAll('.admin-main button:not([role=tab])')) button.disabled = true;
    try { await task(); }
    catch (error) { status(explain(error), true); }
    finally {
      busy = false;
      for (const button of document.querySelectorAll('.admin-main button:not([role=tab])')) button.disabled = button.dataset.locked === 'true';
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
      for (const part of Object.values(extra)) part.loaded = false;
      await loadExtra(openName);
      status(when(new Date().toISOString()) + ' 기준');
    });
  }

  get('adminRefresh').onclick = refresh;
  get('retryButton').onclick = () => confirmAction('retry', {}, '실패한 수집 다시 실행',
    '수집 서버가 오늘 일정에서 실패한 수집을 다시 실행합니다. 이미 성공한 수집은 건드리지 않습니다.', '다시 실행');
  get('noticeForm').onsubmit = event => {
    event.preventDefault();
    const enabled = get('noticeEnabled').checked;
    confirmAction('notice', {enabled, level: get('noticeLevel').value, message: get('noticeMessage').value},
      enabled ? '공지 표시' : '공지 숨김', enabled ? '모든 회원 페이지 맨 위에 이 공지를 표시합니다.' : '공지를 더 이상 표시하지 않습니다.', '저장');
  };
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
