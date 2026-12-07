'use strict';

function renderKeywordEvidence(country, keyword, { mode, filters, method, openVideo }) {
  const make = (tag, cls, text) => {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const sourceLabels = { title: '제목', tag: '업로더 태그', both: '제목과 업로더 태그' };
  const filterLabels = {
    format: ['영상 형식', { shorts: '쇼츠 추정', video: '일반 동영상', unknown: '형식 미확인' }],
    subscribers: ['구독자 수', { lt10k: '1만 미만', '10k-100k': '1만 이상 10만 미만',
      '100k-1m': '10만 이상 100만 미만', gte1m: '100만 이상', unknown: '비공개·미제공' }],
    minViews: ['누적 조회수', { 100000: '10만 이상', 1000000: '100만 이상', 10000000: '1,000만 이상' }],
    days: ['게시 기간', { 7: '최근 7일', 30: '최근 30일', 90: '최근 90일' }],
    category: ['카테고리', {}],
  };
  const filterValues = filters instanceof URLSearchParams ? Object.fromEntries(filters) : { ...filters };
  const selectedFilters = Object.entries(filterValues).filter(([key, value]) => filterLabels[key] && value)
    .map(([key, value]) => {
      const [label, options] = filterLabels[key];
      const category = key === 'category' && country.videos.find(v => v.category?.id === value)?.category?.label;
      return label + ' ' + (options[value] || category || value);
    }).join(' · ') || '전체 영상';
  const modeLabel = mode === 'live' ? '실시간' : '수집 기록';
  const observed = country.observedAt;
  const observedText = Number.isFinite(Date.parse(observed))
    ? new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Seoul' })
      .format(new Date(observed)) + ' KST' : '시각 미기록';
  const ranks = new Map(country.videos.map(video => [video.rank, video]));
  const sources = new Map((keyword.evidence || []).map(entry => [entry.rank, entry]));
  const records = keyword.videoRanks.map(rank => {
    const video = ranks.get(rank);
    if (!video) return null;
    const source = sources.get(rank);
    const url = /^[A-Za-z0-9_-]{11}$/.test(video.videoId || '')
      ? 'https://www.youtube.com/watch?v=' + video.videoId : null;
    const channelId = typeof video.channelId === 'string' ? video.channelId.trim() : '';
    return { video, channelId, source: source?.source, tag: source?.tag, url };
  }).filter(Boolean);
  const channels = new Map();
  for (const { video, channelId } of records) {
    if (!channelId) continue;
    const channel = channels.get(channelId) || { id: channelId, label: video.channel || channelId, count: 0 };
    channel.count++;
    channels.set(channel.id, channel);
  }
  // Records follow original chart order, so ties use the best source-video rank.
  const leading = [...channels.values()].sort((a, b) => b.count - a.count)[0];
  const tied = leading ? [...channels.values()].filter(item => item.count === leading.count).length : 0;
  const observedTerm = keyword.kind === 'observed';
  const contributions = new Map((keyword.scoreContributions || []).map(item => [item.rank, item.strength]));
  const weightFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 4 });
  let calculation = '';
  if (!observedTerm && contributions.size && Number.isFinite(keyword.evidenceWeight) && method?.halfScoreWeight > 0) {
    const total = weightFormat.format(keyword.evidenceWeight);
    const knownUsed = records.some(({ video, channelId }) => channelId && contributions.has(video.rank));
    const basis = knownUsed ? '채널 ' + contributions.size + '곳의 대표 영상' : '채널 ID 미확인 영상 1편';
    calculation = basis + '의 근거 합계 ' + total + ' · 100 × ' + total + ' ÷ (' + total + ' + ' +
      method.halfScoreWeight + ') ≈ ' + keyword.score + '점';
  }
  const panel = make('section', 'recommendation-evidence research-card');
  panel.setAttribute('aria-label', keyword.term + ' 키워드 근거 카드');
  const heading = make('h3', '', observedTerm ? '수집 키워드 근거' : '추천 키워드 근거');
  heading.tabIndex = -1;
  const meta = make('p', 'research-card-meta', modeLabel + ' · ' + country.code + ' · ' + observedText + ' · ' + selectedFilters);
  const counts = make('p', 'research-counts');
  counts.setAttribute('aria-live', 'polite');
  const attribution = make('p', 'recommendation-sources');
  const tools = make('div', 'research-tools');
  const toggle = make('input');
  toggle.type = 'checkbox';
  if (leading) {
    const toggleLabel = make('label', 'research-toggle');
    const caption = '근거 영상이 가장 많은 채널 제외 · ' + leading.label + ' (' + leading.count + '편)';
    toggleLabel.append(toggle, document.createTextNode(caption));
    tools.append(toggleLabel);
    if (tied > 1) toggleLabel.append(make('small', '', '근거 영상 수가 같은 ' + tied + '곳 중 차트에 가장 먼저 나온 채널'));
  }
  const download = make('button', 'rank-jump research-download', '근거 카드 저장');
  download.type = 'button';
  download.title = '현재 근거와 차트 조건을 다시 열 수 있는 HTML 파일로 저장';
  tools.append(download);
  const list = make('div', 'research-list');
  const pages = make('nav', 'list-pagination');
  pages.setAttribute('aria-label', '근거 영상 페이지 이동');
  const pager = createListPagination([pages], heading, draw);
  panel.append(heading, meta, counts, attribution, tools, list, pages);
  if (calculation) meta.after(make('p', 'research-counts', calculation));
  const performance = keyword.performance;
  const scoreNote = !performance ? '' : performance.score == null ? '수집 당시 조회수가 공개된 근거 영상이 없어 점수를 계산할 수 없습니다.' :
    '수집 당시 근거 영상 성과 ' + performance.score + '점 · 조회수 확인 ' + performance.sampleSize + '편 · 누적 조회수 중앙값 ' +
    new Intl.NumberFormat('ko-KR',{maximumFractionDigits:1}).format(performance.medianViews) + '회';
  if (scoreNote) {
    const explanation = make('p', 'research-counts');
    explanation.append(termHelp.annotate(scoreNote, '근거 영상 성과', '근거 영상', '누적 조회수', '중앙값'));
    meta.after(explanation);
  }

  function visible() {
    return toggle.checked && leading ? records.filter(entry => entry.channelId !== leading.id) : records;
  }
  function sourceText(entry) {
    const source = sourceLabels[entry.source] || '근거 유형 미기록';
    let detail = source + (entry.tag ? ' · #' + entry.tag.replace(/^#+/, '') : '');
    if (contributions.size) {
      const strength = contributions.get(entry.video.rank);
      detail += strength === undefined ? ' · 합산 제외' : ' · 반영한 근거값 +' + weightFormat.format(strength);
    }
    return detail;
  }
  function describe(entries) {
    const known = new Set(entries.map(entry => entry.channelId).filter(Boolean));
    const unknown = entries.filter(entry => !entry.channelId).length;
    const titles = entries.filter(entry => entry.source === 'title' || entry.source === 'both').length;
    const tags = entries.filter(entry => entry.source === 'tag' || entry.source === 'both').length;
    const both = entries.filter(entry => entry.source === 'both').length;
    return {
      counts: '근거 영상 ' + entries.length + '편 · 확인된 채널 ' + known.size + '곳' +
        (unknown ? ' · 채널 ID 미제공 ' + unknown + '편' : ''),
      sources: '제목 ' + titles + '편 · 업로더 태그 ' + tags + '편' + (both ? ' · 양쪽에 등장 ' + both + '편' : ''),
    };
  }
  function draw() {
    const shown = visible();
    const info = describe(shown);
    counts.textContent = info.counts;
    let note = info.sources;
    if (observedTerm && shown.length === 1 && shown[0].source === 'tag') note += ' · 업로더 한 곳의 태그에서만 관측';
    if (toggle.checked) {
      let baseline = '다른 영상에서도 이 키워드가 확인됩니다.';
      if (!shown.length) baseline = '이 채널을 제외하면 남는 근거가 없습니다.';
      else if (!observedTerm && shown.length === 1 && shown[0].source === 'tag') baseline = '남은 태그 근거 1편은 추천 최소 조건인 2편에 미달합니다.';
      note += ' · ' + baseline + (observedTerm ? ' 수집 순서는 채널 제외 전 기준입니다.' : ' 위의 순위와 점수는 채널 제외 전 기준입니다.');
    }
    attribution.textContent = note;
    list.replaceChildren();
    for (const entry of pager.slice(shown, toggle.checked)) {
      const { video } = entry;
      const row = make('div', 'research-item');
      const button = make(openVideo ? 'button' : entry.url ? 'a' : 'div', 'evidence-video');
      if (openVideo) {
        button.type = 'button';
        button.onclick = () => openVideo(video);
      } else if (entry.url) {
        button.href = entry.url;
        button.target = '_blank';
        button.rel = 'noopener noreferrer';
        button.setAttribute('aria-label', video.title + ' YouTube 원본 열기');
      }
      const words = make('span', 'research-video-body');
      words.append(make('span', 'evidence-video-title', video.title), make('small', 'evidence-row-source',
        [video.format?.label, video.channel || '채널명 미제공', sourceText(entry)].filter(Boolean).join(' · ')));
      button.append(make('span', 'evidence-rank', videoRankLabel(video)), words, make('span', 'row-open'));
      row.append(button);
      if (entry.url && openVideo) {
        const link = make('a', 'research-original', '원본');
        link.href = entry.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label', video.title + ' YouTube 원본 열기');
        row.append(link);
      }
      row.append(window.EverycollCandidates.button(video));
      list.append(row);
    }
  }
  toggle.addEventListener('change', draw);
  download.onclick = () => {
    const report = document.implementation.createHTMLDocument(keyword.term + ' · Everycoll 근거 카드');
    report.documentElement.lang = 'ko';
    const charset = report.createElement('meta');
    charset.setAttribute('charset', 'utf-8');
    report.head.prepend(charset);
    const view = report.createElement('meta');
    view.name = 'viewport';
    view.content = 'width=device-width, initial-scale=1';
    report.head.append(view);
    const css = report.createElement('style');
    css.textContent = 'body{font:1rem/1.6 system-ui,sans-serif;max-width:56rem;margin:auto;padding:1.5rem;overflow-wrap:anywhere}li{margin-bottom:.8rem}small{display:block;color:#454545}';
    report.head.append(css);
    const write = (tag, text) => {
      const element = report.createElement(tag);
      element.textContent = text;
      report.body.append(element);
      return element;
    };
    write('h1', keyword.term + ' · ' + heading.textContent);
    write('p', 'Everycoll · ' + modeLabel + ' · ' + country.code + ' · ' + observedText + (observed ? ' (' + observed + ')' : ''));
    write('p', '분석 조건 · ' + selectedFilters);
    const position = observedTerm ? '수집 순서 ' + keyword.rank + '번째' : '추천 ' + keyword.rank + '위 · 추천 점수 ' + keyword.score + '점';
    write('p', '분석 대상 ' + (country.videoCount ?? country.videos.length) + '편 · ' + position + ' (채널 제외 전)');
    if (calculation) {
      write('p', calculation);
      write('p', method.formula);
    }
    if (country.subscriberStatsNewestAt) write('p', '구독자 수 조회 시각 · ' +
      [country.subscriberStatsOldestAt, country.subscriberStatsNewestAt].filter((value, i, arr) => value && arr.indexOf(value) === i).join(' ~ '));
    if (toggle.checked && leading) write('p', '제외한 채널 · ' + leading.label + ' (' + leading.id + ')');
    const info = describe(visible());
    if (scoreNote) write('p', scoreNote);
    write('p', info.counts + ' · ' + info.sources);
    write('h2', '전체 근거 영상 ' + records.length + '편');
    const list = write('ul', '');
    for (const entry of records) {
      const { video } = entry;
      const li = report.createElement('li');
      const title = report.createElement(entry.url ? 'a' : 'span');
      if (entry.url) title.href = entry.url;
      title.textContent = videoRankLabel(video, true) + ' · ' + video.title;
      const detail = report.createElement('small');
      detail.textContent = [video.format?.label, video.channel || '채널명 미제공', entry.channelId || '채널 ID 미제공', sourceText(entry)].filter(Boolean).join(' · ') +
        (toggle.checked && leading && entry.channelId === leading.id ? ' · 제외한 채널' : '');
      li.append(title, detail);
      list.append(li);
    }
    const data = new Blob(['<!doctype html>\n', report.documentElement.outerHTML], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(data);
    const anchor = make('a');
    anchor.href = url;
    const stamp = (observed || '').replace(/[^\dTZ]/g, '');
    const term = keyword.term.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-').slice(0, 60) || 'keyword';
    anchor.download = 'everycoll-' + country.code + '-' + stamp + '-' + term + '.html';
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  draw();
  return panel;
}
