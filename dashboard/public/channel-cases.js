'use strict';

window.EverycollCases = (() => {
  const box = document.getElementById('channelCases');
  if (!box) return { renderContext() {} };
  const el = (tag, text, cls) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (cls) element.className = cls;
    return element;
  };
  const fmt = new Intl.NumberFormat('ko-KR');
  const time = value => new Date(value).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', hour12: false,
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' KST';
  const errors = {
    invalid_channel: '채널 이름, @핸들 또는 YouTube 채널 주소를 입력해 주세요.',
    channel_not_found: '채널을 찾지 못했습니다. YouTube 채널 페이지의 @핸들이나 주소를 확인해 주세요.',
    missing_credentials: '채널 정보를 읽으려면 실시간 모드에서 YouTube API 키를 연결해 주세요.',
    invalid_credentials: 'YouTube API 키를 확인해 주세요.',
    access_restricted: '이 API 키의 YouTube Data API v3 사용 권한을 확인해 주세요.',
    quota_exceeded: 'YouTube 조회 한도를 모두 사용했습니다. 한도가 갱신되면 다시 조회할 수 있습니다.',
    chart_changed: '표시 중인 차트의 회차가 변경되었습니다. 최신 차트에서 다시 조회해 주세요.',
    rankings_expired: '수집 기록을 갱신한 뒤 다시 조회해 주세요.',
    upstream_timeout: 'YouTube 응답이 늦어지고 있습니다. 잠시 후 다시 조회해 주세요.',
  };
  const heading = el('h2', '비슷한 채널의 제작 사례');
  heading.id = 'caseHeading';
  box.setAttribute('aria-labelledby', heading.id);
  box.classList.add('channel-cases');
  const form = el('form');
  form.id = 'caseChannelForm';
  const label = el('label', '비교 기준 채널');
  label.htmlFor = 'caseChannelInput';
  const input = el('input');
  input.id = label.htmlFor;
  input.type = 'search';
  input.autocomplete = 'off';
  input.placeholder = '채널 이름, @핸들 또는 채널 주소';
  input.maxLength = 512;
  input.required = true;
  const submit = el('button', '사례 찾기', 'case-submit');
  submit.type = 'submit';
  const controls = el('div', undefined, 'case-controls');
  controls.append(input, submit);
  const hint = el('p', undefined, 'case-method');
  hint.id = 'caseInputHint';
  hint.append('채널 이름이 같을 때는 ', termHelp.button('@핸들'), '이나 ', termHelp.button('채널 ID'), '로 구별할 수 있습니다.');
  input.setAttribute('aria-describedby', hint.id);
  form.append(label, controls, hint);
  const status = el('p', undefined, 'case-status');
  status.id = 'caseStatus';
  status.setAttribute('role', 'status');
  const result = el('div');
  result.id = 'caseResults';
  box.replaceChildren(heading, form, status, result);
  let context = null;
  let chartKey = '';
  let submitted = new URL(location.href).searchParams.get('channel') || '';
  input.value = submitted;
  let request = null;
  let resolvedId = null;

  function subscriberText(info) {
    if (info?.status === 'public') return '구독자 ' + fmt.format(info.count) + '명';
    return info?.status === 'hidden' ? '구독자 비공개' : '구독자 수 미제공';
  }
  function link(text, href) {
    const a = el('a', text);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return a;
  }
  function showChoices(choices) {
    status.textContent = '비교할 채널을 선택해 주세요.';
    const list = el('ul', undefined, 'case-choices');
    for (const channel of choices) {
      const li = el('li');
      const button = el('button');
      button.type = 'button';
      button.append(el('strong', channel.title), el('small', [channel.handle || channel.id,
        subscriberText(channel.subscribers)].join(' · ')));
      button.onclick = () => {
        input.value = channel.handle?.startsWith('@') ? channel.handle : channel.id;
        submitInput(input.value, channel.id);
      };
      li.append(button, link('채널 확인', channel.url));
      list.append(li);
    }
    result.replaceChildren(list);
  }
  function matchReason(item, comparison) {
    const selected = comparison.scope.format;
    const format = selected ? ({shorts:'쇼츠',video:'일반 동영상',unknown:'형식 미확인 영상'}[selected]) : '영상';
    const parts = ['기준 채널의 최근 ' + format + ' ' + comparison.sample.count + '편 중 ' +
      item.support + '편과 같은 분야(' + item.category.label + ')'];
    if (comparison.sizeBand) parts.push('같은 구독자 구간(' + comparison.sizeBand + ')');
    if (item.growth) {
      const delta = BigInt(item.growth.increase);
      parts.push(time(item.growth.from) + ' → ' + time(item.growth.to) + ' 조회수 ' + (delta > 0n ? '+' : '') + fmt.format(delta) + '회');
    }
    return parts.join(' · ');
  }
  function videoList(videos, id, comparison) {
    const list = el('ol', undefined, 'case-matches');
    list.id = id;
    for (const item of videos) {
      const li = el('li');
      const action = el('button', undefined, 'case-match');
      action.type = 'button';
      const byline = [item.format?.label, item.channel, item.category?.label, item.subscribers && subscriberText(item.subscribers)].filter(Boolean);
      const text = el('span');
      text.append(el('strong', item.title), el('small', byline.join(' · ')));
      const reason = comparison ? matchReason(item, comparison) : '';
      if (reason) text.append(el('small', reason, 'case-reason'));
      action.append(el('b', videoRankLabel(item), 'case-rank'), text);
      action.onclick = () => {
        const video = context.base.videos.find(v => v.videoId === item.videoId);
        if (video && context.openVideo) context.openVideo(video, reason);
        else window.open('https://www.youtube.com/watch?v=' + encodeURIComponent(item.videoId), '_blank', 'noopener,noreferrer');
      };
      li.append(action, window.EverycollCandidates.button(item));
      list.append(li);
    }
    return list;
  }
  function showChartExamples(base) {
    const examples = [], channels = new Set();
    for (const video of base.videos) {
      const channel = video.channelId || video.channel || video.videoId;
      if (!video.videoId || channels.has(channel)) continue;
      channels.add(channel);
      examples.push(video);
      if (examples.length === 4) break;
    }
    if (!examples.length) {
      const reason = { failed: '차트를 수집하지 못했습니다.', running: '차트를 수집하고 있습니다.',
        unsupported: '차트가 제공되지 않습니다.' }[base.status] || '차트에 표시할 영상이 없습니다.';
      result.replaceChildren(el('p', countryName(base) + ' ' + reason, 'case-empty'));
      return;
    }
    result.replaceChildren(el('h3', countryName(base) + ' 차트에서 수집한 영상'), videoList(examples, 'caseExamples'));
  }
  function showMatches(data) {
    const { channel, sample, scope, matches, sizeBand } = data;
    const country = countryName({ code: scope.country });
    const identity = el('div', undefined, 'case-profile');
    if (channel.thumbnail) {
      const img = el('img');
      img.alt = '';
      img.src = channel.thumbnail;
      img.width = img.height = 44;
      img.referrerPolicy = 'no-referrer';
      identity.append(img);
    }
    const info = el('div');
    info.append(link(channel.title, channel.url), el('small', [channel.handle, subscriberText(channel.subscribers),
      '채널 조회 ' + time(data.profileObservedAt)].filter(Boolean).join(' · ')));
    identity.append(info);
    const sampleDetails = el('details', undefined, 'case-sample');
    const topics = sample.categories.map(c => c.label + ' ' + c.count + '편').join(' · ');
    sampleDetails.append(el('summary', '최근 공개 영상 ' + sample.count + '편' + (topics ? ' · ' + topics : '')));
    const sourceList = el('ul');
    for (const v of sample.videos) {
      const li = el('li');
      li.append(link(v.title, 'https://www.youtube.com/watch?v=' + encodeURIComponent(v.id)), el('small', [v.format?.label, v.category].filter(Boolean).join(' · ')));
      sourceList.append(li);
    }
    sampleDetails.append(sourceList);
    const summary = el('p', '', 'case-scope');
    summary.textContent = country + ' 차트 ' + scope.videoCount + '편 (' + time(scope.observedAt) + ')에서 ' +
      (sizeBand ? '같은 분야·구독자 구간(' + sizeBand + ')인 ' : '최근 영상의 분야가 같은 ') +
      data.matchCount + '개 채널을 찾았습니다.' + (sizeBand ? '' : ' 공개 구독자 수를 확인할 수 없어 제작 분야로 비교했습니다.');
    result.replaceChildren(identity);
    if (sample.count) result.append(sampleDetails);
    if (!matches.length) {
      const message = !sample.count && scope.format ? '이 채널의 최근 공개 영상 표본에 선택한 형식이 없습니다.' :
        !sample.count ? '최근 공개 영상 표본이 없어 제작 분야를 비교할 수 없습니다.' :
        !sample.categories.length ? '최근 영상에서 비교할 제작 분야를 확인할 수 없습니다.' :
        scope.videoCount === 0 ? '이 국가 회차에는 비교할 영상이 없습니다.' :
        sizeBand && data.candidateChannelCount ? '이 차트에는 같은 분야에서 구독자 구간까지 확인된 채널이 없습니다.' :
        '선택한 국가 차트에 이 채널과 제작 분야가 같은 다른 채널이 없습니다.';
      result.append(summary, el('p', message, 'case-empty'));
      status.textContent = '채널 분석 완료';
      return;
    }
    result.append(summary);
    result.append(el('small', '채널당 대표 영상 1편 · 최근 영상에서 자주 다룬 분야' +
      (sizeBand ? ', 구독자 수 차이' : '') + ', 원래 차트 순위 순 · 최대 12편', 'case-method'), videoList(matches, 'caseMatches', data));
    status.textContent = '채널 분석 완료';
  }
  async function lookup() {
    request?.abort();
    request = null;
    result.replaceChildren();
    result.removeAttribute('aria-busy');
    status.replaceChildren();
    if (!context?.base) return;
    if (!submitted) return showChartExamples(context.base);
    const current = new AbortController();
    request = current;
    status.textContent = 'YouTube 채널과 최근 공개 영상을 확인하는 중…';
    result.setAttribute('aria-busy', 'true');
    const { base, mode } = context;
    const query = new URLSearchParams({ input: resolvedId || submitted, country: base.code, mode });
    if (context.format) query.set('format', context.format);
    if (mode === 'archive' && base.archiveDate) query.set('date', base.archiveDate);
    if (base.observedAt) query.set('observedAt', base.observedAt);
    try {
      const response = await fetch('/api/channel-cases?' + query, { signal: current.signal, cache: 'no-store' });
      const data = await response.json();
      if (request !== current) return;
      if (!response.ok) throw new Error(data.error);
      if (data.kind === 'choices') showChoices(data.choices);
      else if (data.kind === 'cases' && data.scope.country === base.code &&
        (!base.observedAt || Date.parse(data.scope.observedAt) === Date.parse(base.observedAt))) {
        resolvedId = data.channel.id;
        showMatches(data);
      } else throw new Error('chart_changed');
    } catch (error) {
      if (request !== current) return;
      status.textContent = errors[error.message] || '채널 정보를 불러오지 못했습니다. 다시 조회해 주세요.';
      showChartExamples(base);
      if (['chart_changed', 'rankings_expired'].includes(error.message)) {
        const retry = el('button', '차트 새로고침', 'rank-jump');
        retry.type = 'button';
        retry.onclick = () => context.refreshChart ? context.refreshChart() : location.reload();
        status.append(' ', retry);
      }
    } finally {
      if (request === current) {
        request = null;
        result.removeAttribute('aria-busy');
      }
    }
  }
  function submitInput(value, id) {
    submitted = value.trim();
    resolvedId = id || null;
    const url = new URL(location.href);
    if (submitted) url.searchParams.set('channel', id || submitted);
    else url.searchParams.delete('channel');
    writeStudioAddress(url);
    lookup();
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    submitInput(input.value);
  });
  input.addEventListener('input', () => {
    if (!input.value && submitted) submitInput('');
  });
  return {
    renderContext(next) {
      context = next;
      const key = next?.base ? [next.mode, next.base.code, next.base.observedAt, next.format].join('|') : '';
      submit.disabled = !next?.base;
      if (key === chartKey) return;
      chartKey = key;
      lookup();
    },
  };
})();
