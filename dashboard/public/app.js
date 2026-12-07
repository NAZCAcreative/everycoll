'use strict';

const el = (id) => document.getElementById(id);
const studioCatalog = JSON.parse(el('studioCatalog')?.textContent || '{}');
let recommendationMethod = studioCatalog.keywordMethod;
let categories = [];
const names = studioCatalog.countries ? Object.fromEntries(studioCatalog.countries.map(c => [c.code, c.name])) : {
  KR: '한국',
  TH: '태국',
  VN: '베트남',
  US: '미국',
  PH: '필리핀',
  JP: '일본',
  LK: '스리랑카',
  RU: '러시아',
  IN: '인도',
  ID: '인도네시아',
};
let countries = studioCatalog.countries || Object.entries(names).map(([code, name]) => ({ code, name }));
const params = new URL(location.href).searchParams;
const requestedCountry = params.get('country')?.toUpperCase();
let active = Object.hasOwn(names, requestedCountry) ? requestedCountry : 'KR';
let activeCategory = params.get('category') || '';
let view = ['keywords', 'cases', 'topics'].includes(params.get('view')) ? params.get('view') : 'videos';
let activeTopic = params.get('topic') || 'gaming';
let topicContext = '';
let activeTopicList = ['videos','keywords'].includes(params.get('list')) ? params.get('list') : 'verified';
let topicOrder = params.get('order') === 'growth' ? 'growth' : 'default';
let topicTypes = [], topicChart = null, topicRequest = null, topicDates = null;
let activeKeywordList = params.get('list') === 'collected' ? 'collected' : 'recommended';
let mode = params.get('mode') === 'live' ? 'live' : 'archive';
let archiveDay = params.get('date') || '';
let archiveDates = [];
const setCalendar = createArchiveCalendar(async day => {
  archiveCountry = null;
  archiveDay = day;
  mode = 'archive';
  updateChartAddress();
  const loading = showMode();
  if (day) return;
  notice('최근 수집 기록을 확인하는 중…');
  const record = await loading;
  if (record) {
    const scope = view === 'topics' ? (topicTypes.find(t => t.id === record.topic)?.label || '선택한 분야') : '국가 차트';
    const label = countryName(record) + ' · ' + scope;
    if (record.status === 'succeeded' && record.observedAt) notice(label + '의 최근 수집 기록을 열었습니다. ' + date(record.observedAt, true));
    else notice(label + '에서 표시할 완료 기록이 없습니다.');
  }
});
const setScoreContext = createKeywordScorer();
const scoreDay = el('scoreDay');
function setScoreDayLimit() {
  scoreDay.max = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
}
setScoreDayLimit();
scoreDay.value = params.get('publishedOn') || '';
const videoPages = createListPagination([el('videoPagesTop'), el('videoPagesBottom')], el('rankTitle'),
  () => pagedVideos() ? loadArchive() : renderRows());
const keywordPages = createListPagination([el('keywordPagesTop'), el('keywordPagesBottom')], el('recommendationTitle'),
  () => renderRecommendations(country()));
const topicPages = createListPagination([el('topicPagesTop'),el('topicPagesBottom')],el('topicHeading'),() => showTopicResults());
let query = '';
let searchTimer;
let archiveCountry = null;
let archiveRequest = null;
let archiveCheckedAt = 0;
let calendarCheckedAt = 0, loadingCalendar = false;
let liveCountry = null;
let liveRequest = null;
let liveTimer;
let nextLiveAt = 0;
const filterControls = {
  subscribers: el('filterSubscribers'),
  minViews: el('filterViews'),
  days: el('filterDays'),
  category: el('filterCategory'),
};
const formatLinks = [...el('formatNav').querySelectorAll('[data-chart-format]')];
const formatLabels = { shorts: '쇼츠', video: '일반 영상', unknown: '형식 미확인' };
// The studio has two areas. Keywords covers the country lists and each field's keyword list.
const inKeywords = () => view === 'keywords' || (view === 'topics' && activeTopicList === 'keywords');
const requestedFormat = params.get('format');
let activeFormat = requestedFormat === 'all' ? '' : Object.hasOwn(formatLabels, requestedFormat) ? requestedFormat : 'video';
let studioSearch = location.search;

function syncFormatLinks() {
  const url = new URL(location.href);
  url.hash = '';
  for (const link of formatLinks) {
    const format = link.dataset.chartFormat;
    url.searchParams.set('format', format || 'all');
    link.href = url.pathname + url.search;
    if (format === activeFormat) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}
function writeStudioAddress(url, push = false) {
  if (push) history.pushState({}, '', url);
  else history.replaceState({}, '', url);
  studioSearch = location.search;
  syncFormatLinks();
}
function updateFormatCounts(counts) {
  for (const link of formatLinks) {
    const format = link.dataset.chartFormat;
    const number = link.querySelector('small');
    if (!number) continue;
    const n = counts?.[format || 'all'];
    number.hidden = !Number.isInteger(n);
    number.textContent = number.hidden ? '' : full.format(n) + '편';
    number.title = view === 'topics' ? '선택한 분야와 목록에서 확인한 편수' : '선택한 국가 차트 기준 · 분석 필터 적용 전';
    if (format === 'unknown') link.hidden = !n && activeFormat !== 'unknown';
  }
}
function formatBadge(video) {
  const format = video.format;
  const badge = node('span', 'video-format', format?.label || '형식 미확인');
  badge.dataset.format = format?.id || 'unknown';
  badge.title = format?.basis || '';
  if (video.formatCheckedAt) badge.title += ' · 형식 확인 ' + date(video.formatCheckedAt, true);
  return badge;
}
for (const [key, select] of Object.entries(filterControls)) {
  if (key !== 'category' && [...select.options].some(option => option.value === params.get(key))) {
    select.value = params.get(key);
  }
}
let filteredCountry = null;
let filterRequest = null;
let subscriberRequest = null;
let retriedChart = false;
const pollingInterval = 5 * 60_000;
const compact = new Intl.NumberFormat('ko-KR', {
  notation: 'compact',
  maximumFractionDigits: 1,
});
const full = new Intl.NumberFormat('ko-KR');
const dateFmt = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
function date(value, seconds = false) {
  const parsed = value ? new Date(value) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return '기록 없음';
  const parts = Object.fromEntries(
    dateFmt.formatToParts(parsed).map((part) => [part.type, part.value]),
  );
  return (
    parts.year +
    '.' +
    parts.month +
    '.' +
    parts.day +
    ' ' +
    parts.hour +
    ':' +
    parts.minute +
    (seconds ? ':' + parts.second : '') +
    ' KST'
  );
}
function count(value, format = compact) {
  if (typeof value === 'string' && /^\d+$/.test(value)) return format.format(BigInt(value));
  if (
    value === null ||
    value === undefined ||
    value === '' ||
    !Number.isFinite(Number(value))
  )
    return '—';
  return format.format(Number(value));
}
function node(tag, cls, text) {
  const out = document.createElement(tag);
  if (cls) out.className = cls;
  if (text !== undefined) out.textContent = String(text);
  return out;
}
function iconFlag(code) {
  const f = node('img', 'flag');
  f.src = '/flags/' + code.toLowerCase() + '.png';
  f.alt = '';
  f.addEventListener(
    'error',
    () => {
      const fallback = node('span', 'flag-fallback', code);
      f.replaceWith(fallback);
    },
    { once: true },
  );
  return f;
}
function imageSource(v) {
  if (v.thumbnail) {
    try {
      const u = new URL(v.thumbnail, location.origin);
      if (
        u.origin === location.origin ||
        (u.protocol === 'https:' &&
          /(^|\.)(ytimg\.com|ggpht\.com|youtube\.com)$/.test(u.hostname))
      )
        return u.href;
    } catch {}
  }
  return /^[A-Za-z0-9_-]+$/.test(v.videoId || '')
    ? 'https://i.ytimg.com/vi/' + v.videoId + '/hqdefault.jpg'
    : '';
}
function art(v, cls, lazy = false) {
  const img = node('img', cls);
  img.alt = '';
  img.decoding = 'async';
  img.loading = lazy ? 'lazy' : 'eager';
  const src = imageSource(v);
  if (src) img.src = src;
  img.addEventListener(
    'error',
    () => {
      img.style.visibility = 'hidden';
    },
    { once: true },
  );
  return img;
}
function baseCountry() {
  if (mode === 'live') return liveCountry;
  return archiveCountry?.code === active && (!archiveDay || archiveCountry.archiveDate === archiveDay) ? archiveCountry : null;
}
function filterParams() {
  const values = new URLSearchParams();
  if (activeFormat) values.set('format', activeFormat);
  for (const [key, control] of Object.entries(filterControls)) {
    const value = key === 'category' ? activeCategory : control.value;
    if (value) values.set(key, value);
  }
  return values;
}
function hasAnalysisFilters(settings = filterParams()) {
  return settings.size > Number(settings.has('format'));
}
function country() {
  if (pagedVideos()) return baseCountry();
  return filterParams().size || displayingCollected() ? filteredCountry : baseCountry();
}
function pagedVideos() { return mode === 'archive' && view === 'videos'; }
// The stored keyword lists arrive with only the videos their keywords cite.
function slimKeywords() { return mode === 'archive' && view === 'keywords'; }
function archivePageScope() { return JSON.stringify([active,archiveDay,filterParams().toString(),query.trim()]); }
function syncScoreContext() {
  if (view !== 'keywords') return setScoreContext(null);
  const settings = filterParams();
  settings.set('country', active);
  const day = mode === 'archive' && (archiveDay || baseCountry()?.archiveDate);
  if (scoreDay.value) {
    settings.delete('days');
    settings.set('publishedOn', scoreDay.value);
  } else if (day) settings.set('date', day);
  el('clearScoreDay').disabled = !scoreDay.value;
  setScoreContext(settings);
}
function displayingCollected() { return view === 'keywords' && activeKeywordList === 'collected'; }
function syncFilters() {
  filterControls.category.value = activeCategory;
  for (const control of Object.values(filterControls)) control.dataset.active = String(!!control.value);
  el('resetFilters').disabled = !hasAnalysisFilters();
}
function changeFilters() {
  const url = new URL(location.href);
  const settings = filterParams();
  for (const key of Object.keys(filterControls)) {
    if (settings.has(key)) url.searchParams.set(key, settings.get(key));
    else url.searchParams.delete(key);
  }
  writeStudioAddress(url);
  retriedChart = false;
  if (view === 'topics') loadTopicChart();
  else applyFilters();
}
function resetFilters() {
  activeCategory = '';
  for (const control of Object.values(filterControls)) control.value = '';
  changeFilters();
}
function cancelFilterRequest() {
  filterRequest?.abort();
  filterRequest = null;
  filteredCountry = null;
}
async function filteredChart(base, settings, signal) {
  settings.set('mode', mode);
  settings.set('country', base.code);
  settings.set('observedAt', base.observedAt);
  if (mode === 'archive' && base.archiveDate) settings.set('date', base.archiveDate);
  if (slimKeywords()) settings.set('list', 'keywords');
  const response = await fetch('/api/filtered?' + settings, { signal, cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'unavailable');
  if (data.country?.code !== base.code || Date.parse(data.country.observedAt) !== Date.parse(base.observedAt)) {
    throw new Error('chart_changed');
  }
  return data.country;
}
function refreshBaseChart() {
  if (mode === 'live') loadLive();
  else { archiveCountry = null; loadArchive(); }
}
async function applyFilters() {
  cancelFilterRequest();
  syncFilters();
  syncScoreContext();
  const base = baseCountry();
  if (pagedVideos() || (mode === 'archive' && view !== 'topics' && (!base || base.pageInfo || Boolean(base.keywordOnly) !== slimKeywords()))) return loadArchive();
  if (!base) return;
  updateFormatCounts(base.status === 'succeeded' ? base.formatCounts : null);
  if (view === 'cases') {
    clearChart();
    el('analysisFilters').hidden = true;
    el('channelCases').hidden = false;
    el('observed').textContent = date(base.observedAt, mode === 'live');
    if (base.observedAt) el('observed').dateTime = base.observedAt;
    const format = activeFormat;
    const selected = format ? { ...base, videos: videos(base).filter(v => v.format?.id === format) } : base;
    el('summary').textContent = '비교할 채널을 입력하면 ' + countryName(base) + ' 차트 ' +
      (format ? formatLabels[format] + ' ' : '') + selected.videos.length + '편에서 비슷한 채널의 제작 사례를 찾습니다.';
    window.EverycollCases.renderContext({ base: selected, mode, format, openVideo: (video, reason) => details(base, video, reason), refreshChart: refreshBaseChart });
    return;
  }
  const settings = filterParams();
  el('analysisFilters').hidden = false;
  el('filterTiming').hidden = true;
  el('filterStatus').replaceChildren();
  if ((!settings.size && !displayingCollected()) || !(base.videoCount ?? videos(base).length)) {
    filteredCountry = settings.size || displayingCollected() ? base : null;
    renderChart(base);
    return;
  }
  if (view === 'videos' && activeFormat && !hasAnalysisFilters(settings)) {
    filteredCountry = { ...base, videos: videos(base).filter(video => video.format.id === activeFormat) };
    renderChart(filteredCountry);
    return;
  }
  clearChart();
  if (displayingCollected()) settings.set('keywordSet', 'collected');
  el('summary').textContent = countryName(base) + ' 차트를 분석하는 중…';
  el('filterStatus').textContent = settings.has('subscribers') ? '채널 구독자 수를 확인하는 중…' :
    displayingCollected() ? '영상 제목과 원본 태그에서 수집 키워드를 확인하는 중…' : '조건에 맞는 영상을 찾는 중…';
  const request = new AbortController();
  filterRequest = request;
  try {
    const result = await filteredChart(base, settings, request.signal);
    if (filterRequest !== request) return;
    retriedChart = false;
    filteredCountry = result;
    renderChart(result);
  } catch (error) {
    if (filterRequest !== request) return;
    if (error.message === 'chart_changed' && !retriedChart) {
      retriedChart = true;
      el('filterStatus').textContent = '차트가 갱신되어 새 회차에 필터를 적용합니다.';
      refreshBaseChart();
      return;
    }
    const reload = ['chart_changed', 'rankings_expired'].includes(error.message);
    el('summary').textContent = '필터 결과를 불러오지 못했습니다.';
    el('filterStatus').textContent = reload ? '새 회차의 차트를 다시 불러와 주세요.' :
      filterError(error.message);
    const retry = node('button', 'rank-jump', '다시 시도');
    retry.type = 'button';
    retry.onclick = reload ? refreshBaseChart : applyFilters;
    el('filterStatus').append(' ', retry);
  } finally {
    if (filterRequest === request) filterRequest = null;
  }
}
function countryName(c) {
  return names[c.code] || c.name || c.code;
}
function populationStat(value) {
  const stat = node('span', 'country-population', '인구 자료 없음');
  if (!Number.isSafeInteger(value) || value < 0) return stat;
  stat.title = '인구 ' + full.format(value) + '명';
  if (value >= 100_000_000) {
    stat.textContent = '인구 약 ' + full.format(Math.round(value / 1_000_000) / 100) + '억 명';
  } else if (value >= 10_000) {
    stat.textContent = '인구 약 ' + full.format(Math.round(value / 10_000)) + '만 명';
  } else {
    stat.textContent = stat.title;
  }
  return stat;
}
function videos(c) {
  return Array.isArray(c?.videos) ? c.videos : [];
}
function chartRank(video) {
  return video.filteredRank ?? (activeFormat ? video.formatRank : video.overallRank);
}
function chartRankLabel(video) {
  const scope = video.filteredRank ? '필터 결과' : formatLabels[activeFormat] || '전체';
  return scope + ' ' + chartRank(video) + '위';
}
function videoRankLabel(video, detailed = false) {
  const origin = video.chartOrigin;
  if (origin?.type === 'channelSearch') return (names[origin.channelCountry] || origin.channelCountry) + ' 등록 채널 · ' +
    (origin.discovery === 'viewCount' ? '조회수순 검색 ' : '관련성순 검색 ') + origin.rank + '번째';
  if (origin?.type === 'channelFeed') return (names[origin.channelCountry] || origin.channelCountry) + ' 등록 채널 · 최신 업로드 ' + origin.rank + '번째';
  if (origin?.type === 'category') return (detailed ? (origin.label || '카테고리 ' + origin.categoryId) + ' 차트 ' : '분야 ') + origin.rank + '위';
  if (origin?.type === 'regional') return (origin.sourceType === 'category' ? (origin.label || '분야') + ' 차트 ' : '국가 차트 ') + origin.rank + '위';
  if (origin?.type === 'views') return '조회수 보충 ' + origin.rank + '위';
  return (detailed ? '국가 차트 ' : '국가 ') + (origin?.rank ?? video.rank) + '위';
}
function keywords(video) {
  return Array.isArray(video.keywords) ? video.keywords : [];
}
function categoryLabel(category) {
  const method = { editorial: '내용 추정', registered: '등록 장르', youtubeTopic: 'YouTube 주제' }[category.method];
  return [category.label, method].filter(Boolean).join(' · ');
}
function keywordList(video, detailed = false) {
  const list = node('span', 'keyword-list');
  for (const source of ['tag', 'title']) {
    const terms = keywords(video).filter((keyword) => keyword.source === source);
    if (!terms.length) continue;
    const group = node('span', 'keyword-group');
    const sourceName = source === 'tag' ? '업로더 태그' : '제목에서 추출';
    const shortName = source === 'tag' ? '태그' : '제목';
    const label = node('span', 'keyword-source', detailed ? sourceName : shortName);
    label.title = sourceName;
    group.append(label);
    for (const keyword of terms) {
      const chip = node('span', 'keyword-chip', keyword.text);
      chip.dataset.source = source;
      chip.title = sourceName + ' · ' + keyword.text;
      group.append(chip);
    }
    list.append(group);
  }
  return list;
}
function searchable(value) {
  return String(value || '').normalize('NFKC').toLocaleLowerCase();
}
function listPageScope(c, search) {
  return JSON.stringify([mode, c.code, archiveDay, c.archiveDate, view, displayingCollected(), filterParams().toString(), search]);
}
function countryMenu() {
  const menu = el('countries');
  const focusedCode = menu.contains(document.activeElement) ? document.activeElement.dataset.country : null;
  el('countryCount').textContent = countries.length || '';
  const buttons = countries.map((c) => {
    const chosen = c.code === active;
    const button = node('button', 'country' + (chosen ? ' active' : ''));
    button.type = 'button';
    button.dataset.country = c.code;
    button.setAttribute('aria-pressed', String(chosen));
    button.append(
      iconFlag(c.code),
      node('span', 'country-name', countryName(c)),
      populationStat(c.population),
      node('span', 'country-code', c.code),
    );
    button.addEventListener('click', () => select(c.code, true));
    return button;
  });
  menu.replaceChildren(...buttons);
  if (focusedCode) menu.querySelector('[data-country="' + focusedCode + '"]')?.focus({ preventScroll: true });
}
function categoryMenu(c) {
  const items = videos(c);
  const counts = new Map();
  const total = c.pageInfo ? c.formatCounts[activeFormat || 'all'] : items.length;
  if (c.pageInfo) for (const [id,n] of Object.entries(c.pageInfo.categoryCounts)) counts.set(id,n);
  else for (const item of items) {
    const id = item.category?.id;
    if (id) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const visible = categories
    .filter(({ id }) => counts.has(id) || id === activeCategory)
    .sort((a, b) => (counts.get(b.id) || 0) - (counts.get(a.id) || 0));
  el('categorySection').hidden = !visible.length;
  el('categoryScope').textContent = countryName(c) + ' 수집 영상 ' + full.format(total) + '편 기준 · 영상당 대표 카테고리 1개';
  el('allCategories').textContent = '모든 카테고리 · ' + full.format(total) + '편';
  const buttons = visible.map(({ id, label, description }) => {
    const n = counts.get(id) || 0;
    const percentage = total ? (100 * n) / total : 0;
    const button = node('button', 'category-option');
    button.type = 'button';
    button.dataset.category = id;
    button.dataset.empty = String(n === 0);
    button.setAttribute('aria-controls', 'rankRows');
    button.setAttribute('aria-label', label + ' 영상 ' + n + '개');
    button.title = label + ' · ' + percentage.toLocaleString('ko-KR', { maximumFractionDigits: 1 }) + '%\n' + description;
    const bar = node('span', 'category-track');
    bar.setAttribute('aria-hidden', 'true');
    const fill = node('span');
    fill.style.width = percentage + '%';
    bar.append(fill);
    button.append(node('span', 'category-name', label), node('span', 'category-count', n + '편'), bar);
    button.addEventListener('click', () => selectCategory(id));
    return button;
  });
  el('categoryFilters').replaceChildren(...buttons);
  syncCategory();
}
function syncCategory() {
  const selected = categories.find(({ id }) => id === activeCategory);
  const panel = el('categorySection');
  const empty = panel.querySelector('[data-empty="true"]');
  const obsolete = empty && empty.dataset.category !== activeCategory;
  const moveFocus = obsolete && document.activeElement === empty;
  if (obsolete) empty.remove();
  for (const button of panel.querySelectorAll('[data-category]'))
    button.setAttribute('aria-pressed', String(button.dataset.category === activeCategory));
  if (moveFocus) panel.querySelector('[aria-pressed="true"]')?.focus();
  const description = el('categoryDescription');
  description.textContent = selected?.description || '';
  description.hidden = !description.textContent;
  el('categoryJump').hidden = !selected;
  const scope = (formatLabels[activeFormat] || '전체') + ' 순위';
  el('rankTitle').textContent = selected ? selected.label + ' · ' + scope : hasAnalysisFilters() ? scope + ' · 필터 결과' : scope;
}
function selectCategory(id) {
  if (activeCategory === id) return;
  activeCategory = id;
  changeFilters();
}
function select(code, updateAddress) {
  if (code === active || !countries.some((c) => c.code === code)) return;
  active = code;
  query = '';
  el('search').value = '';
  el('recommendationSearch').value = '';
  if (updateAddress) {
    const url = new URL(location.href);
    url.searchParams.set('country', code);
    writeStudioAddress(url);
  }
  showMode();
}
function renderChart(c) {
  if (!c) return;
  const base = baseCountry() || c;
  const settings = filterParams();
  const n = c.pageInfo?.selectedCount ?? c.videoCount ?? videos(c).length;
  const filtered = hasAnalysisFilters(settings);
  const scope = formatLabels[activeFormat] || '전체 영상';
  const total = base.formatCounts?.[activeFormat || 'all'] ?? videos(base).length;
  const matched = n ? n + '편 일치' : '선택한 조건에 맞는 영상이 없습니다.';
  el('filterStatus').textContent = filtered ? scope + ' ' + full.format(total) + '편 중 ' + matched : '';
  if (filtered && n) {
    const jump = node('a', 'filter-jump', view === 'keywords' ? '키워드 목록 보기' : '영상 순위 보기');
    jump.href = view === 'keywords' ? '#recommendationTitle' : '#rankTitle';
    el('filterStatus').append(jump);
  }
  const timing = [];
  if (settings.has('days')) timing.push('게시 기간은 차트 조회 시각을 기준으로 계산합니다.');
  if (settings.has('subscribers') && c.subscriberStatsNewestAt) {
    const newest = date(c.subscriberStatsNewestAt);
    const oldest = date(c.subscriberStatsOldestAt);
    timing.push('채널 구독자 수는 별도 조회한 공개 통계입니다. 조회 시각 ' + (c.subscriberStatsOldestAt && oldest !== newest ? oldest + ' ~ ' : '') + newest);
  }
  el('filterTiming').textContent = timing.join(' · ');
  el('filterTiming').hidden = !timing.length;
  const recommend = view === 'keywords';
  el('recommendationSection').hidden = !recommend;
  el('rankSection').hidden = recommend;
  el('spotlightSection').hidden = recommend || !n;
  el('observed').textContent = date(c.observedAt, mode === 'live');
  if (c.observedAt) el('observed').dateTime = c.observedAt;
  if (recommend) {
    el('categorySection').hidden = true;
    const day = c.observedAt ? date(c.observedAt).split(' ')[0] + ' (KST) ' : '';
    el('summary').replaceChildren(
      document.createTextNode(day + (mode === 'archive' ? '수집 기록' : '실시간 조회') + ' · ' + scope + ' '),
      node('strong', '', full.format(base.expandedChart ? c.keywordVideoCount ?? videos(c).filter(v => v.rank <= 1000).length : n) + '편'),
      document.createTextNode((displayingCollected() ? '에서 확인한 수집 키워드 · 국가별 최대 1,000개' :
        '의 제목·태그를 바탕으로 산출한 추천 순위') + (mode === 'live' ? ' · 5분마다 갱신' : '')),
    );
    renderRecommendations(c);
    return;
  }
  const format = activeFormat;
  categoryMenu(format && !base.pageInfo ? { ...base, videos: videos(base).filter(v => v.format?.id === format) } : base);
  const origins = c.pageInfo?.origins || { country: 0, category: 0, channel: 0 };
  if (!c.pageInfo) for (const v of videos(c)) {
    const type = v.chartOrigin?.type;
    if (type === 'channelFeed' || type === 'channelSearch') origins.channel++;
    else if (type === 'category' || v.chartOrigin?.sourceType === 'category') origins.category++;
    else if (!type || type === 'country' || type === 'regional') origins.country++;
  }
  const evidence = origins.category || origins.channel || base.expandedChart ? [
    ['국가 차트', origins.country], ['분야 차트', origins.category], ['채널 검색·업로드', origins.channel],
  ].filter(([, count]) => count).map(([label, count]) => label + ' ' + full.format(count) + '편').join(', ') : '';
  const shortfall = base.expandedChart ? Math.max(0, base.videoTarget - base.formatCounts.all) : 0;
  el('summary').replaceChildren(
    document.createTextNode((base.countryBasis === 'channelRegistration' ? '채널 등록 국가 ' + countryName(base) + ' · ' : '') +
      (filtered ? '선택한 조건의 ' : '') + scope + ' '),
    node('strong', '', full.format(n) + '편'),
    document.createTextNode(' · 전 세계 누적 조회수순'),
    document.createTextNode(base.countryVerificationPending ? ' · 등록 국가 확인 대기 '+full.format(base.countryVerificationPending)+'편 제외' : ''),
    document.createTextNode(evidence ? ' · ' + evidence : ''),
    document.createTextNode((base.formatCounts?.all != null ? ' · 이 회차 전체 형식 ' + full.format(base.formatCounts.all) + '편' : '') +
      (base.videoTarget ? ' · 수집 목표 ' + full.format(base.videoTarget) + '편' : '') +
      (shortfall ? ' · 전체 목표까지 ' + full.format(shortfall) + '편' : '') +
      (mode === 'live' ? ' · 5분마다 갱신' : ' · 일일 수집 기록')),
  );
  el('spotlightScope').textContent = (filtered ? '필터 결과' : formatLabels[activeFormat] || '전체') + ' 순위';
  el('spotlight').replaceChildren(
    ...(c.spotlight || videos(c))
      .slice(0, 3)
      .map((v) => {
        const button = node('button', 'spotlight-card');
        button.type = 'button';
        button.setAttribute(
          'aria-label',
          chartRankLabel(v) + ' ' + v.title + ' 상세 보기',
        );
        const copy = node('span', 'card-copy');
        copy.append(
          node('span', 'card-title', v.title),
          node('span', 'card-channel', [v.format?.label, v.channel || '채널 정보 없음'].filter(Boolean).join(' · ')),
        );
        button.append(
          art(v, 'card-art'),
          node('span', 'rank-badge', '#' + String(chartRank(v)).padStart(2, '0')),
          copy,
        );
        button.addEventListener('click', () => details(c, v));
        return button;
      }),
  );
  renderRows();
}

function renderRecommendations(c) {
  const search = searchable(el('recommendationSearch').value.trim());
  const collected = displayingCollected();
  const data = collected ? c.collectedKeywords : c.keywordRankings;
  const ranked = (data || []).filter(item => searchable(item.term).includes(search));
  const byRank = new Map(videos(c).map(video => [video.rank, video]));
  const label = collected ? '수집 키워드' : '추천 키워드';
  const market = countryName(c);
  el('recommendationTitle').textContent = market + ' ' + label;
  el('recommendationMethod').hidden = collected;
  el('collectedBasis').hidden = !collected;
  el('keywordMetricLabel').textContent = collected ? '채널 수' : '추천 점수';
  el('keywordOrderLabel').textContent = collected ? '순번' : '순위';
  el('recommendationSearch').placeholder = label + ' 검색';
  el('recommendationSearch').setAttribute('aria-label', label + ' 검색');
  const list = el('recommendationRows');
  list.setAttribute('aria-label', label + ' 목록');
  const previous = list.querySelector('details[open]')?.dataset.term;
  const pageItems = keywordPages.slice(ranked, listPageScope(c, search));
  const filters = filterParams();
  list.replaceChildren(...pageItems.map(item => keywordRow(c, item, byRank, collected, filters, previous)));
  el('recommendationCount').textContent = full.format(ranked.length) + '개';
  const jump = el('jumpKeywordLast');
  jump.hidden = !!search || ranked.length < 2;
  if (!jump.hidden) jump.textContent = full.format(ranked.at(-1).rank) + (collected ? '번으로 이동' : '위로 이동');
  el('backToKeywords').hidden = ranked.length < 2;
  el('recommendationEmpty').hidden = !!ranked.length;
  const statusMessage = {
    missing: '이 날짜에는 ' + market + ' 차트 수집 기록이 없습니다.',
    running: market + ' 차트를 수집하고 있습니다.',
    failed: market + ' 차트를 수집하지 못했습니다.',
    unsupported: market + ' 차트가 제공되지 않습니다.',
  }[c.status];
  el('recommendationEmpty').textContent = statusMessage || (search
    ? '검색어와 일치하는 키워드가 없습니다.' : '이 조건의 영상에서 ' + label + ' 근거를 찾지 못했습니다.');
}

function keywordRow(c, item, byRank, collected, filters, previous) {
  const li = node('li');
  li.value = item.rank;
  const detail = node('details', 'recommendation-row');
  detail.dataset.top = String(item.rank <= 3);
  detail.dataset.term = item.term;
  detail.name = c.topic ? 'topic-keyword-evidence' : 'keyword-evidence';
  const summary = node('summary', 'recommendation-grid');
  const metric = collected ? '확인된 채널 ' + item.channelCount + '곳' : '추천 점수 ' + item.score + '점';
  const firstVideo = byRank.get(item.bestRank);
  const firstRank = firstVideo ? videoRankLabel(firstVideo) : '—';
  summary.setAttribute('aria-label', item.rank + (collected ? '번 ' : '위 ') + item.term + ', ' + metric +
    ', 관련 영상 ' + item.videoCount + '편, 첫 근거 영상 ' + firstRank + '. 근거 보기');
  const term = node('span', 'recommended-term');
  term.append(node('strong', '', item.term),
    node('small', 'small-stat', '영상 ' + item.videoCount + '편 · ' + firstRank));
  const score = node('span', collected ? 'research-channel-count' : 'recommendation-score',
    collected ? full.format(item.channelCount) + '곳' : full.format(item.score));
  if (!collected) score.style.setProperty('--score', Math.min(100, Math.max(0, item.score)) + '%');
  summary.append(
    node('span', 'recommendation-rank', String(item.rank).padStart(2, '0')), term,
    node('span', 'wide-stat', item.videoCount + '편'), node('span', 'wide-stat', firstRank),
    score, node('span', 'recommendation-chevron'),
  );
  detail.append(summary);
  detail.addEventListener('toggle', () => {
    if (detail.open && detail.childElementCount === 1) detail.append(window.renderKeywordEvidence(c, item, {
      mode, filters, method: recommendationMethod, openVideo: c.topic ? null : video => details(c, video),
    }));
  });
  detail.open = item.term === previous;
  li.append(detail);
  return li;
}
function renderRows() {
  const c = country();
  if (!c) return;
  const term = searchable(query.trim());
  const repeated = activeCategory && !term ? c.categoryKeywords?.[activeCategory] : [];
  const keywordItems = (repeated || []).map(({ text, count }) =>
    node('li', '', text + ' · ' + count + '편'));
  el('categoryKeywordList').replaceChildren(...keywordItems);
  el('categoryKeywords').hidden = !keywordItems.length;
  const matches = c.pageInfo ? videos(c) : videos(c).filter((v) => {
    return !term || [v.title, v.channel, ...keywords(v).map((keyword) => keyword.text)]
      .some((text) => searchable(text).includes(term));
  });
  const jump = el('jumpLast');
  const total = c.pageInfo?.total ?? matches.length;
  jump.hidden = !!term || total < 2;
  if (!jump.hidden) jump.textContent = '마지막 영상으로 이동';
  el('rankCount').textContent = full.format(total) + '편';
  if (c.pageInfo) videoPages.show(total,archivePageScope(),c.pageInfo.page);
  const pageItems = c.pageInfo ? matches : videoPages.slice(matches, listPageScope(c, term));
  el('rankRows').replaceChildren(
    ...pageItems.map((v) => {
      const button = node('button', 'rank-grid rank-row');
      button.type = 'button';
      button.dataset.top = String(chartRank(v) <= 3);
      button.setAttribute(
        'aria-label',
        chartRankLabel(v) + ' ' + v.title + (v.category ? ', ' + v.category.label : '') + ' 상세 보기',
      );
      const media = node('span', 'row-media'),
        words = node('span', 'row-words');
      const meta = node('span', 'row-meta');
      const otherRank = activeFormat ? '전체 ' + v.overallRank : formatLabels[v.format.id] + ' ' + v.formatRank;
      meta.append(formatBadge(v), node('span', 'row-source', otherRank + '위'));
      if (v.category) meta.append(node('span', 'row-category', categoryLabel(v.category)));
      meta.append(node('span', 'row-channel', v.channel || '채널 정보 없음'));
      if (v.subscriberStats) meta.append(node('span', 'row-subscribers', subscriberLabel(v.subscriberStats)));
      words.append(node('span', 'row-title', v.title), meta);
      media.append(art(v, 'row-thumb', true), words);
      const stat = node('span', 'row-stat', count(v.views));
      stat.title = '영상 전체 누적 조회수 ' + count(v.views, full);
      button.append(
        node('span', 'row-num', String(chartRank(v)).padStart(2, '0')),
        media,
        stat,
        node('span', 'row-open'),
      );
      if (keywords(v).length) {
        const list = keywordList(v);
        list.id = 'keywords-' + c.code + '-' + v.rank;
        button.setAttribute('aria-describedby', list.id);
        button.append(list);
      }
      button.addEventListener('click', () => details(c, v));
      const row = node('div', 'candidate-rank-row');
      row.append(button, window.EverycollCandidates.button(v));
      return row;
    }),
  );
  if (!matches.length) {
    const empty = node('div', 'empty');
    let message = mode === 'live' ? 'YouTube가 이 국가의 인기 영상을 반환하지 않았습니다.' : '이 국가의 저장된 영상이 없습니다.';
    if (term) message = '검색 결과가 없습니다.';
    else if (c.status === 'unsupported') message = '이 국가의 차트가 제공되지 않습니다.';
    else if (hasAnalysisFilters()) message = '선택한 조건에 맞는 영상이 없습니다.';
    else if (c.status === 'succeeded' && activeFormat) message = countryName(c) + ' 차트에 ' + formatLabels[activeFormat] + ' 형식으로 분류된 영상이 없습니다.';
    empty.append(node('p', '', message));
    if (term || hasAnalysisFilters()) {
      const reset = node('button', 'rank-jump', term ? '검색어 지우기' : '필터 초기화');
      reset.type = 'button';
      reset.onclick = () => {
        if (term) {
          el('search').value = query = '';
          if (pagedVideos()) loadArchive(); else renderRows();
          el('search').focus();
        } else {
          resetFilters();
          filterControls.subscribers.focus();
        }
      };
      empty.append(reset);
    }
    el('rankRows').append(empty);
  }
  el('backToRanks').hidden = total < 2;
}
function subscriberLabel(stats) {
  if (stats.status === 'public' && Number.isFinite(stats.count)) return '구독자 ' + count(stats.count) + '명';
  return stats.status === 'hidden' ? '구독자 비공개' : '구독자 수 미제공';
}
function detailSubscribers(c, v) {
  subscriberRequest?.abort();
  subscriberRequest = null;
  const panel = el('detailSubscriber');
  panel.replaceChildren();
  const known = v.subscriberStats || (v.videoId && videos(baseCountry()).find(video => video.videoId === v.videoId)?.subscriberStats);
  if (known) {
    const label = node('strong', '', subscriberLabel(known));
    if (known.status === 'public') label.title = 'YouTube 공개 구독자 수 ' + count(known.count, full) + '명';
    panel.append(label);
    if (known.observedAt) panel.append(node('small', '', '채널 조회 ' + date(known.observedAt) +
      (known.status === 'public' ? ' · YouTube 공개 근삿값' : '')));
    return;
  }
  if (!c.observedAt) return;
  const button = node('button', 'rank-jump', '채널 구독자 수 조회');
  button.type = 'button';
  panel.append(button);
  button.onclick = async () => {
    const request = new AbortController();
    subscriberRequest = request;
    button.disabled = true;
    button.textContent = '조회 중…';
    try {
      const base = baseCountry();
      const chart = await filteredChart(c, new URLSearchParams({ withSubscribers: '1' }), request.signal);
      if (subscriberRequest !== request) return;
      const statsById = new Map(videos(chart).filter(item => item.videoId).map(item => [item.videoId, item.subscriberStats]));
      const stats = statsById.get(v.videoId);
      if (!stats) throw new Error('unavailable');
      v.subscriberStats = stats;
      if (base?.code === c.code && base.observedAt === c.observedAt) {
        for (const item of videos(base)) {
          if (statsById.has(item.videoId)) item.subscriberStats = statsById.get(item.videoId);
        }
      }
      detailSubscribers(c, v);
    } catch (error) {
      if (subscriberRequest !== request) return;
      const changed = error.message === 'chart_changed';
      panel.replaceChildren(node('small', '', changed ? '새 차트가 도착했습니다.' :
        filterError(error.message)), button);
      button.disabled = false;
      button.textContent = changed ? '차트 다시 열기' : '다시 조회';
      if (changed) button.onclick = () => { el('detailDialog').close(); refreshBaseChart(); };
    } finally {
      if (subscriberRequest === request) subscriberRequest = null;
    }
  };
}
let comparisonRequest;
function showOtherRanks(c, v) {
  comparisonRequest?.abort();
  comparisonRequest = null;
  const container = el('compare');
  container.replaceChildren();
  function show(matches) {
    if (matches?.length) container.replaceChildren(node('span','compare-label','다른 국가의 원본 차트 순위'),
      ...matches.map(other => node('span','compare-chip',countryName(other) + ' · ' + videoRankLabel(other,true))));
  }
  if (mode !== 'archive') return;
  const base = baseCountry();
  if (!c.pageInfo || base?.otherRanks?.[v.videoId]) return show(base?.otherRanks?.[v.videoId]);
  if (!c.archiveDate || !v.videoId) return;
  const request = comparisonRequest = new AbortController();
  const params = new URLSearchParams({country:c.code,date:c.archiveDate,videoId:v.videoId});
  fetch('/api/rankings/related?' + params,{signal:request.signal}).then(async response => {
    if (!response.ok) return;
    const {matches} = await response.json();
    if (comparisonRequest !== request) return;
    (c.otherRanks ??= {})[v.videoId] = matches;
    show(matches);
  }).catch(() => {}).finally(() => { if (comparisonRequest === request) comparisonRequest = null; });
}
function details(c, v, caseReason = '') {
  const d = el('detailDialog');
  el('detailRank').textContent = [countryName(c) + (mode === 'live' ? ' 실시간' : ' 수집 기록'),
    v.filteredRank && '필터 결과 ' + v.filteredRank + '위', '전체 ' + v.overallRank + '위',
    formatLabels[v.format.id] + ' ' + v.formatRank + '위'].filter(Boolean).join(' · ');
  el('detailRank').append(' · ', formatBadge(v));
  const image = art(v, 'detail-image');
  image.id = 'detailImage';
  el('detailImage').replaceWith(image);
  el('detailTitle').textContent = v.title;
  el('detailChannel').textContent = v.channel || '채널 정보 없음';
  el('detailCandidate').replaceChildren(window.EverycollCandidates.button(v));
  el('detailCaseReason').hidden = !caseReason;
  el('detailCaseReason').textContent = caseReason;
  detailSubscribers(c, v);
  el('detailCategorySection').hidden = !v.category;
  const category = v.category;
  el('detailCategory').textContent = category ? categoryLabel(category) : '';
  el('detailCategoryBasis').textContent = [category?.basis,
    category?.registeredGenre && category.method !== 'registered' && !category.basis?.includes('등록 장르') && '원래 등록 장르 ‘' + category.registeredGenre.label + '’',
    category?.topicCheckedAt && 'YouTube 주제 추가 확인 ' + date(category.topicCheckedAt, true)].filter(Boolean).join(' · ');
  el('detailKeywords').replaceChildren(
    keywords(v).length
      ? keywordList(v, true)
      : node('span', 'keyword-empty', '추출된 키워드 없음'),
  );
  const fields = [
    [v.chartOrigin?.type?.startsWith('channel') ? '채널에서 발견한 위치' : '원본 차트 순위', videoRankLabel(v, true)],
    ['누적 조회수', count(v.views, full)],
    ['좋아요', count(v.likes, full)],
    ['댓글', count(v.comments, full)],
  ];
  if (v.channelCountry) fields.push(['채널 등록 국가', names[v.channelCountry] || v.channelCountry]);
  if (v.channelCountryCheckedAt) fields.push(['등록 국가 확인 시각', date(v.channelCountryCheckedAt, true)]);
  if (v.observedAt) fields.push(['조회수 관측 시각', date(v.observedAt, true)]);
  if (v.format) fields.push(['영상 형식', v.format.label + ' · ' + v.format.basis]);
  if (v.publishedAt) fields.push(['게시일', date(v.publishedAt).split(' ')[0]]);
  el('detailMetrics').replaceChildren(
    ...fields.map(([label, val]) => {
      const group = node('div');
      const heading = node('dt');
      heading.append(label === '누적 조회수' || label === '게시일' ? termHelp.button(label) : label);
      group.append(heading, node('dd', '', val));
      return group;
    }),
  );
  showOtherRanks(c,v);
  const a = el('detailLink');
  const videoId = v.videoId;
  a.hidden = !videoId;
  if (videoId)
    a.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(videoId);
  if (!d.open) d.showModal();
}
function setMetadata(data) {
  if (Array.isArray(data.videoTopics)) topicTypes = data.videoTopics;
  if (data.keywordMethod?.description) {
    recommendationMethod = data.keywordMethod;
    el('recommendationMethodText').replaceChildren(termHelp.annotate(data.keywordMethod.description, '업로더 태그'));
    el('recommendationFormula').replaceChildren(termHelp.annotate(data.keywordMethod.formula || '', '가중치'));
  }
  if (Array.isArray(data.countries) && data.countries.length) {
    // The page was served with the countries still collected; a response never adds to them.
    const served = studioCatalog.countries && new Set(studioCatalog.countries.map(c => c.code));
    countries = served ? data.countries.filter(c => served.has(c.code)) : data.countries;
    countryMenu();
  }
  const order = data.countryOrderSource;
  if (order?.label && order.year && /^https:\/\//.test(order.url)) {
    const link = el('countryOrderSource');
    link.textContent = order.year + '년 명목 GDP순';
    link.href = order.url;
    link.title = order.label + ' · ' + order.year + '년 명목 GDP(미국 달러)';
    link.setAttribute('aria-label', link.title + ' 데이터 보기');
    el('countryOrderNote').hidden = false;
  }
  const source = data.populationSource;
  if (source?.label && source.year && /^https:\/\//.test(source.url)) {
    el('populationSource').textContent = '인구 기준 · ' + source.year + '년 ' + source.label;
    el('populationSource').href = source.url;
    el('populationSource').hidden = false;
  }
  if (!Array.isArray(data.categories)) return;
  categories = data.categories;
  if (activeCategory && !categories.some(c => c.id === activeCategory)) activeCategory = '';
  filterControls.category.replaceChildren(new Option('전체', ''), ...categories.map(c => new Option(c.label, c.id)));
  syncFilters();
  el('categoryDefinitions').replaceChildren(...categories.map(({ label, description }) => {
    const entry = node('div');
    entry.append(node('dt', '', label), node('dd', '', description));
    return entry;
  }));
}

function clearChart() {
  if (view === 'cases' || !el('channelCases').hidden) {
    el('channelCases').hidden = view !== 'cases';
    window.EverycollCases.renderContext({ base: null, mode });
  }
  el('rankSection').hidden = true;
  el('categorySection').hidden = true;
  el('spotlightSection').hidden = true;
  el('spotlight').replaceChildren();
  el('rankRows').replaceChildren();
  el('recommendationSection').hidden = true;
  el('recommendationRows').replaceChildren();
  el('observed').textContent = '—';
  el('observed').removeAttribute('datetime');
}

function notice(text, retry) {
  const box = node('div', retry ? 'chart-notice notice-error' : 'chart-notice', text);
  if (retry) {
    const button = node('button', '', '다시 시도');
    button.type = 'button';
    button.onclick = retry;
    box.append(button);
  }
  el('message').replaceChildren(box);
}

async function loadArchive() {
  clearTimeout(searchTimer);
  archiveRequest?.abort();
  const request = new AbortController();
  archiveRequest = request;
  const code = active;
  const paged = pagedVideos();
  const search = paged ? filterParams() : new URLSearchParams();
  search.set('country',code);
  if (slimKeywords()) search.set('list','keywords');
  if (archiveDay) search.set('date', archiveDay);
  if (paged) {
    const {page,pageSize} = videoPages.settings(archivePageScope());
    search.set('page',page);
    search.set('pageSize',pageSize);
    if (query.trim()) search.set('q',query.trim());
    if (page > 1 && baseCountry()?.pageInfo) {
      search.set('edition',archiveCountry.pageInfo.edition);
      if (archiveCountry.archiveDate) search.set('date',archiveCountry.archiveDate);
    }
    el('rankRows').setAttribute('aria-busy','true');
  }
  const timeout = setTimeout(() => request.abort(), 95_000);
  try {
    const response = await fetch((paged ? '/api/rankings/page?' : '/api/rankings?') + search, { signal: request.signal });
    const data = await response.json();
    if (archiveRequest !== request) return;
    if (Array.isArray(data.availableDates)) {
      archiveDates = data.availableDates;
      calendarCheckedAt = Date.now();
    }
    setCalendar(archiveDates, archiveDay || data.archiveDate || '');
    setMetadata(data);
    if (!response.ok) throw new Error(data.error);
    const selected = data.country;
    if (selected?.code !== code || !Array.isArray(selected.videos) || (archiveDay && selected.archiveDate !== archiveDay)) {
      throw new Error('rankings_unavailable');
    }
    archiveCountry = paged ? selected : { ...selected, otherRanks: data.otherRanks };
    archiveCheckedAt = Date.now();
    if (mode === 'archive') {
      el('message').replaceChildren();
      if (paged) {
        syncFilters();
        updateFormatCounts(selected.status === 'succeeded' ? selected.formatCounts : null);
        el('analysisFilters').hidden = false;
        renderChart(selected);
      } else await applyFilters();
      if (archiveRequest === request) return baseCountry();
    }
  } catch (error) {
    if (mode === 'archive' && archiveRequest === request) {
      if (paged && error.message === 'chart_changed' && search.has('edition')) {
        videoPages.reset();
        archiveCountry = null;
        return loadArchive();
      }
      if (!archiveDates.length && !['archive_not_found', 'invalid_date'].includes(error.message)) {
        updateCalendar('수집 날짜를 불러오지 못했습니다. 달력을 다시 열어 주세요.');
      }
      archiveCountry = null;
      cancelFilterRequest();
      clearChart();
      el('analysisFilters').hidden = !(paged && hasAnalysisFilters());
      if (error.message === 'archive_not_found' || error.message === 'invalid_date') {
        el('summary').textContent = error.message === 'invalid_date' ? '날짜 형식을 확인해 주세요.' : '선택한 날짜의 수집 기록이 없습니다.';
        notice('달력에서 기록이 있는 날짜를 선택해 주세요.');
      } else {
        el('summary').textContent = countryName({ code }) + ' 수집 기록을 불러올 수 없습니다.';
        notice(error.name === 'AbortError' ? '수집 기록 응답이 지연되고 있습니다.' :
          liveErrors[error.message] || '저장된 차트에 연결하지 못했습니다.', loadArchive);
      }
    }
  } finally {
    clearTimeout(timeout);
    if (archiveRequest === request) {
      archiveRequest = null;
      el('rankRows').removeAttribute('aria-busy');
    }
  }
}

function updateCalendar(message = '') {
  const live = mode === 'live';
  if (view === 'topics') {
    const dates = topicDates?.code === active ? topicDates.days : [];
    setCalendar(dates, live ? '' : archiveDay || topicChart?.archiveDate || dates[0] || '', message);
    return;
  }
  const selected = live ? '' : archiveDay || baseCountry()?.archiveDate || archiveDates[0] || '';
  setCalendar(archiveDates, selected, message);
}

async function loadCalendarDates() {
  if (!el('archiveCalendar').open || loadingCalendar) return;
  if (view === 'topics') {
    if (topicDates?.code === active && Date.now() - topicDates.at < 15 * 60_000) return;
    if (topicRequest && mode === 'archive') { updateCalendar('수집 날짜를 불러오는 중…'); return; }
    const code = active;
    loadingCalendar = true;
    updateCalendar('수집 날짜를 불러오는 중…');
    try {
      const response = await fetch('/api/topic-chart?' + new URLSearchParams({ country: code, mode: 'archive', topic: activeTopic }));
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.chart?.availableDates)) throw new Error();
      if (active === code && view === 'topics') {
        topicDates = { code, days: data.chart.availableDates, at: Date.now() };
        updateCalendar();
      }
    } catch { if (active === code && view === 'topics') updateCalendar('수집 날짜를 불러오지 못했습니다.'); }
    finally { loadingCalendar = false; }
    return;
  }
  if (mode === 'archive' && archiveRequest) {
    if (!archiveDates.length) updateCalendar('수집 날짜를 불러오는 중…');
    return;
  }
  if (mode === 'archive' && baseCountry() && Date.now() - archiveCheckedAt > 15 * 60_000) return loadArchive();
  if (Date.now() - calendarCheckedAt < 15 * 60_000) return;
  const previouslyChecked = calendarCheckedAt;
  loadingCalendar = true;
  updateCalendar('수집 날짜를 불러오는 중…');
  try {
    const response = await fetch('/api/rankings/dates', { cache: 'no-store' });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (!Array.isArray(data.availableDates)) throw new Error();
    if (calendarCheckedAt !== previouslyChecked) return;
    archiveDates = data.availableDates;
    calendarCheckedAt = Date.now();
    updateCalendar();
  } catch {
    if (calendarCheckedAt === previouslyChecked) updateCalendar('수집 날짜를 갱신하지 못했습니다. 달력을 다시 열어 주세요.');
  } finally { loadingCalendar = false; }
}

const liveErrors = {
  live_unconfigured: '사이트의 YouTube 연결을 사용할 수 없습니다. 수집 기록을 보거나 관리자에게 문의해 주세요.',
  missing_credentials: '실시간 차트를 조회하려면 YouTube API 키를 연결해 주세요.',
  invalid_credentials: 'YouTube에서 API 키를 승인하지 않았습니다. 키와 API 사용 설정을 확인해 주세요.',
  access_restricted: 'YouTube Data API v3 사용 설정과 이 PC에서 API 키를 사용할 수 있는지 확인해 주세요.',
  credential_storage_failed: '이 PC에 API 키를 저장하지 못했습니다. 다시 연결해 주세요.',
  setup_in_progress: 'API 키 연결이 진행 중입니다. 잠시 후 다시 조회해 주세요.',
  quota_exceeded: 'YouTube API의 조회 할당량을 모두 사용했습니다. 할당량이 갱신된 뒤 다시 시도해 주세요.',
  unsupported_market: 'YouTube가 이 국가의 인기 차트를 제공하지 않습니다.',
  invalid_country: '이 국가로 실시간 차트를 조회할 수 없습니다.',
  upstream_timeout: 'YouTube의 응답이 지연되고 있습니다. 잠시 후 다시 조회해 주세요.',
  upstream_unavailable: 'YouTube에서 차트를 가져오지 못했습니다. 잠시 후 다시 시도해 주세요.',
};

function filterError(code) {
  if (code === 'missing_credentials') return '채널 구독자 수를 조회하려면 실시간 모드에서 YouTube API 키를 연결해 주세요.';
  return liveErrors[code] || '분석 데이터를 가져오지 못했습니다.';
}

function schedulePoll() {
  clearTimeout(liveTimer);
  if (mode === 'live' && nextLiveAt && !document.hidden && !liveRequest) {
    liveTimer = setTimeout(() => loadLive(), Math.max(0, nextLiveAt - Date.now()));
  }
}

function chooseTopic(id) {
  if (activeTopic === id) return;
  activeTopic = id;
  updateChartAddress();
  loadTopicChart();
}

function showTopicResults(previous) {
  const wordList = activeTopicList === 'keywords';
  const verified = activeTopicList === 'verified' && activeFormat === 'video';
  const creatorEdition = activeTopic === 'travel' && activeFormat === 'video';
  el('topicLists').hidden = wordList;
  el('topicLists').querySelector('[data-list="verified"]').hidden = activeFormat !== 'video';
  el('topicLists').querySelector('[data-list="videos"]').textContent = creatorEdition ? '여행 채널 상위 20' : activeFormat === 'video' ? '일반 영상 상위 20' : '영상 순위';
  el('topicOrder').options[0].textContent = verified ? '누적 조회수순' : '기본 순위';
  el('topicOrder').value = topicOrder;
  el('topicChecks').hidden = true;
  const chart = topicChart || previous;
  const counts = verified ? chart?.verifiedCounts : wordList ? chart?.keywordCounts : chart?.counts;
  renderTopicChoices(topicTypes, activeTopic, counts, chooseTopic, wordList ? '개' : '편',!verified && !wordList && activeFormat==='video');
  for (const button of el('topicLists').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.list === (verified ? 'verified' : wordList ? 'keywords' : 'videos')));
  }
  const label = topicTypes.find(t => t.id === activeTopic)?.label || '카테고리';
  const rows = el('topicRows');
  rows.className = wordList ? 'recommendation-list' : 'topic-rows';
  const kind = verified ? ' 확인된 영상' : wordList ? ' 키워드' : creatorEdition ? ' 채널' : ' 인기 영상';
  rows.setAttribute('aria-label', label + kind);
  el('topicHeading').textContent = countryName({ code: active }) + ' ' + label + kind;
  el('topicKeywordHead').hidden = !wordList || !topicChart?.keywords?.length;
  if (topicChart) {
    const total = Object.values(counts ?? {}).filter(n => n > 0).length;
    el('summary').textContent = countryName(topicChart) + (topicChart.countryBasis==='channelRegistration' ? ' 등록 채널' : '') +
      ' · ' + (formatLabels[activeFormat] || '전체 형식') + ' · ' + total + '개 분야' +
      (topicChart.countryVerificationPending ? ' · 등록 국가 확인 대기 '+full.format(topicChart.countryVerificationPending)+'편 제외' : '') +
      (topicChart.archiveKind === 'local' ? ' · 직접 수집 기록' : '');
    const formatCounts = topicChart.formatCounts;
    updateFormatCounts(topicChart.status==='succeeded' && formatCounts ? (verified ? {...formatCounts,video:topicChart.verifiedVideos.length} : formatCounts) : null);
    renderTopicList(topicChart, label, wordList, verified);
    return;
  }
  rows.replaceChildren();
  el('topicPagesTop').hidden = el('topicPagesBottom').hidden = true;
  el('topicTotal').textContent = '';
  el('topicBasis').textContent = topicRequest ? '분야별 목록을 불러오는 중…' : '';
}

async function loadTopicChart() {
  topicRequest?.abort();
  const request = new AbortController();
  topicRequest = request;
  const previous = topicChart;
  topicChart = null;
  const values = new URLSearchParams({ country: active, topic: activeTopic, mode });
  if (topicOrder === 'growth') values.set('order', topicOrder);
  const format = activeFormat;
  if (format) values.set('format', format);
  updateFormatCounts(null);
  if (mode === 'archive' && archiveDay) values.set('date', archiveDay);
  const context = [mode,active,format,topicOrder,mode === 'archive' ? archiveDay : ''].join('/');
  showTopicResults(topicContext === context ? previous : null);
  el('observed').textContent = '—';
  el('observed').removeAttribute('datetime');
  el('summary').textContent = '선택한 국가와 형식의 카테고리를 확인하는 중…';
  el('message').replaceChildren();
  try {
    const response = await fetch('/api/topic-chart?' + values, { signal: request.signal, cache: 'no-store' });
    const data = await response.json();
    if (topicRequest !== request) return;
    setMetadata(data);
    if (!response.ok) { showTopicResults(); throw new Error(data.error); }
    const c = data.chart;
    if (c.code !== active || c.topic !== activeTopic || (c.format || '') !== format || !Array.isArray(c.videos) || !Array.isArray(c.keywords)) throw new Error('upstream_unavailable');
    topicChart = c;
    topicContext = context;
    updateFormatCounts(c.status === 'succeeded' ? c.formatCounts : null);
    if (Array.isArray(c.availableDates)) {
      topicDates = { code: active, days: c.availableDates, at: Date.now() };
      updateCalendar();
    }
    if (c.observedAt) {
      el('observed').textContent = date(c.observedAt, true);
      el('observed').dateTime = c.observedAt;
    }
    showTopicResults();
    return c;
  } catch (error) {
    if (topicRequest !== request) return;
    const needsKey = mode === 'live' && ['missing_credentials','invalid_credentials','access_restricted'].includes(error.message);
    el('liveSetup').hidden = !needsKey;
    el('topicBasis').textContent = '';
    notice(error.message === 'invalid_topic' ? '목록에서 카테고리를 선택해 주세요.' :
      liveErrors[error.message] || '카테고리 기록을 불러오지 못했습니다.', needsKey ? null : loadTopicChart);
  } finally { if (topicRequest === request) topicRequest = null; }
}

async function loadLive(key) {
  clearTimeout(liveTimer);
  liveRequest?.abort();
  const request = new AbortController();
  liveRequest = request;
  nextLiveAt = 0;
  const code = active;
  el('liveSetup').hidden = true;
  el('liveApiKey').value = '';
  el('refreshLive').disabled = true;
  el('refreshLive').setAttribute('aria-busy', 'true');
  if (!liveCountry) el('summary').textContent = countryName({ code }) + '의 YouTube 인기 영상을 조회하는 중…';
  notice(key ? 'API 키를 확인하고 최신 차트를 가져오는 중…' : 'YouTube에서 최신 차트를 가져오는 중…');
  const timeout = setTimeout(() => request.abort(), 90_000);
  try {
    const response = await fetch(key ? '/api/live/credentials' : '/api/live?country=' + encodeURIComponent(code), {
      method: key ? 'POST' : 'GET',
      headers: key ? { 'Content-Type': 'application/json' } : { Accept: 'application/json' },
      body: key ? JSON.stringify({ key, country: code }) : undefined,
      signal: request.signal,
      cache: 'no-store',
    });
    const data = await response.json();
    if (liveRequest !== request) return;
    setMetadata(data);
    if (!response.ok) throw new Error(data.error);
    if (data.country?.code !== code || !Array.isArray(data.country.videos) || !Number.isFinite(Date.parse(data.fetchedAt))) {
      throw new Error('upstream_unavailable');
    }
    liveCountry = { ...data.country, observedAt: data.fetchedAt };
    el('message').replaceChildren();
    if (view === 'topics') { loadTopicChart(); return; }
    applyFilters();
    nextLiveAt = Date.now() + pollingInterval;
  } catch (error) {
    if (liveRequest !== request) return;
    const problem = error.message;
    const needsKey = ['missing_credentials', 'invalid_credentials', 'access_restricted', 'credential_storage_failed'].includes(problem);
    const retryLater = !needsKey && !['quota_exceeded', 'unsupported_market', 'invalid_country','live_unconfigured'].includes(problem);
    const message = liveErrors[problem] || liveErrors.upstream_unavailable;
    notice(message, needsKey ? null : () => loadLive());
    el('message').firstChild.classList.add('notice-error');
    if (view === 'keywords') {
      const archive = node('button', '', countryName({ code }) + ' 수집 기록 보기');
      archive.type = 'button';
      archive.onclick = () => el('archiveMode').click();
      el('message').firstChild.append(archive);
    }
    el('liveSetup').hidden = !needsKey;
    el('summary').textContent = liveCountry
      ? '마지막 실시간 조회 결과 · ' + videos(liveCountry).length + '개'
      : '실시간 조회 결과가 없습니다.';
    if (retryLater) nextLiveAt = Date.now() + pollingInterval;
  } finally {
    clearTimeout(timeout);
    if (liveRequest === request) {
      liveRequest = null;
      el('refreshLive').disabled = false;
      el('refreshLive').removeAttribute('aria-busy');
      schedulePoll();
    }
  }
}

function showMode() {
  clearTimeout(searchTimer);
  el('rankRows').removeAttribute('aria-busy');
  updateFormatCounts(null);
  clearTimeout(liveTimer);
  topicRequest?.abort();
  topicRequest = null;
  topicChart = null;
  cancelFilterRequest();
  retriedChart = false;
  el('analysisFilters').hidden = true;
  liveRequest?.abort();
  liveRequest = null;
  archiveRequest?.abort();
  archiveRequest = null;
  nextLiveAt = 0;
  liveCountry = null;
  const live = mode === 'live';
  document.body.dataset.mode = mode;
  el('archiveCalendar').open = false;
  updateCalendar();
  el('archiveMode').setAttribute('aria-pressed', String(!live));
  el('liveMode').setAttribute('aria-pressed', String(live));
  el('refreshLive').hidden = !live;
  el('refreshLive').disabled = false;
  el('refreshLive').removeAttribute('aria-busy');
  el('refreshLive').title = view === 'topics' ? '선택한 분야를 다시 조회합니다. 같은 결과는 최대 15분간 재사용합니다.' :
    '선택한 국가를 다시 조회합니다. 30초 이내에는 직전 조회 결과가 표시됩니다.';
  el('observedLabel').textContent = live ? 'API 조회 시각' : '기록 시각';
  el('liveSetup').hidden = true;
  el('liveApiKey').value = '';
  el('message').replaceChildren();
  syncView();
  countryMenu();
  clearChart();
  if (view === 'topics') {
    return loadTopicChart();
  } else if (live) {
    loadLive();
  } else if (baseCountry() && Date.now() - archiveCheckedAt < 15 * 60_000) {
    applyFilters();
  } else {
    el('summary').textContent = '수집 기록을 불러오는 중…';
    return loadArchive();
  }
}

function syncView() {
  syncScoreContext();
  const recommend = view === 'keywords';
  el('videoView').setAttribute('aria-pressed', String(view === 'videos'));
  el('topicView').setAttribute('aria-pressed', String(view === 'topics'));
  el('topicSection').hidden = view !== 'topics';
  el('casesView').setAttribute('aria-pressed', String(view === 'cases'));
  el('studioSubscribeLabel').textContent = countryName({ code: active }) + (view === 'topics' ? ' · 이 분야 구독' : ' 브리핑 구독');
  const keywords = inKeywords();
  document.body.dataset.section = keywords ? 'keywords' : 'videos';
  el('sectionName').textContent = keywords ? '키워드' : '동영상';
  el('sectionGlyph').textContent = keywords ? '#' : '▶';
  for (const link of document.querySelectorAll('.brief-nav [data-nav]')) {
    if ((link.dataset.nav === 'keywords') === keywords) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  el('videoTabs').hidden = keywords;
  el('keywordLists').hidden = !keywords;
  for (const button of el('keywordLists').querySelectorAll('button[data-list]')) {
    button.setAttribute('aria-pressed', String(recommend && button.dataset.list === activeKeywordList));
  }
  el('openTopicKeywords').setAttribute('aria-pressed', String(keywords && !recommend));
  const section = view === 'topics' ? (keywords ? '분야별 키워드' : '분야별 영상') : view === 'cases' ? '채널별 제작 사례' : displayingCollected() ? '수집 키워드' :
    recommend ? '추천 키워드' : mode === 'live' ? '실시간 조회수 순위' : '조회수 순위';
  const formatName = formatLabels[activeFormat] || '전체';
  // The headline says what the list is for; the tab title keeps the plain name.
  const kind = {video: '일반 영상', shorts: '쇼츠'}[activeFormat] ?? '영상';
  const [lead, headline] = view === 'topics' ? (keywords ? ['에서', '분야마다 통하는 키워드'] : ['에서', '분야별로 뜨고 있는 영상']) :
    view === 'cases' ? [' 채널은', '이렇게 만들어 떴다'] : displayingCollected() ? ['에서', '뜬 영상에 실제로 쓰인 키워드'] :
    recommend ? ['에서', '다음 영상에 쓸 만한 키워드'] : mode === 'live' ? ['에서', '이 순간 가장 많이 보는 ' + kind] : ['에서', '지금 가장 많이 보는 ' + kind];
  el('countryTitle').textContent = countryName({ code: active }) + lead;
  el('chartTitleLabel').textContent = headline;
  document.title = [countryName({ code: active }), formatName, section].filter(Boolean).join(' ') + ' · Everycoll';
}

function updateChartAddress() {
  const url = new URL(location.href);
  if (url.pathname === '/') url.pathname = '/studio';
  if (view === 'topics') url.searchParams.set('topic', activeTopic);
  else url.searchParams.delete('topic');
  if (view === 'topics' && topicOrder === 'growth') url.searchParams.set('order', topicOrder);
  else url.searchParams.delete('order');
  if (view !== 'videos') url.searchParams.set('view', view);
  else url.searchParams.delete('view');
  if (view === 'topics') url.searchParams.set('list', activeTopicList);
  else if (displayingCollected()) url.searchParams.set('list', activeKeywordList);
  else url.searchParams.delete('list');
  if (mode === 'live' || view === 'keywords') url.searchParams.set('mode', mode);
  else url.searchParams.delete('mode');
  if (mode === 'archive' && archiveDay) url.searchParams.set('date', archiveDay);
  else url.searchParams.delete('date');
  writeStudioAddress(url);
}

for (const link of formatLinks) {
  link.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (activeFormat === link.dataset.chartFormat) return;
    activeFormat = link.dataset.chartFormat;
    writeStudioAddress(new URL(link.href), true);
    retriedChart = false;
    syncView();
    if (view === 'topics') loadTopicChart();
    else applyFilters();
  });
}
window.addEventListener('popstate', () => {
  if (location.search !== studioSearch) location.reload();
});

for (const button of el('keywordLists').querySelectorAll('button[data-list]')) {
  button.onclick = () => {
    if (view === 'keywords' && activeKeywordList === button.dataset.list) return;
    activeKeywordList = button.dataset.list;
    el('recommendationSearch').value = '';
    if (view !== 'keywords') return openView('keywords');
    updateChartAddress();
    syncView();
    applyFilters();
  };
}
el('topicOrder').onchange = () => {
  topicOrder = el('topicOrder').value;
  updateChartAddress();
  loadTopicChart();
};
let reviewRequest;
async function showDailyReview() {
  reviewRequest?.abort();
  const request = new AbortController();
  reviewRequest = request;
  const day = el('reviewDay').value;
  el('reviewTable').hidden = true;
  el('reviewStatus').textContent = '점검 기록을 불러오는 중…';
  try {
    const response = await fetch('/api/collection-review' + (day ? '?date='+encodeURIComponent(day) : ''),{signal:request.signal});
    if (!response.ok) throw new Error();
    const report = await response.json();
    if (reviewRequest !== request) return;
    const latestDay = new Date(Date.now()+9*3600000-86400000).toISOString().slice(0,10);
    el('reviewStatus').textContent = report.day ? report.day + ' (한국시간) · 오전 9시 기본 수집의 국가별 목표 '+full.format(report.countries[0]?.target ?? 1000)+'편. 국가 차트 또는 등록 채널 근거가 있는 고유 영상을 셉니다.' +
      (!day && report.day < latestDay ? ' '+latestDay+' 점검 결과는 아직 확인되지 않았습니다.' : '') :
      '이 날짜의 점검 기록이 없습니다.';
    el('reviewRows').replaceChildren(...report.countries.map(c => {
      const tr = node('tr');
      const status = [c.countryChart ? '국가 차트 확인' : '국가 차트 미확인','분야 '+c.topicCount+'/20',
        c.incompleteRuns ? '미완료 '+c.incompleteRuns+'회' : ''].filter(Boolean).join(' · ');
      const travel = !['KR','JP','IN','TH','ID'].includes(c.code) ? '집중 수집 대상 외' : c.localTravelChannels == null ? '집중 수집 기록 없음' :
        full.format(c.localTravelVideos)+'편 · '+full.format(c.localTravelChannels)+'채널';
      const qualified = c.reviewedTopics ? c.qualifiedTopics+' / '+c.reviewedTopics : '검토 기록 없음';
      const compared = c.comparableTravelVideos == null ? '—' : full.format(c.comparableTravelVideos)+'편';
      for (const value of [countryName(c),count(c.uniqueVideos,full),count(c.verifiedVideos,full),count(c.shortfall,full),qualified,travel,compared,status]) tr.append(node('td','',value));
      return tr;
    }));
    el('reviewTable').hidden = !report.countries.length;
  } catch {
    if (!request.signal.aborted) el('reviewStatus').textContent = '점검 기록을 불러오지 못했습니다.';
  }
}
el('dailyReview').ontoggle = () => { if (el('dailyReview').open) showDailyReview(); };
el('reviewDay').onchange = showDailyReview;
if (location.hash === '#dailyReview') el('dailyReview').open = true;
for (const button of el('topicLists').querySelectorAll('button')) {
  button.onclick = () => {
    if (activeTopicList === button.dataset.list) return;
    activeTopicList = button.dataset.list;
    updateChartAddress();
    showTopicResults();
  };
}
function openView(next, topicList) {
  const sameList = topicList === undefined || topicList === activeTopicList;
  if (view === next && sameList) return;
  const reload = view === 'topics' || next === 'topics';
  view = next;
  if (topicList !== undefined) activeTopicList = topicList;
  updateChartAddress();
  if (reload) { showMode(); return; }
  syncView();
  clearChart();
  applyFilters();
}
for (const button of document.querySelectorAll('.view-switch button[data-view]')) {
  button.onclick = () => openView(button.dataset.view, button.dataset.view === 'topics' && activeTopicList === 'keywords' ? 'verified' : undefined);
}
// The header's two areas switch in place here, without reloading the studio.
for (const link of document.querySelectorAll('.brief-nav [data-nav]')) {
  link.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const keywords = link.dataset.nav === 'keywords';
    if (keywords === inKeywords()) return;
    openView(keywords ? 'keywords' : 'videos');
  });
}
for (const button of document.querySelectorAll('.mode-switch button')) {
  button.onclick = () => {
    if (mode === button.dataset.mode) return;
    mode = button.dataset.mode;
    updateChartAddress();
    showMode();
  };
}
el('refreshLive').onclick = () => view === 'topics' ? loadTopicChart() : loadLive();
el('openTopicView').onclick = () => openView('topics', 'verified');
el('openTopicKeywords').onclick = () => openView('topics', 'keywords');
el('archiveCalendar').addEventListener('toggle', loadCalendarDates);
scoreDay.onfocus = setScoreDayLimit;
scoreDay.onchange = () => {
  const url = new URL(location.href);
  if (scoreDay.value) url.searchParams.set('publishedOn', scoreDay.value);
  else url.searchParams.delete('publishedOn');
  writeStudioAddress(url);
  syncScoreContext();
};
el('clearScoreDay').onclick = () => {
  scoreDay.value = '';
  scoreDay.onchange();
  scoreDay.focus();
};
el('liveSetup').onsubmit = event => {
  event.preventDefault();
  const key = el('liveApiKey').value.trim();
  if (key) loadLive(key);
};
document.addEventListener('visibilitychange', schedulePoll);
el('search').oninput = (e) => {
  query = e.target.value;
  if (!pagedVideos()) return renderRows();
  archiveRequest?.abort();
  archiveRequest = null;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadArchive,180);
};
el('jumpLast').onclick = async () => {
  await videoPages.last();
  el('rankRows').lastElementChild?.querySelector('.rank-row')?.focus();
};
el('backToRanks').onclick = () => videoPages.first();
el('recommendationSearch').oninput = () => {
  if (country()) renderRecommendations(country());
};
el('jumpKeywordLast').onclick = () => {
  keywordPages.last();
  el('recommendationRows').lastElementChild?.querySelector('summary')?.focus();
};
el('backToKeywords').onclick = () => keywordPages.first();
el('allCategories').onclick = () => selectCategory('');
for (const [name, control] of Object.entries(filterControls)) {
  control.onchange = () => {
    if (name === 'category') activeCategory = control.value;
    changeFilters();
  };
}
el('resetFilters').onclick = resetFilters;
const guide = el('dataGuide');
for (const button of document.querySelectorAll('button[data-guide]')) {
  button.onclick = () => {
    const chartGuide = button.dataset.guide === 'chart';
    el('chartGuideBody').hidden = !chartGuide;
    el('scoreGuideBody').hidden = chartGuide;
    el('guideTitle').textContent = chartGuide ? '수집 날짜와 순위 가이드' : '키워드 점수와 근거 가이드';
    if (chartGuide) {
      const base = view === 'topics' ? topicChart : baseCountry();
      const info = el('guideObservation');
      info.hidden = !base?.observedAt;
      if (!info.hidden) {
        info.textContent = countryName(base) + (mode === 'live' ? ' 실시간 조회' : ' 수집 기록') +
          ' · ' + date(base.observedAt, true) + ' · 영상 ' + full.format(base.formatCounts?.all ?? videos(base).length) + '편';
        const coverage = base.chartCoverage;
        if (coverage) {
          const extra = base.pageInfo ? base.pageInfo.categoryOriginCount : videos(base).filter(v=>v.chartOrigin?.type==='category').length;
          info.textContent += '. 국가 차트 ' + coverage.pages + '페이지에서 ' + coverage.returned + '건을 받아 고유 영상 ' +
            coverage.distinctVideos + '편을 확인했습니다.' + (coverage.lastPageHasNext ? '' : ' 마지막 응답에 다음 페이지가 없었습니다.') +
            (extra ? ' 같은 국가의 분야 차트에서 ' + extra + '편을 추가했습니다.' : '');
        }
      }
    }
    guide.showModal();
    guide.scrollTop = 0;
  };
}
el('closeGuide').onclick = () => guide.close();
guide.addEventListener('click', event => { if (event.target === guide) guide.close(); });
el('detailDialog').addEventListener('close', () => {
  comparisonRequest?.abort();
  comparisonRequest = null;
  subscriberRequest?.abort();
  subscriberRequest = null;
});
el('closeDialog').onclick = () => el('detailDialog').close();
el('detailDialog').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) e.currentTarget.close();
});
setMetadata(studioCatalog);
syncFormatLinks();
showMode();
