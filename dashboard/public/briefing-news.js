'use strict';

// The day's briefing: what is rising fastest, what multiplied, where, and what people are searching for.
(() => {
  const get = id => document.getElementById(id);
  if (!get('newsTitle')) return;
  const full = new Intl.NumberFormat('ko-KR');
  const short = new Intl.NumberFormat('ko-KR', {notation: 'compact', maximumFractionDigits: 1});
  const clock = new Intl.DateTimeFormat('ko-KR', {timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
  const routes = {country_chart: '국가 차트', category_chart: '분야 차트', topic_search: '분야 검색', channel_upload: '현지 채널 업로드',
    trend_search: '현지 급상승 검색어', exploration: '새 채널 탐색'};
  const names = new Map();
  let pending, countriesReady;

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const kstDay = offset => new Date(Date.now() + 9 * 3_600_000 - offset * 86_400_000).toISOString().slice(0, 10);
  const place = code => names.get(code) ?? code;
  const valid = video => /^[\w-]{11}$/.test(video?.id ?? '');
  const watch = video => 'https://www.youtube.com/watch?v=' + encodeURIComponent(video.id);
  function link(video, className) {
    const anchor = make('a', className, video.title);
    anchor.href = watch(video);
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    return anchor;
  }
  function ratio(video) {
    const before = Number(video.before), after = Number(video.after);
    return before > 0 && after > before ? after / before : null;
  }
  const times = value => value >= 10 ? Math.round(value) + '배' : value.toFixed(1) + '배';
  function span(video) {
    const minutes = Math.round((Date.parse(video.to) - Date.parse(video.from)) / 60_000);
    return minutes >= 60 ? Math.floor(minutes / 60) + '시간' + (minutes % 60 ? ' ' + minutes % 60 + '분' : '') : minutes + '분';
  }
  function origin(video) {
    const proof = video.evidence;
    if (!proof) return '';
    const term = ['trend_search', 'exploration'].includes(proof.route) ? ' ‘' + proof.detail + '’' : '';
    return place(proof.market) + ' ' + (routes[proof.route] ?? '') + term;
  }
  function save(video) { return window.EverycollCandidates?.button(video) ?? ''; }

  // Only countries still collected are named; a video seen only in a paused country is left out.
  function served(report) {
    const trim = list => (list ?? []).filter(valid).map(video => ({...video,
      evidence: names.has(video.evidence?.market) ? video.evidence : null,
      markets: (video.markets ?? []).filter(code => names.has(code))
    })).filter(video => video.evidence || video.markets.length);
    return {...report, rising: trim(report.rising), surges: trim(report.surges), pending: trim(report.pending),
      shared: trim(report.shared).filter(video => video.markets.length >= 2),
      events: (report.events ?? []).filter(event => names.has(event.market)),
      risingByMarket: Object.fromEntries(Object.entries(report.risingByMarket ?? {}).filter(([code]) => names.has(code)))};
  }

  function figures(report) {
    const entries = [['관측한 영상', report.uniqueVideos, '편'], ['처음 발견', report.firstSeen, '편'],
      ['다시 관측', report.reobserved, '편'], ['급상승', report.risingCount, '편']];
    get('newsFigures').replaceChildren(...entries.map(([label, value, unit]) => {
      const tile = make('div'), figure = make('dd', '', value == null ? '—' : full.format(value));
      if (value != null) figure.append(make('small', '', unit));
      tile.append(make('dt', '', label), figure);
      return tile;
    }));
    get('newsFigures').hidden = false;
  }

  function lead(video) {
    const card = get('newsLead');
    const image = make('img');
    image.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(video.id) + '/hqdefault.jpg';
    image.alt = '';
    image.loading = 'lazy';
    image.width = 480;
    image.height = 360;
    const picture = make('a', 'news-lead-image');
    picture.href = watch(video);
    picture.target = '_blank';
    picture.rel = 'noopener noreferrer';
    picture.setAttribute('aria-hidden', 'true');
    picture.tabIndex = -1;
    picture.append(image);
    const copy = make('div', 'news-lead-copy');
    const title = make('h3');
    title.id = 'newsLeadTitle';
    title.append(link(video));
    const gain = make('p', 'news-lead-gain', '+' + full.format(video.increase));
    gain.append(make('small', '', '회 · 영상 전체 · ' + span(video) + ' 동안'));
    const facts = make('dl', 'news-lead-facts');
    const fact = (label, value) => { const row = make('div'); row.append(make('dt', '', label), make('dd', '', value)); facts.append(row); };
    const multiple = ratio(video);
    fact('영상 전체 누적 조회수', short.format(video.before) + ' → ' + short.format(video.after) + (multiple ? ' (' + times(multiple) + ')' : ''));
    if (video.hourly) fact('시간당', '+' + short.format(video.hourly) + '회');
    fact('관측', clock.format(new Date(video.from)) + '–' + clock.format(new Date(video.to)) + ' KST');
    if (origin(video)) fact('발견 경로', origin(video));
    copy.append(make('p', 'news-label', '가장 빠르게 뜨는 영상'), title, gain, facts, save(video));
    card.replaceChildren(picture, copy);
  }

  function row(video, rank, detail) {
    const item = make('li');
    const copy = make('div');
    copy.append(link(video), make('small', '', detail));
    item.append(make('b', '', String(rank).padStart(2, '0')), copy, save(video));
    return item;
  }
  function risingDetail(video) {
    const multiple = ratio(video);
    return ['영상 전체 +' + full.format(video.increase) + '회', span(video), multiple && multiple >= 1.2 ? times(multiple) : '', origin(video)]
      .filter(Boolean).join(' · ');
  }

  function show(report, fallback) {
    const day = report.day, rising = report.rising;
    get('newsDate').value = day;
    get('newsDay').textContent = day.replaceAll('-', '.') + ' 브리핑';
    figures(report);
    const places = Object.entries(report.risingByMarket).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const top = places[0];
    get('newsTitle').textContent = report.risingCount > 0
      ? '급상승 영상 ' + full.format(report.risingCount) + '편 관측'
      : report.pending.length ? '급상승을 가릴 관측이 쌓이는 중입니다.' : '아직 급상승 기준을 넘은 영상이 없습니다.';
    get('newsNote').textContent = [fallback ? '오늘 표시할 급상승 영상이 없어 ' + day + '의 관측을 보여드립니다.' : '',
      rising.length ? '3시간 이상 간격으로 영상 전체 누적 조회수가 1,000회 이상 늘었고, 게시 후 경과 기간이 비슷한 영상 중 시간당 증가량이 상위 10%인 영상입니다.' :
        report.risingCount > 0 ? '이 날짜의 집계는 남아 있으나 표시할 급상승 원본이 없습니다.' :
        report.pending.length ? '공개 상태와 조회수를 확인한 후보입니다. 3시간 이상 간격의 관측이 쌓이면 증가량을 비교합니다.' :
        '공개용으로 두 번 이상 관측해 급상승 기준을 충족한 영상이 생기면 표시합니다.',
      report.updatedAt ? '마지막 관측 ' + clock.format(new Date(report.updatedAt)) + ' KST.' : ''].filter(Boolean).join(' ');

    const list = rising.length ? rising.slice(1, 10) : report.pending.slice(0, 6);
    get('newsTop').hidden = !rising.length && !list.length;
    get('newsLead').hidden = !rising.length;
    get('newsTop').classList.toggle('news-top-plain', !rising.length);
    if (rising.length) lead(rising[0]);
    get('newsRisingTitle').textContent = rising.length ? '급상승 영상' : '재관측 중인 영상';
    get('newsRising').replaceChildren(...list.map((video, index) => rising.length ? row(video, index + 2, risingDetail(video)) :
      row(video, index + 1, clock.format(new Date(video.at)) + ' KST 관측 · 조회수 ' + full.format(video.views) + (origin(video) ? ' · ' + origin(video) : ''))));

    get('newsSurges').hidden = !report.surges.length;
    get('newsSurgeList').replaceChildren(...report.surges.map(video => {
      const item = make('li'), copy = make('div');
      copy.append(link(video), make('small', '', short.format(video.before) + ' → ' + short.format(video.after) + ' · ' + span(video) +
        (origin(video) ? ' · ' + origin(video) : '')));
      item.append(make('strong', '', times(ratio(video) ?? 1)), copy, save(video));
      return item;
    }));

    get('newsPlaces').hidden = !places.length;
    const most = top?.[1] ?? 1;
    get('newsPlaceList').replaceChildren(...places.map(([code, total]) => {
      const item = make('li'), bar = make('span', 'news-bar');
      bar.style.setProperty('--share', (total / most * 100).toFixed(1) + '%');
      item.append(make('span', 'news-place', place(code)), bar, make('span', 'news-count', full.format(total) + '편'));
      return item;
    }));

    get('newsShared').hidden = !report.shared.length;
    get('newsSharedList').replaceChildren(...report.shared.map((video, index) =>
      row(video, index + 1, video.markets.map(place).join('·') + ' 수집 목록에서 발견 · 영상 전체 +' + full.format(video.increase) +
        '회 · ' + clock.format(new Date(video.from)) + '–' + clock.format(new Date(video.to)) + ' KST (' + span(video) + ')')));

    get('newsEvents').hidden = !report.events.length;
    get('newsEventList').replaceChildren(...report.events.map(event => {
      const item = make('li');
      item.append(make('strong', '', event.detail), make('small', '', place(event.market) + ' · ' + full.format(event.creators) + '개 채널'));
      const videos = make('ul');
      for (const video of (event.videos ?? []).filter(valid).slice(0, 3)) {
        const entry = make('li');
        entry.append(link(video), save(video));
        videos.append(entry);
      }
      item.append(videos);
      return item;
    }));
  }

  async function read(day, signal) {
    const [response] = await Promise.all([
      fetch('/api/discovery' + (day ? '?date=' + encodeURIComponent(day) : ''), {signal}), countriesReady,
    ]);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('unavailable');
    return served(await response.json());
  }
  async function load(day) {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    for (const id of ['newsFigures', 'newsTop', 'newsSurges', 'newsPlaces', 'newsShared', 'newsEvents']) get(id).hidden = true;
    // The whole briefing appears at once; until then its place holds a sketch of it.
    get('discovery').setAttribute('aria-busy', 'true');
    get('newsTitle').textContent = '오늘의 급상승 영상을 모으는 중…';
    get('newsDay').textContent = (day || kstDay(0)).replaceAll('-', '.') + ' 브리핑';
    get('newsNote').textContent = '';
    try {
      let report = await read(day, request.signal), fallback = false;
      // Early in the day nothing has been observed twice yet; the latest day with a rise is the news.
      if (!day && report && !report.rising.length) {
        const earlier = await read(kstDay(1), request.signal).catch(() => null);
        if (earlier?.rising.length) { report = earlier; fallback = true; }
      }
      if (request !== pending) return;
      if (!report) {
        get('newsTitle').textContent = '이 날짜에 보관된 관측 기록이 없습니다.';
        get('newsNote').textContent = '';
        return;
      }
      show(report, fallback);
    } catch {
      if (!request.signal.aborted) {
        get('newsTitle').textContent = '브리핑을 불러오지 못했습니다.';
        get('newsNote').textContent = '잠시 후 다시 시도해 주세요.';
      }
    } finally {
      if (request === pending) get('discovery').setAttribute('aria-busy', 'false');
    }
  }

  get('newsDate').max = kstDay(0);
  get('newsDate').onchange = () => load(get('newsDate').value);
  onBriefingTabOpen('discovery', () => {
    countriesReady = readBriefingOptions().then(options => {
      for (const item of options.countries ?? []) names.set(item.code, item.name);
    }).catch(() => {});
    load('');
  });
})();
