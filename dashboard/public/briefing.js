'use strict';

(() => {
  const get = id => document.getElementById(id);
  const countrySelect = get('previewCountry');
  const topicSelect = get('previewTopic');
  const picks = [...get('previewPicks').querySelectorAll('button')];
  const ranks = get('previewRanks');
  const panel = get('previewEvidence');
  const studioLinks = document.querySelectorAll('[data-preview-studio]');
  const knownTopics = new Map(picks.map(button => [button.dataset.topic, button.textContent]));
  const cache = new Map();
  const kstTime = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  let country = 'KR', topic = 'gaming', selectedDay = '', request, chart;

  function newElement(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  // The list is shown once, complete; until then its place holds a sketch of it.
  function busy(state) {
    for (const id of ['preview','previewResult']) get(id).setAttribute('aria-busy',String(state));
  }

  function setCatalog(countries, topics) {
    if (!Array.isArray(countries) || !Array.isArray(topics)) return;
    countrySelect.replaceChildren(...countries.map(c => new Option(c.name, c.code)));
    countrySelect.value = country;
    topics.forEach(t => knownTopics.set(t.id,t.label));
    topicSelect.replaceChildren(new Option('전체 분야',''), ...topics.map(t => new Option(t.label,t.id)));
    topicSelect.value = picks.some(b => b.dataset.topic === topic) ? '' : topic;
  }

  async function loadCatalog() {
    try {
      const { countries, topics } = await readBriefingOptions();
      if (countries.length && !countries.some(item => item.code === country)) country = countries[0].code;
      setCatalog(countries, topics);
    } catch { /* The edition response also carries the country and topic choices. */ }
  }

  function updateStudioLinks(day) {
    for (const link of studioLinks) {
      const url = new URL(link.href);
      url.searchParams.set('country', country);
      if (day) url.searchParams.set('date', day);
      else url.searchParams.delete('date');
      if (url.searchParams.get('view') === 'topics') url.searchParams.set('topic', topic);
      link.href = url.href;
    }
    const name = countrySelect.selectedOptions[0]?.textContent || country;
    get('previewRankingsLabel').textContent = name + ' 전체 영상 순위';
    get('previewRecommendationLabel').textContent = name + ' 추천 키워드 보기';
  }

  function selectPreview(index) {
    const item = chart?.keywords?.[index];
    const video = item ? chart.videos.find(v => v.rank === item.bestRank) : chart?.verifiedPreview?.[index];
    const buttons = ranks.querySelectorAll('button');
    buttons.forEach((button,i) => button.setAttribute('aria-pressed',String(i === index)));
    panel.hidden = !video || !/^[a-zA-Z0-9_-]{11}$/.test(video.videoId);
    if (panel.hidden) return;
    get('previewSource').textContent = item ? item.term + ' · 근거 영상' : '분야가 확인된 영상';
    get('previewVideoTitle').textContent = video.title;
    get('previewCandidate').replaceChildren(window.EverycollCandidates.button(video));
    get('previewChannel').textContent = [video.format?.label, video.channel, video.operatorLabel, video.categoryBasis || video.chartOrigin?.basis].filter(Boolean).join(' · ');
    get('previewChannel').title = video.topicCheckedAt ? 'YouTube 주제 추가 확인 ' +
      new Date(video.topicCheckedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) + ' KST' : '';
    get('previewVideo').href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(video.videoId);
    const img = get('previewThumb');
    img.hidden = !video.thumbnail;
    img.onerror = () => { img.hidden = true; };
    if (video.thumbnail) img.src = video.thumbnail;
    else img.removeAttribute('src');
    panel.classList.remove('is-updated');
    requestAnimationFrame(() => panel.classList.add('is-updated'));
  }

  function render(data) {
    chart = data;
    const words = chart.keywords.slice(0,3);
    const examples = !words.length && chart.status==='succeeded' ? (chart.verifiedPreview ?? []).slice(0,3) : [];
    const verifiedCount = chart.status==='succeeded' ? chart.verifiedCount ?? chart.sample?.eligibleVideos ?? 0 : 0;
    const topicName = knownTopics.get(topic) || '분야별';
    get('previewListTitle').textContent = topicName + (examples.length ? ' 확인된 영상' : ' 키워드');
    get('previewVerified').hidden = !verifiedCount;
    get('previewVerifiedLabel').textContent = '확인된 영상 '+verifiedCount.toLocaleString('ko-KR')+'편 전체 보기';
    get('previewAll').hidden = get('previewScoreHelp').hidden = !words.length;
    ranks.setAttribute('aria-label',examples.length ? '확인된 영상 미리보기' : '키워드 상위 3개');
    const day = selectedDay || chart.archiveDate;
    const days = chart.availableDates || [];
    const calendar = get('previewArchiveDay');
    calendar.value = day || '';
    get('previewArchiveDays').replaceChildren(...days.map(d => new Option(d,d)));
    updateStudioLinks(day);
    const observed = Date.parse(chart.observedAt);
    get('previewDate').textContent = day ? day.replaceAll('-','.') + (Number.isFinite(observed) ? ' ' + kstTime.format(observed) : '') + ' · 한국 시간' +
      (chart.status === 'succeeded' ? ' · 확인된 일반 영상 ' + verifiedCount + '편 · 발행 키워드 ' + chart.keywordCount + '개' : '') +
      (chart.archiveKind === 'local' ? ' · 직접 수집 기록' : '') + (chart.channelSearchUnavailable ? ' · 일부 수집' : '') : '';
    get('previewStatus').hidden = words.length > 0;
    if (!words.length) get('previewStatus').textContent = ({outside_focus:'여행 채널 집중 수집 대상은 한국·일본·인도·태국·인도네시아입니다.',
      insufficient:'오늘 표본은 분야별 순위 발행 기준에 미달했습니다.',partial:'일부 수집만 완료되어 키워드 발행을 보류했습니다.'})[chart.sample?.state] || ({failed:'이 분야는 수집에 실패했습니다.',
      classification_pending:'이전 기준으로 발행한 기록입니다. 분야 근거를 확인한 뒤 키워드를 표시합니다.',
      running:'이 분야를 수집하고 있습니다.',unsupported:'이 국가에서는 해당 차트를 제공하지 않습니다.'})[chart.status] || '이 날짜에는 이 분야의 키워드 기록이 없습니다.';
    ranks.replaceChildren(...(words.length ? words : examples).map((entry,index) => {
      const li = newElement('li');
      const button = newElement('button','preview-rank');
      button.type = 'button';
      button.setAttribute('aria-controls','previewEvidence');
      const meta = words.length ? '영상 ' + entry.videoCount + '편 · 채널 ' + entry.channelCount + '곳' +
        (entry.performance?.score != null ? ' · 성과 ' + entry.performance.score + '점' : '') : entry.channel;
      button.append(newElement('span','preview-num',String(index+1).padStart(2,'0')),newElement('strong','preview-keyword',words.length ? entry.term : entry.title),
        newElement('span','preview-meta',meta),newElement('span','preview-arrow','→'));
      button.lastElementChild.setAttribute('aria-hidden','true');
      button.onclick = () => selectPreview(index);
      li.append(button);
      return li;
    }));
    if (words.length || examples.length) selectPreview(0);
    busy(false);
  }

  async function load({reload = false} = {}) {
    request?.abort();
    const current = new AbortController();
    request = current;
    document.body.dataset.previewTopic = topic;
    document.body.dataset.previewCountry = country;
    picks.forEach(b => b.setAttribute('aria-pressed',String(b.dataset.topic === topic)));
    topicSelect.value = picks.some(b => b.dataset.topic === topic) ? '' : topic;
    get('previewFlag').src = '/flags/' + country.toLowerCase() + '.png';
    get('previewListTitle').textContent = (knownTopics.get(topic) || '분야별') + ' 키워드';
    updateStudioLinks(selectedDay);
    ranks.replaceChildren(); panel.hidden = true; chart = null;
    get('previewVerified').hidden = get('previewAll').hidden = get('previewScoreHelp').hidden = true;
    get('previewDate').textContent = '';
    get('previewStatus').hidden = false;
    get('previewStatus').textContent = '분야별 키워드를 불러오는 중…';
    busy(true);
    const key = [country,topic,selectedDay].join('/');
    if (reload) cache.delete(key);
    const cached = cache.get(key);
    if (cached && Date.now() < cached.until) { render(cached.chart); return; }
    try {
      const res = await fetch('/api/briefing/edition?' + new URLSearchParams({country,topic,...(selectedDay && {date:selectedDay})}),{signal:current.signal});
      const data = await res.json();
      if (request !== current) return;
      setCatalog(data.countries,data.videoTopics);
      if (!res.ok || data.chart?.code !== country || data.chart?.topic !== topic || !Array.isArray(data.chart.keywords)) throw new Error();
      // Older database editions can carry the verified count without individual
      // previews. Use the matching archive observation for the public home page.
      if (data.chart.status==='succeeded' && !data.chart.keywords.length && !data.chart.verifiedPreview?.length &&
          data.chart.sample?.eligibleVideos && data.chart.archiveDate && data.chart.scheduledFor) {
        try {
          const search = new URLSearchParams({country,topic,date:data.chart.archiveDate,mode:'archive',format:'video'});
          const response = await fetch('/api/topic-chart?'+search,{signal:current.signal});
          const source = response.ok && (await response.json()).chart;
          if (source?.status==='succeeded' && source.code===country && source.topic===topic && source.archiveDate===data.chart.archiveDate &&
              Date.parse(source.scheduledFor)===Date.parse(data.chart.scheduledFor) && Array.isArray(source.verifiedVideos)) {
            data.chart.verifiedPreview = source.verifiedVideos.slice(0,3);
            data.chart.verifiedCount = source.verifiedVideos.length;
          }
        } catch { /* The edition can still link to its dated collection. */ }
        if (request !== current) return;
      }
      const until = Math.min(Date.now()+(data.chart.status === 'succeeded' ? 60_000 : 10_000),Date.parse(data.chart.validUntil) || Infinity);
      if (cache.size >= 20) cache.delete(cache.keys().next().value);
      cache.set(key,{chart:data.chart,until});
      render(data.chart);
    } catch {
      if (request !== current) return;
      busy(false);
      get('previewStatus').textContent = '브리핑 기록을 불러오지 못했습니다.';
      const retry = newElement('button','','다시 불러오기'); retry.type = 'button'; retry.onclick = load;
      get('previewStatus').append(retry);
    }
  }
  for (const b of picks) b.onclick = () => { if (topic !== b.dataset.topic) { topic=b.dataset.topic; load(); } };
  countrySelect.onchange = () => { country=countrySelect.value; load(); };
  get('previewArchiveDay').onchange = event => { selectedDay=event.target.value; load(); };
  get('previewLatest').onclick = () => {
    selectedDay = '';
    get('previewArchiveDay').value = '';
    load({reload:true});
  };
  topicSelect.onchange = () => { if (topicSelect.value) { topic=topicSelect.value; load(); } };
  ranks.onkeydown = event => {
    const buttons = [...ranks.querySelectorAll('button')];
    const i = buttons.indexOf(event.target);
    if (i < 0 || !['ArrowDown','ArrowUp','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length-1 :
      (i + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next].focus(); selectPreview(next);
  };
  onBriefingTabOpen('preview', async () => { await loadCatalog(); load(); });
})();
