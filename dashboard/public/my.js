'use strict';

(() => {
  const get = id => document.getElementById(id);
  const account = window.EverycollAccount;
  const form = get('interestForm');
  const complete = get('completeInterests');
  const completeLabel = complete.textContent;
  const views = new Intl.NumberFormat('ko-KR', {notation: 'compact', maximumFractionDigits: 1});
  const limits = {countries: 3, topics: 5, terms: 10};
  const pickOrder = new Map();
  let countries = [], topics = [], saved = null, owner = null, active = null, busy = false;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const countryName = code => countries.find(item => item.code === code)?.name ?? code;
  const topicName = id => topics.find(item => item.id === id)?.label ?? id;
  function flag(code) {
    const image = element('img');
    image.src = '/flags/' + code.toLowerCase() + '.png';
    image.alt = '';
    image.width = 20; image.height = 14;
    return image;
  }
  async function read(path, {signal} = {}) {
    const response = await fetch(path, {credentials: 'same-origin', signal});
    if (!response.ok) throw Object.assign(new Error('unavailable'), {status:response.status});
    return response.json();
  }

  // ----- 관심 설정 -----
  function choices(container, items, name, limit, selected) {
    // Picked items come first so the saved order, which decides what opens first, survives an edit.
    const order = [...selected, ...items.map(item => item.value).filter(value => !selected.includes(value))];
    container.replaceChildren(...order.map(value => {
      const item = items.find(entry => entry.value === value);
      const label = element('label'), input = element('input');
      input.type = 'checkbox'; input.name = name; input.value = value; input.checked = selected.includes(value);
      label.append(input, ...(item.code ? [flag(item.code)] : []), item.label);
      return label;
    }));
    const chosen = [...selected];
    pickOrder.set(container, chosen);
    const sync = event => {
      // Remember the order of picks; the first country is the one that opens first.
      if (event?.target.checked) chosen.push(event.target.value);
      else if (event) chosen.splice(chosen.indexOf(event.target.value), 1);
      const full = container.querySelectorAll(':checked').length >= limit;
      for (const input of container.querySelectorAll('input')) input.disabled = full && !input.checked;
    };
    container.onchange = sync;
    sync();
  }
  const picked = container => [...pickOrder.get(container)];
  function openForm() {
    get('interestIntro').hidden = true;
    get('editInterests').hidden = true;
    get('myFeed').hidden = true;
    get('saveConfirmation').hidden = true;
    choices(get('countryChoices'), countries.map(item => ({value: item.code, code: item.code, label: item.name})),
      'country', limits.countries, saved?.countries ?? []);
    choices(get('topicChoices'), topics.map(item => ({value: item.id, label: item.label})), 'topic', limits.topics, saved?.topics ?? []);
    get('termInput').value = (saved?.terms ?? []).join(', ');
    get('interestError').hidden = true;
    get('cancelInterests').textContent = saved ? '취소' : '이전';
    form.hidden = false;
    get('editInterests').setAttribute('aria-expanded', 'true');
    get('interestTitle').focus();
  }
  function closeForm() {
    form.hidden = true;
    get('editInterests').setAttribute('aria-expanded', 'false');
  }
  function formError(text) {
    get('interestError').textContent = text;
    get('interestError').hidden = false;
  }
  form.oninput = () => { get('interestError').hidden = true; };
  function saving(value) {
    busy = value;
    complete.textContent = value ? '저장 중…' : completeLabel;
    complete.setAttribute('aria-busy', String(value));
    for (const control of form.querySelectorAll('fieldset, button, #termInput')) control.disabled = value;
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const terms = [], seen = new Set();
    for (const term of get('termInput').value.split(',').map(value => value.trim()).filter(Boolean)) {
      if (!seen.has(term.toLowerCase())) { seen.add(term.toLowerCase()); terms.push(term); }
    }
    const next = {countries: picked(get('countryChoices')),
      topics: picked(get('topicChoices')), terms};
    if (!next.countries.length) return formError('국가를 하나 이상 골라 주세요.');
    if (!next.topics.length) return formError('분야를 하나 이상 골라 주세요.');
    if (terms.length > limits.terms) return formError('추적 키워드는 최대 10개까지 저장할 수 있습니다.');
    if (terms.some(term => term.length > 40 || !/[\p{L}\p{N}]/u.test(term))) return formError('키워드는 글자나 숫자를 포함해 40자 이내로 적어 주세요.');
    get('interestError').hidden = true;
    saving(true);
    try {
      await account.memberRequest('interests', 'PUT', next, owner);
    } catch (error) {
      formError(error.code === 'invalid_entry' ? '선택한 내용을 저장할 수 없습니다. 다시 확인해 주세요.' : '저장 결과를 확인하지 못했습니다. 선택한 내용으로 다시 시도해 주세요.');
      return;
    } finally {
      saving(false);
    }
    saved = next;
    active = saved.countries[0];
    closeForm();
    get('saveConfirmation').hidden = false;
    showFeed();
    get('myFeedStatus').focus();
  };
  get('startInterests').onclick = get('editInterests').onclick = openForm;
  get('cancelInterests').onclick = () => {
    closeForm();
    get('interestIntro').hidden = Boolean(saved);
    get('editInterests').hidden = get('myFeed').hidden = !saved;
    get(saved ? 'editInterests' : 'startInterests').focus();
  };

  // ----- 내 피드 -----
  let feedController;

  function videoItem(video, detail) {
    const item = element('li', 'my-video'), copy = element('div');
    const url = 'https://www.youtube.com/watch?v=' + encodeURIComponent(video.videoId);
    const thumb = element('a'), image = element('img'), title = element('strong'), link = element('a', '', video.title);
    thumb.href = link.href = url;
    thumb.target = link.target = '_blank';
    thumb.rel = link.rel = 'noopener noreferrer';
    thumb.tabIndex = -1;
    thumb.setAttribute('aria-hidden', 'true');
    image.loading = 'lazy'; image.alt = ''; image.width = 320; image.height = 180;
    image.src = video.thumbnail || 'https://i.ytimg.com/vi/' + encodeURIComponent(video.videoId) + '/mqdefault.jpg';
    image.onerror = () => { image.hidden = true; };
    thumb.append(image);
    title.append(link);
    copy.append(title, element('span', '', [video.channel, detail].filter(Boolean).join(' · ')), window.EverycollCandidates.button(video));
    item.append(thumb, copy);
    return item;
  }
  const playable = video => video && /^[A-Za-z0-9_-]{11}$/.test(video.videoId ?? '');

  // Discovery orders rising videos by hourly gain and only returns displayable observations in its cards.
  function firstObservation(report) {
    const enabled = new Set(countries.map(item => item.code));
    const clock = new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul', year:'numeric', month:'numeric', day:'numeric',
      hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
    for (const group of ['rising', 'pending']) {
      for (const video of report?.[group] ?? []) {
        if (!/^[\w-]{11}$/.test(video?.id ?? '') || !video.title?.trim() || !enabled.has(video.evidence?.market)) continue;
        const markets = [...new Set([video.evidence.market, ...(video.markets ?? [])])].filter(code => enabled.has(code));
        const list = markets.map(countryName).join(' · ') + ' 수집 목록에서 발견';
        if (group === 'rising') {
          const from = new Date(video.from), to = new Date(video.to);
          if (!video.from || !video.to || !(to > from) || !/^\d+$/.test(video.increase)) continue;
          const gain = BigInt(video.increase).toLocaleString('ko-KR');
          return {video, reason:'게시 후 경과 기간이 비슷한 영상 중 시간당 조회수 증가량이 상위 10%에 들어 골랐습니다.',
            detail:list + ' · 영상 전체 조회수 +' + gain + '회 · ' + clock.formatRange(from, to) + ' (한국시간)'};
        }
        const observed = new Date(video.at);
        if (!video.at || !Number.isFinite(observed.getTime())) continue;
        const count = /^\d+$/.test(video.views) ? ' · 영상 전체 조회수 ' + BigInt(video.views).toLocaleString('ko-KR') + '회' : '';
        return {video, reason:'최근 수집한 공개 영상입니다. 다음 관측이 쌓이면 조회수 증가량을 확인할 수 있습니다.',
          detail:list + count + ' · ' + clock.format(observed) + ' (한국시간) 관측'};
      }
    }
  }
  async function showFirstVideo() {
    const status = get('firstVideoReason');
    const signal = AbortSignal.timeout(20_000);
    try {
      const yesterday = new Date(Date.now() + 9 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
      for (const path of ['/api/discovery', '/api/discovery?date=' + yesterday]) {
        let report;
        try { report = await read(path, {signal}); }
        catch (error) { if (error.status === 404) continue; throw error; }
        const picked = firstObservation(report);
        if (picked) {
          const {video, reason, detail} = picked;
          get('firstVideoList').replaceChildren(videoItem({videoId:video.id, title:video.title}, detail));
          status.textContent = reason;
          return;
        }
      }
      status.textContent = '최근 이틀 동안 소개할 공개 영상이 없습니다.';
    } catch {
      status.textContent = '지금은 관측 영상을 불러오지 못했습니다. 관심 설정은 바로 시작할 수 있습니다.';
    }
  }

  async function topicCard(code, id, signal) {
    const card = element('article', 'my-card'), head = element('div', 'my-card-head'), all = element('a', '', '전체 보기');
    all.href = '/studio?' + new URLSearchParams({view: 'topics', topic: id, list: 'verified', mode: 'archive', country: code, format: 'video'});
    head.append(element('h3', '', topicName(id)), all);
    const state = element('p', 'my-state', '불러오는 중…');
    card.append(head, state);
    get('topicCards').append(card);
    try {
      const {chart} = await read('/api/briefing/edition?' + new URLSearchParams({country: code, topic: id}), {signal});
      signal.throwIfAborted();
      if (chart?.archiveDate && !get('topicsDate').textContent) get('topicsDate').textContent = chart.archiveDate.replaceAll('-', '.') + ' 수집 기준';
      const words = (chart?.keywords ?? []).slice(0, 5);
      const ranked = words.map(word => chart.videos?.find(video => video.rank === word.bestRank));
      const videos = [...new Map([...ranked, ...(chart?.verifiedPreview ?? [])].filter(playable).map(video => [video.videoId, video])).values()].slice(0, 3);
      if (!words.length && !videos.length) {
        state.textContent = ({failed: '이 분야는 수집에 실패했습니다.', running: '이 분야를 수집하고 있습니다.',
          classification_pending: '이 분야의 영상 분류를 확인하고 있습니다.',
          unsupported: '이 국가에서는 해당 차트를 제공하지 않습니다.'})[chart?.status] || '이 분야에 표시할 기록이 없습니다.';
        return chart?.status === 'failed' ? 'error' : 'empty';
      }
      if (words.length) {
        const list = element('ul', 'my-keywords');
        list.setAttribute('aria-label', topicName(id) + ' 상위 키워드');
        list.append(...words.map(word => element('li', '', word.term)));
        card.append(list);
      }
      if (videos.length) {
        const list = element('ol', 'my-videos');
        list.append(...videos.map(video => videoItem(video, video.views ? '조회수 ' + views.format(video.views) : '')));
        card.append(list);
      }
      state.remove();
      return 'ready';
    } catch {
      state.textContent = '이 분야를 불러오지 못했습니다.';
      return 'error';
    }
  }
  async function termList(code, term, signal) {
    const box = element('article', 'my-term'), head = element('div', 'my-term-head'), all = element('a', '', countryName(code) + ' 전체 순위');
    const total = element('p', 'my-note', '찾는 중…');
    all.href = '/studio?' + new URLSearchParams({country: code, format: 'all'});
    head.append(element('h3', '', term), total, all);
    box.append(head);
    get('termLists').append(box);
    try {
      const data = await read('/api/rankings/page?' + new URLSearchParams({country: code, q: term, pageSize: 20}), {signal});
      signal.throwIfAborted();
      if (data.archiveDate && !get('termsDate').textContent) get('termsDate').textContent = data.archiveDate.replaceAll('-', '.') + ' ' + countryName(code) + ' 순위 기준';
      const matches = (data.country?.videos ?? []).filter(playable), count = data.country?.pageInfo?.total ?? matches.length;
      total.textContent = count ? '영상 ' + count.toLocaleString('ko-KR') + '편' : '최근 수집 순위에 없습니다.';
      if (!matches.length) return 'empty';
      const list = element('ol', 'my-videos');
      list.append(...matches.slice(0, 6).map(video => videoItem(video, [video.rank ? video.rank.toLocaleString('ko-KR') + '위' : '',
        video.views ? '조회수 ' + views.format(video.views) : ''].filter(Boolean).join(' · '))));
      box.append(list);
      return 'ready';
    } catch {
      total.textContent = '키워드 순위를 불러오지 못했습니다.';
      return 'error';
    }
  }
  async function showFeed() {
    feedController?.abort();
    const request = new AbortController();
    feedController = request;
    const country = countryName(active);
    const reload = get('myReload'), status = get('myFeedStatus'), tabs = get('countryTabs');
    get('mySummary').textContent = saved.countries.map(countryName).join(' · ') + ' / ' + saved.topics.map(topicName).join(' · ');
    get('editInterests').hidden = false;
    get('myFeed').hidden = false;
    tabs.hidden = saved.countries.length < 2;
    const hadTabFocus = tabs.contains(document.activeElement);
    tabs.replaceChildren(...saved.countries.map(code => {
      const button = element('button');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(code === active));
      button.append(flag(code), countryName(code));
      button.onclick = () => { if (active !== code) { active = code; showFeed(); } };
      return button;
    }));
    if (hadTabFocus) tabs.querySelector('[aria-pressed="true"]').focus();
    reload.disabled = true;
    reload.setAttribute('aria-busy', 'true');
    reload.textContent = '불러오는 중…';
    status.dataset.state = 'loading';
    status.textContent = country + ' 피드를 불러오는 중입니다.';
    get('topicsDate').textContent = get('termsDate').textContent = '';
    get('topicCards').replaceChildren();
    get('termLists').replaceChildren();
    get('termSection').hidden = !saved.terms.length;
    const deadline = setTimeout(() => request.abort(), 45_000);
    try {
      const results = await Promise.all([
        ...saved.topics.map(id => topicCard(active, id, request.signal)),
        ...saved.terms.map(term => termList(active, term, request.signal))
      ]);
      if (feedController !== request) return;
      const failures = results.filter(result => result === 'error').length;
      reload.textContent = failures ? '다시 시도' : '다시 불러오기';
      if (failures > 0 && failures === results.length) {
        status.dataset.state = 'error';
        status.textContent = country + ' 피드를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.';
      } else if (failures) {
        status.dataset.state = 'partial';
        status.textContent = country + ' 피드에서 목록 ' + results.length + '개 중 ' + failures + '개를 불러오지 못했습니다.';
      } else if (results.includes('ready')) {
        status.dataset.state = 'ready';
        status.textContent = country + ' 피드를 모두 불러왔습니다.';
      } else {
        status.dataset.state = 'empty';
        status.textContent = country + ' 피드에 아직 표시할 키워드나 영상이 없습니다.';
      }
    } finally {
      clearTimeout(deadline);
      if (feedController === request) {
        reload.disabled = false;
        reload.setAttribute('aria-busy', 'false');
      }
    }
  }
  get('myReload').onclick = showFeed;

  async function start() {
    get('retryMyPage').hidden = true;
    get('mySummary').textContent = '관심 설정을 확인하는 중…';
    try {
      const user = await account.current();
      if (!user) return;
      owner = user.id;
      const [options, stored] = await Promise.all([read('/api/briefing/options', {signal: AbortSignal.timeout(45_000)}),
        account.memberRequest('interests', 'GET', undefined, owner)]);
      countries = options.countries; topics = options.topics;
      const known = stored.interests;
      saved = known && Array.isArray(known.countries) && Array.isArray(known.topics) ? {
        countries: known.countries.filter(code => countries.some(item => item.code === code)),
        topics: known.topics.filter(id => topics.some(item => item.id === id)),
        terms: Array.isArray(known.terms) ? known.terms : []} : null;
      if (saved && (!saved.countries.length || !saved.topics.length)) saved = null;
      if (!saved) {
        get('mySummary').textContent = '';
        get('interestIntro').hidden = false;
        showFirstVideo();
        return;
      }
      active = saved.countries[0];
      showFeed();
    } catch {
      get('mySummary').textContent = '관심 설정을 불러오지 못했습니다. 다시 시도해 주세요.';
      get('retryMyPage').hidden = false;
    }
  }
  window.addEventListener('everycoll-account-change', event => {
    if (owner && event.detail.known && event.detail.user?.id !== owner) location.reload();
  });
  get('retryMyPage').onclick = start;
  start();
})();
