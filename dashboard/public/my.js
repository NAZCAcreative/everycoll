'use strict';

(() => {
  const get = id => document.getElementById(id);
  const account = window.EverycollAccount;
  const form = get('interestForm');
  const views = new Intl.NumberFormat('ko-KR', {notation: 'compact', maximumFractionDigits: 1});
  const limits = {countries: 3, topics: 5, terms: 10};
  const pickOrder = new Map();
  let countries = [], topics = [], saved = null, owner = null, active = null, loading = 0, busy = false;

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
  async function read(path) {
    const response = await fetch(path, {credentials: 'same-origin'});
    if (!response.ok) throw new Error('unavailable');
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
    choices(get('countryChoices'), countries.map(item => ({value: item.code, code: item.code, label: item.name})),
      'country', limits.countries, saved?.countries ?? []);
    choices(get('topicChoices'), topics.map(item => ({value: item.id, label: item.label})), 'topic', limits.topics, saved?.topics ?? []);
    get('termInput').value = (saved?.terms ?? []).join(', ');
    get('interestError').hidden = true;
    get('cancelInterests').hidden = !saved;
    form.hidden = false;
    get('editInterests').setAttribute('aria-expanded', 'true');
  }
  function closeForm() {
    form.hidden = true;
    get('editInterests').setAttribute('aria-expanded', 'false');
  }
  function formError(text) {
    get('interestError').textContent = text;
    get('interestError').hidden = false;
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
    busy = true;
    for (const button of form.querySelectorAll('button')) button.disabled = true;
    try {
      await account.memberRequest('interests', 'PUT', next, owner);
      saved = next;
      active = saved.countries[0];
      closeForm();
      showFeed();
    } catch (error) {
      formError(error.code === 'invalid_entry' ? '선택한 내용을 저장할 수 없습니다. 다시 확인해 주세요.' : '저장하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally {
      busy = false;
      for (const button of form.querySelectorAll('button')) button.disabled = false;
    }
  };
  get('editInterests').onclick = () => form.hidden ? openForm() : closeForm();
  get('cancelInterests').onclick = closeForm;

  // ----- 내 피드 -----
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

  async function topicCard(code, id, token) {
    const card = element('article', 'my-card'), head = element('div', 'my-card-head'), all = element('a', '', '전체 보기');
    all.href = '/studio?' + new URLSearchParams({view: 'topics', topic: id, list: 'verified', mode: 'archive', country: code, format: 'video'});
    head.append(element('h3', '', topicName(id)), all);
    const state = element('p', 'my-state', '불러오는 중…');
    card.append(head, state);
    read('/api/briefing/edition?' + new URLSearchParams({country: code, topic: id})).then(({chart}) => {
      if (token !== loading) return;
      if (chart?.archiveDate && !get('topicsDate').textContent) get('topicsDate').textContent = chart.archiveDate.replaceAll('-', '.') + ' 수집 기준';
      const words = (chart?.keywords ?? []).slice(0, 5);
      const ranked = words.map(word => chart.videos?.find(video => video.rank === word.bestRank));
      const videos = [...new Map([...ranked, ...(chart?.verifiedPreview ?? [])].filter(playable).map(video => [video.videoId, video])).values()].slice(0, 3);
      if (!words.length && !videos.length) {
        state.textContent = ({failed: '이 분야는 수집에 실패했습니다.', running: '이 분야를 수집하고 있습니다.',
          unsupported: '이 국가에서는 해당 차트를 제공하지 않습니다.'})[chart?.status] || '오늘은 이 분야의 기록이 없습니다.';
        return;
      }
      state.remove();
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
    }).catch(() => { if (token === loading) state.textContent = '불러오지 못했습니다.'; });
    return card;
  }
  async function termList(code, term, token) {
    const box = element('article', 'my-term'), head = element('div', 'my-term-head'), all = element('a', '', countryName(code) + ' 전체 순위');
    const total = element('p', 'my-note', '찾는 중…');
    all.href = '/studio?' + new URLSearchParams({country: code, format: 'all'});
    head.append(element('h3', '', term), total, all);
    box.append(head);
    read('/api/rankings/page?' + new URLSearchParams({country: code, q: term, pageSize: 20})).then(data => {
      if (token !== loading) return;
      if (data.archiveDate && !get('termsDate').textContent) get('termsDate').textContent = data.archiveDate.replaceAll('-', '.') + ' ' + countryName(code) + ' 순위 기준';
      const matches = (data.country?.videos ?? []).filter(playable), count = data.country?.pageInfo?.total ?? matches.length;
      total.textContent = count ? '영상 ' + count.toLocaleString('ko-KR') + '편' : '오늘 순위에는 없습니다.';
      if (!matches.length) return;
      const list = element('ol', 'my-videos');
      list.append(...matches.slice(0, 6).map(video => videoItem(video, [video.rank ? video.rank.toLocaleString('ko-KR') + '위' : '',
        video.views ? '조회수 ' + views.format(video.views) : ''].filter(Boolean).join(' · '))));
      box.append(list);
    }).catch(() => { if (token === loading) total.textContent = '불러오지 못했습니다.'; });
    return box;
  }
  async function showFeed() {
    const token = ++loading;
    get('mySummary').textContent = saved.countries.map(countryName).join(' · ') + ' / ' + saved.topics.map(topicName).join(' · ');
    get('editInterests').hidden = false;
    get('myFeed').hidden = false;
    get('countryTabs').hidden = saved.countries.length < 2;
    get('countryTabs').replaceChildren(...saved.countries.map(code => {
      const button = element('button');
      button.type = 'button';
      button.setAttribute('aria-pressed', String(code === active));
      button.append(flag(code), countryName(code));
      button.onclick = () => { if (active !== code) { active = code; showFeed(); } };
      return button;
    }));
    get('topicsDate').textContent = get('termsDate').textContent = '';
    get('topicCards').replaceChildren(...await Promise.all(saved.topics.map(id => topicCard(active, id, token))));
    get('termSection').hidden = !saved.terms.length;
    get('termLists').replaceChildren(...await Promise.all(saved.terms.map(term => termList(active, term, token))));
  }

  async function start() {
    try {
      const user = await account.current();
      if (!user) return;
      owner = user.id;
      const [options, stored] = await Promise.all([read('/api/briefing/options'), account.memberRequest('interests', 'GET', undefined, owner)]);
      countries = options.countries; topics = options.topics;
      const known = stored.interests;
      saved = known && Array.isArray(known.countries) && Array.isArray(known.topics) ? {
        countries: known.countries.filter(code => countries.some(item => item.code === code)),
        topics: known.topics.filter(id => topics.some(item => item.id === id)),
        terms: Array.isArray(known.terms) ? known.terms : []} : null;
      if (saved && (!saved.countries.length || !saved.topics.length)) saved = null;
      if (!saved) {
        get('mySummary').textContent = '관심 국가와 분야를 고르면 필요한 내용만 모아 보여드립니다.';
        return openForm();
      }
      active = saved.countries[0];
      showFeed();
    } catch {
      get('mySummary').textContent = '내 페이지를 불러오지 못했습니다. 잠시 후 새로고침해 주세요.';
    }
  }
  window.addEventListener('everycoll-account-change', event => {
    if (owner && event.detail.known && event.detail.user?.id !== owner) location.reload();
  });
  start();
})();
