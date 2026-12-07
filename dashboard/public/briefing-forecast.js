'use strict';

// Tomorrow's expected keywords for a country, and how earlier forecasts turned out.
(() => {
  const get = id => document.getElementById(id);
  if (!get('forecastList')) return;
  const full = new Intl.NumberFormat('ko-KR');
  const picker = get('forecastCountry');
  const names = new Map();
  let pending, latest = null;
  // The forecast is shown once, complete; until then its place holds a sketch of it.
  const busy = state => get('forecast')?.setAttribute('aria-busy', String(state));

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const today = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  const short = day => day.slice(5).replace('-', '.');
  const rate = (hits, size) => size > 0 ? Math.round(hits / size * 100) + '%' : '—';

  function movement(item) {
    if (item.previousRank == null) return '전날 순위 밖';
    const change = item.previousRank - item.todayRank;
    return '전날 ' + item.previousRank + '위' + (change > 0 ? ' · ▲' + change : change < 0 ? ' · ▼' + -change : ' · 변동 없음');
  }
  function show(report) {
    const scored = Boolean(report.score), now = today();
    const label = report.targetDay > now ? '내일' : report.targetDay === now ? '오늘' : short(report.targetDay);
    get('forecastTitle').textContent = scored ? short(report.targetDay) + ' 예측 결과' : label + ' 뜰 키워드 예상';
    const history = report.history ?? [];
    const hits = history.reduce((sum, item) => sum + item.hits, 0), size = history.reduce((sum, item) => sum + item.size, 0);
    get('forecastNote').textContent = (names.get(report.country) ?? report.country) + ' · ' + short(report.baseDay) + ' 수집 순위로 예측' +
      (scored ? ' · 20개 중 ' + report.score.hits + '개가 실제 상위 20위에 들었습니다.' : ' · ' + short(report.targetDay) + ' 수집 후 결과를 확인합니다.');
    get('forecastBack').hidden = !scored;
    get('forecastList').replaceChildren(...report.terms.map(item => {
      const line = make('li'), copy = make('div');
      copy.append(make('strong', '', item.term), make('small', '', '기준일 ' + item.todayRank + '위' + (scored ? '' : ' · ' + movement(item))));
      line.append(make('b', '', String(item.position).padStart(2, '0')), copy);
      if (scored) {
        const hit = item.actualRank != null && item.actualRank <= 20;
        line.append(make('span', 'forecast-mark ' + (hit ? 'hit' : 'miss'),
          (hit ? '적중' : '빗나감') + ' · 실제 ' + (item.actualRank == null ? '순위 밖' : item.actualRank + '위')));
      }
      return line;
    }));
    const overall = report.overall ?? {};
    const tiles = [['이 나라 적중률', rate(hits, size), history.length ? '최근 ' + history.length + '일' : '측정 전'],
      ['전체 국가 적중률', rate(overall.hits, overall.size), overall.days ? '최근 ' + overall.days + '일' : '측정 전']];
    get('forecastFigures').replaceChildren(...tiles.map(([name, value, detail]) => {
      const tile = make('div'), figure = make('dd', '', value);
      figure.append(make('small', '', detail));
      tile.append(make('dt', '', name), figure);
      return tile;
    }));
    const idle = history.length ? '막대를 누르면 그날의 예측과 실제 순위를 볼 수 있습니다.' : '결과가 확인된 예측이 아직 없습니다.';
    get('forecastRead').textContent = idle;
    get('forecastDays').replaceChildren(...history.map(item => {
      const bar = make('button');
      bar.type = 'button';
      bar.style.setProperty('--h', (item.size ? item.hits / item.size * 100 : 0).toFixed(1) + '%');
      const text = short(item.day) + ' · 20개 중 ' + item.hits + '개 적중 (' + rate(item.hits, item.size) + ')';
      bar.setAttribute('aria-label', text + ' 보기');
      bar.setAttribute('aria-pressed', String(scored && item.day === report.targetDay));
      bar.onmouseenter = bar.onfocus = () => { get('forecastRead').textContent = text; };
      bar.onmouseleave = bar.onblur = () => { get('forecastRead').textContent = idle; };
      bar.onclick = () => load(item.day);
      return bar;
    }));
  }
  async function load(day) {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    get('forecastNote').textContent = '예측을 불러오는 중…';
    busy(true);
    try {
      const response = await fetch('/api/keyword-forecast?' + new URLSearchParams({country: picker.value, ...(day && {date: day})}), {signal: request.signal});
      if (!response.ok) throw new Error('unavailable');
      const report = await response.json();
      if (request !== pending) return;
      if (!report.targetDay) {
        get('forecastNote').textContent = '이 나라는 아직 예측할 수집 기록이 없습니다.';
        get('forecastList').replaceChildren();
        return;
      }
      if (!day) latest = report;
      show(report);
    } catch {
      if (!request.signal.aborted) get('forecastNote').textContent = '예측을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.';
    } finally {
      if (request === pending) busy(false);
    }
  }
  picker.onchange = () => load();
  get('forecastBack').onclick = () => latest ? show(latest) : load();
  fetch('/api/briefing/options').then(response => response.ok ? response.json() : null).then(options => {
    const countries = options?.countries ?? [];
    for (const item of countries) names.set(item.code, item.name);
    picker.replaceChildren(...countries.map(item => {
      const option = make('option', '', item.name);
      option.value = item.code;
      return option;
    }));
    if (names.has('KR')) picker.value = 'KR';
    if (countries.length) load();
    else { busy(false); get('forecastNote').textContent = '예측을 불러오지 못했습니다.'; }
  }).catch(() => { busy(false); get('forecastNote').textContent = '예측을 불러오지 못했습니다.'; });
})();
