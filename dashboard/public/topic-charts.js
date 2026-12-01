'use strict';

function renderTopicChoices(topics, selected, counts, choose, unit, countTravelChannels) {
  const box = el('topicChoices');
  const focused = box.contains(document.activeElement) && document.activeElement.dataset.topic;
  const available = topics;
  box.hidden = !available.length;
  box.replaceChildren(...available.map(({ id, label }) => {
    const button = node('button', 'topic-choice', label);
    button.type = 'button';
    button.dataset.topic = id;
    button.setAttribute('aria-pressed', String(id === selected));
    button.setAttribute('aria-controls', 'topicRows');
    button.append(node('small', '', counts?.[id] == null ? '미확인' : counts[id] + (id==='travel' && countTravelChannels ? '채널' : unit)));
    button.onclick = () => choose(id);
    return button;
  }));
  if (focused) [...box.children].find(b => b.dataset.topic === focused)?.focus({ preventScroll: true });
}

function renderTopicList(chart, label, wordList, verified) {
  const rows = el('topicRows');
  const data = verified ? chart.verifiedVideos : chart.videos;
  const policy = chart.sample;
  const travel = policy?.kind === 'channels';
  const creators = travel && !verified;
  const page = topicPages.slice(wordList ? chart.keywords : data,
    [mode,chart.code,chart.topic,chart.archiveDate,chart.observedAt,chart.ranking,chart.format,verified,wordList].join('/'));
  const checks = el('topicChecks');
  const statuses = {included:'분야 후보 확인',unchecked:'확인 미완료',country_unverified:'등록 국가 미확인',
    no_recent_upload:'최근 28일 공개 업로드 없음',no_eligible_video:'분류·공개 조건을 충족한 영상 없음'};
  checks.hidden = !chart.channelChecks?.length;
  checks.textContent = (chart.channelChecks ?? []).map(c => c.name + ' · ' +
    (data.some(v => v.channelId === c.id) ? '현재 목록에 포함' : statuses[c.status])).join(' / ');
  el('topicTotal').textContent = chart.status !== 'succeeded' || (chart.regionalUnavailable && !data.length) ? '' :
    verified ? full.format(data.length)+'편 · '+full.format(new Set(data.map(v=>v.channelId)).size)+'채널' :
    wordList ? '키워드 ' + chart.keywords.length + '개' : creators ? data.length+'채널 · 최대 20채널' :
      (formatLabels[chart.format] || '전체 형식') + ' ' + data.length + '편 · 최대 '+chart.videoTarget+'편';
  const quality = policy?.state==='outside_focus' ? '여행 채널 집중 수집 국가는 한국·일본·인도·태국·인도네시아입니다.' :
    verified ? [travel && '최근 28일 현지 채널의 여행 영상입니다.',
      travel && policy.contentHeldVideos && '여행 내용 근거가 부족한 '+policy.contentHeldVideos+'편은 보류했습니다.',
      policy?.state==='insufficient' && data.length && '오늘 표본은 분야 순위 발행 기준에 미달했습니다.'].filter(Boolean).join(' ') :
    creators ? '최근 28일 현지 채널 '+policy.eligibleChannels+'곳의 일반 영상 '+policy.eligibleVideos+'편에서 여행 근거를 확인했습니다. 채널별 대표 영상 한 편을 표시합니다.' +
      (policy.contentHeldVideos ? ' 여행기·목적지 정보·현지 행사 근거가 부족한 '+policy.contentHeldVideos+'편은 보류했습니다.' : '') +
      (policy.state==='qualified' ? '' : policy.state==='partial' ? ' 일부 수집 결과입니다.' : ' 오늘 확보한 채널 수가 목표보다 적습니다.') :
    policy ? '상위 후보 '+policy.topVideos+'편 · '+policy.topChannels+'채널 · 한 채널 최다 '+policy.largestChannel+'편. ' +
      (policy.state==='qualified' ? '일반 영상 공개 기준을 충족했습니다.' : policy.state==='partial' ? '수집 미완료로 순위 발행을 보류했습니다.' :
      '국가·분야·조회수가 확인된 20편, 10채널 이상, 한 채널 5편 이하일 때 순위를 발행합니다.') : '';
  const official = data.filter(v => v.chartOrigin?.type === 'category').length;
  const local = data.filter(v => v.chartOrigin?.type === 'channelSearch').length;
  const uploads = data.filter(v => v.chartOrigin?.type === 'channelFeed').length;
  const coverage = countryName(chart) + ' · 공식 분야 차트 ' + official + '편 · 국가 차트에서 분류 ' + (data.length - official - local - uploads) + '편' +
    (local ? ' · 등록 국가를 확인한 채널의 분야별 검색 ' + local + '편' : '') +
    (uploads ? ' · 등록 국가를 확인한 채널의 최근 업로드 ' + uploads + '편' : '') +
    (chart.regionalObservedAt ? ' (국가 차트 관측 ' + date(chart.regionalObservedAt, true) + ')' : '');
  const checked = chart.regionalTopicCoverage;
  const sample = chart.channelSearchUnavailable ? (chart.channelSearchError === 'source_quota' ?
    ' API 할당량 제한으로 일부 수집만 완료했습니다.' : ' 분야별 채널 조회를 완료하지 못해 현재 확인된 영상만 표시합니다.') :
    chart.regionalUnavailable ? (data.length ? ' 국가 차트 기록을 불러오지 못해 대조할 수 있는 영상만 표시합니다.' : '') :
    checked?.total ? ' 국가 차트 전체 ' + count(checked.total, full) + '편 중 ' + count(checked.withTopics, full) +
    '편에 공개 주제가 있고, 그중 ' + count(checked.withSubject, full) + '편에 ' + label + ' 주제가 있습니다.' : '';
  const empty = chart.ranking === 'growth' ? (chart.comparedVideos ? '비교한 영상에서 조회수 증가가 관측되지 않았습니다.' :
    '선택한 조건에서 전날과 당일의 공개 조회수를 비교할 수 있는 영상이 없습니다.') :
    chart.regionalUnavailable ? '국가 차트 원본을 불러오지 못해 이 분야의 영상 수를 확인할 수 없습니다.' :
    checked && !checked.total ? '이 수집일에 대조할 국가 차트 기록이 없습니다.' :
    countryName(chart) + ' ' + (chart.format ? label + ' 차트에서 ' + formatLabels[chart.format] + ' 형식으로 확인된 영상이 없습니다.' :
    '차트에서 ' + label + ' 분류 근거가 확인된 영상이 없습니다.');
  const status = chart.status === 'failed' ? '이 날짜의 분야 수집에 실패했습니다.' :
    chart.status === 'running' ? '선택한 분야를 수집하고 있습니다.' :
    chart.status === 'unsupported' ? '이 국가에서는 해당 분야 차트를 제공하지 않습니다.' : '이 날짜에는 이 분야의 수집 기록이 없습니다.';
  if (wordList) {
    const words = chart.keywords;
    const source = words.some(item => item.tagCount > 0) ? '제목·업로더 태그' : '제목';
    const basis = chart.status !== 'succeeded' ? status : !data.length ? empty : !words.length ? '이 분야 영상에서 확인된 키워드가 없습니다.' :
      coverage + '. ' + source + '에서 확인한 표현을 채널 수 순으로 표시합니다. 키워드를 누르면 근거 영상을 볼 수 있습니다.';
    el('topicBasis').replaceChildren(termHelp.annotate([quality,(!policy || words.length) && basis,sample].filter(Boolean).join(' '), '국가 차트에서 분류', '업로더 태그', '근거 영상'));
    const byRank = new Map(data.map(v => [v.rank, v]));
    rows.replaceChildren(...page.map(item => keywordRow(chart, item, byRank, true, { category: label, format: chart.format })));
    return;
  }
  const ranking = chart.ranking === 'growth' ? (chart.comparedVideos ? '전날과 12~36시간 간격으로 관측한 ' + chart.comparedVideos +
    '편을 비교했습니다. 전체 조회수 증가량을 24시간으로 환산한 순서입니다.' : '비교에는 12~36시간 간격의 관측 두 건이 필요합니다.') :
    verified ? '영상 전체 누적 조회수순입니다.' :
    chart.ranking === 'views' ? '수집한 후보의 영상 전체 누적 조회수순입니다. 채널 검색과 업로드는 최근 28일이 대상입니다.' :
    '공식 분야 차트와 국가 차트의 원본 순서입니다.';
  const basis = chart.status !== 'succeeded' ? status : (data.length ? coverage : empty) + ' ' + ranking;
  const explain = policy && (!verified || policy.state==='outside_focus') && !data.length && chart.ranking !== 'growth' && chart.status==='succeeded' ? '' : basis;
  el('topicBasis').replaceChildren(termHelp.annotate([quality,explain,sample].filter(Boolean).join(' '), '국가 차트에서 분류'));
  rows.replaceChildren(...page.map(v => {
    const row = node('li');
    const link = node('a', 'topic-row');
    link.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(v.videoId);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const info = node('span', 'row-words');
    const source = videoRankLabel(v, true);
    const meta = node('span', 'row-meta');
    const checkedAt = v.chartOrigin?.topicCheckedAt;
    const content = travel && v.chartOrigin?.travelContent;
    const contentSource = content && ({title:'제목',description:'영상 설명',titleAndTag:'제목·목적지 태그'}[content.source]);
    const detail = contentSource && contentSource+' ‘'+content.term+'’';
    meta.append(formatBadge(v), node('span', '', [source, v.chartOrigin?.basis, detail && !v.chartOrigin.basis.includes(detail) && detail, creators ? v.title : v.channel, v.operatorLabel,
      v.growth && (date(v.growth.from,true) + ' → ' + date(v.growth.to,true) + ' 관측 증가 ' + count(v.growth.increase,full) + '회'),
      checkedAt && '주제 추가 확인 ' + date(checkedAt, true)].filter(Boolean).join(' · ')));
    info.append(node('span', 'row-title', creators ? v.channel : v.title), meta);
    const stat = node('span', 'row-stat', v.views == null ? '미제공' : count(v.views) + '회');
    stat.title = v.views == null ? '공개 조회수 미제공' : '영상 전체 누적 조회수 ' + count(v.views, full) + '회 · ' + date(v.observedAt ?? chart.observedAt,true);
    if (v.growth) stat.textContent = '+' + count(v.growth.perDay) + '회/일';
    link.append(node('span', 'row-num', String(v.rank)), art(v, 'row-thumb', true), info, stat);
    const actions = node('div', 'candidate-topic-row');
    actions.append(link, window.EverycollCandidates.button(v));
    row.append(actions);
    if (v.chartOrigin?.supportingVideos?.length) {
      const details = node('details','topic-evidence');
      details.append(node('summary','','분류 근거 영상 보기'));
      for (const proof of v.chartOrigin.supportingVideos) {
        const example = node('a','',proof.title);
        example.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(proof.videoId);
        example.target = '_blank';
        example.rel = 'noopener noreferrer';
        details.append(example);
      }
      row.append(details);
    }
    return row;
  }));
}
