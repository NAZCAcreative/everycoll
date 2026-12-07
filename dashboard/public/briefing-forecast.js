'use strict';

(() => {
  const get = id => document.getElementById(id);
  if (!get('forecastList')) return;
  const picker = get('forecastCountry'), scope = get('forecastScope');
  const names = new Map();
  const methods = {prospective: '사전 발행', backtest: '과거 재현'};
  const percent = new Intl.NumberFormat('ko-KR', {style: 'percent', maximumFractionDigits: 1});
  const clock = new Intl.DateTimeFormat('ko-KR', {timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
  let pending, selectedDay = null, current = null;
  // The forecast is shown once, complete; until then its place holds a sketch of it.
  const busy = state => get('forecast')?.setAttribute('aria-busy', String(state));

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const short = day => day.slice(5).replace('-', '.');
  const rate = (hits, size) => size > 0 ? percent.format(hits / size) : '—';
  const fraction = (hits, size) => hits.toLocaleString('ko-KR') + ' / ' + size.toLocaleString('ko-KR');

  function showScores() {
    if (!current) return;
    const overall = scope.value === 'overall';
    const label = overall ? '전체 운영 국가' : names.get(current.country);
    get('forecastCaption').textContent = label + ' 최근 30일 성적. 각 비율 아래에 적중 개수와 전체 개수를 표시합니다.';
    const history = current.history ?? [];
    const rows = Object.entries(methods).map(([method, title]) => {
      const entries = overall ? [current.overall?.[method]].filter(Boolean) : history.filter(item => item.method === method);
      const total = key => entries.reduce((sum, item) => sum + Number(item[key] ?? 0), 0);
      const row = make('tr'), heading = make('th', '', title);
      heading.scope = 'row';
      row.append(heading);
      if (!total('size')) {
        const empty = make('td', '', '채점된 기록 없음');
        empty.colSpan = 3;
        row.append(empty);
        return row;
      }
      for (const [part, whole] of [['hits', 'size'], ['baselineHits', 'baselineSize'], ['newHits', 'newTotal']]) {
        const hits = total(part), size = total(whole);
        const cell = make('td', '', rate(hits, size));
        cell.append(make('small', '', size ? fraction(hits, size) : (whole === 'newTotal' ? '새 진입 없음' : '비교 자료 없음')));
        row.append(cell);
      }
      return row;
    });
    get('forecastFigures').replaceChildren(...rows);
  }

  function showDays(history, country) {
    const read = get('forecastRead');
    const idle = history.length ? '날짜 막대를 선택하면 예측한 키워드와 실제 순위를 볼 수 있습니다.' : '채점된 예측이 아직 없습니다.';
    get('forecastAxis').textContent = country + ' 일별 예측 적중률';
    read.textContent = idle;
    get('forecastDays').replaceChildren(...history.map(item => {
      const bar = make('button');
      bar.type = 'button';
      bar.dataset.method = item.method;
      bar.style.setProperty('--h', item.size ? (item.hits / item.size * 100) + '%' : '0%');
      const text = short(item.day) + ' · ' + methods[item.method] + ' · ' + fraction(item.hits, item.size) + ' 적중 (' + rate(item.hits, item.size) + ')';
      bar.setAttribute('aria-label', text + ' 보기');
      bar.setAttribute('aria-pressed', String(item.day === current.targetDay));
      bar.onmouseenter = bar.onfocus = () => { read.textContent = text; };
      bar.onmouseleave = bar.onblur = () => { read.textContent = idle; };
      bar.onclick = () => load(item.day);
      return bar;
    }));
    get('forecastDays').hidden = !history.length;
    get('forecastLegend').hidden = !history.length;
  }

  function movement(item) {
    if (item.previousRank == null) return '전날 순위 밖';
    const change = item.previousRank - item.todayRank;
    return '전날 ' + item.previousRank + '위' + (change > 0 ? ' · ▲' + change : change < 0 ? ' · ▼' + -change : ' · 변동 없음');
  }
  function show(report) {
    const score = report.score, country = names.get(report.country) ?? report.country;
    current = report;
    get('forecastTitle').textContent = short(report.targetDay) + (score ? ' 키워드 예측 결과' : ' 상위 키워드 예상');
    const details = [country, methods[report.method], short(report.baseDay) + ' 차트 기준'];
    if (report.madeAt && Number.isFinite(Date.parse(report.madeAt))) details.push(clock.format(new Date(report.madeAt)) + ' 기록 (한국시간)');
    if (score) {
      details.push('예측 적중 ' + fraction(score.hits, score.size) + '개', '전날 순위 유지 ' + fraction(score.baselineHits, score.baselineSize) + '개',
        score.newTotal ? '새 진입 포착 ' + fraction(score.newHits, score.newTotal) + '개' : '새 진입 없음');
    } else details.push('결과 집계 대기');
    get('forecastNote').textContent = details.join(' · ');
    get('forecastList').replaceChildren(...report.terms.map(item => {
      const line = make('li'), copy = make('div');
      copy.append(make('strong', '', item.term), make('small', '', '기준일 ' + item.todayRank + '위' + (score ? '' : ' · ' + movement(item))));
      line.append(make('b', '', String(item.position).padStart(2, '0')), copy);
      if (score) {
        const hit = item.actualRank != null && item.actualRank <= 20;
        const outcome = hit && item.todayRank > 20 ? '신규 진입 적중' : hit ? '적중' : '빗나감';
        line.append(make('span', 'forecast-mark ' + (hit ? 'hit' : 'miss'), outcome + ' · ' +
          (item.actualRank == null ? '순위 밖' : item.actualRank + '위')));
      }
      return line;
    }));
    showScores();
    showDays(report.history ?? [], country);
    get('forecastBody').hidden = false;
  }
  function clearReport(note) {
    current = null;
    get('forecastBody').hidden = true;
    for (const id of ['forecastList', 'forecastFigures', 'forecastDays']) get(id).replaceChildren();
    get('forecastRead').textContent = get('forecastAxis').textContent = '';
    get('forecastTitle').textContent = '국가별 상위 키워드 예측';
    get('forecastNote').textContent = note;
    get('forecastBack').hidden = !selectedDay;
    get('forecastRetry').hidden = true;
  }
  async function load(day = null) {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    selectedDay = day;
    clearReport('예측을 불러오는 중…');
    busy(true);
    const timeout = setTimeout(() => request.abort(), 45_000);
    try {
      const response = await fetch('/api/keyword-forecast?' + new URLSearchParams({country: picker.value, ...(day && {date: day})}), {signal: request.signal});
      if (!response.ok) throw new Error('unavailable');
      const report = await response.json();
      if (request !== pending) return;
      if (!report.targetDay) return clearReport(day ? '해당 날짜에 열 수 있는 예측이 없습니다.' : '이 나라에는 아직 공개된 예측이 없습니다.');
      if (!Object.hasOwn(methods, report.method)) throw new Error('unavailable');
      show(report);
      if (day) get('forecastTitle').focus();
    } catch {
      if (request !== pending) return;
      clearReport('예측을 불러오지 못했습니다.');
      get('forecastRetry').hidden = false;
    } finally {
      clearTimeout(timeout);
      if (request === pending) busy(false);
    }
  }
  async function countries() {
    clearReport('예측을 불러오는 중…');
    busy(true);
    try {
      const response = await fetch('/api/briefing/options', {signal: AbortSignal.timeout(45_000)});
      if (!response.ok) throw new Error('unavailable');
      const options = await response.json();
      const list = options.countries ?? [];
      picker.replaceChildren(...list.map(item => {
        names.set(item.code, item.name);
        const option = make('option', '', item.name);
        option.value = item.code;
        return option;
      }));
      if (!list.length) {
        busy(false);
        return clearReport('예측을 제공하는 국가가 아직 없습니다.');
      }
      picker.value = names.has('KR') ? 'KR' : list[0].code;
      return load();
    } catch {
      clearReport('국가 목록을 불러오지 못했습니다.');
      get('forecastRetry').hidden = false;
      busy(false);
    }
  }
  picker.onchange = () => load();
  scope.onchange = showScores;
  get('forecastBack').onclick = () => load();
  get('forecastRetry').onclick = () => names.size ? load(selectedDay) : countries();
  countries();
})();
