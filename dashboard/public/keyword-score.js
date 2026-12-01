'use strict';

function createKeywordScorer() {
  const panel = document.getElementById('scoreSection');
  const form = document.getElementById('scoreForm');
  const input = document.getElementById('scoreTerm');
  const result = document.getElementById('scoreResult');
  const guideEvidence = document.getElementById('scoreGuideEvidence');
  const guidePrompt = guideEvidence.textContent;
  let scope = null, request, term = '';
  const metrics = {
    views: ['누적 조회수', '회'],
    dailyViews: ['게시 후 일평균 조회수', '회/일'],
    engagement: ['반응률', '%'],
  };
  const metricFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 1 });
  const rateFormat = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 2 });
  const detailFormat = new Intl.NumberFormat('ko-KR', { maximumSignificantDigits: 6 });

  function cancel() {
    request?.abort();
    request = null;
    result.removeAttribute('aria-busy');
    result.replaceChildren();
    guideEvidence.replaceChildren(node('p', '', guidePrompt));
  }
  function videoLink(video, label = video.title) {
    const link = node('a', '', label);
    link.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(video.videoId);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (label !== video.title) link.title = video.title;
    return link;
  }
  function renderGuide(data, assessment) {
    const period = data.publishedFrom ? date(data.publishedFrom, true) + ' ~ ' + date(data.publishedThrough, true) :
      date(data.publishedThrough, true) + '까지';
    guideEvidence.replaceChildren(
      node('p', '', '‘' + data.term + '’ · ' + names[data.country] + ' 검색 ' + data.searchCount + '편 → 조건을 충족한 공개 영상 ' +
        data.filteredCount + '편 → 조회수 확인 ' + data.sampleSize + '편'),
      node('p', '', '게시 범위 ' + period + ' · 통계 조회 ' + date(data.observedAt, true)));
    if (data.score === null) {
      guideEvidence.append(node('p', '', '평가 보류 · ' + assessment));
      return;
    }
    const items = node('ul');
    let totalPoints = 0, totalWeight = 0;
    for (const { id, weight, baseline, median, points, count } of data.components) {
      const [label, unit] = metrics[id];
      const row = node('li');
      if (points === null) {
        row.append(termHelp.button(label), ' · 계산할 자료가 없어 ', termHelp.button('배점'), '에서 제외했습니다.');
      } else {
        totalPoints += points;
        totalWeight += weight;
        const value = detailFormat.format(median);
        row.append(termHelp.button(label), ' · ' + count + '편의 ', termHelp.button('중앙값'), ' ' + value + unit + '. ' +
          weight + ' × ' + value + ' ÷ (' + value + ' + ' + full.format(baseline) + ') ≈ ' + detailFormat.format(points) + '점.');
        const field = id === 'engagement' ? 'engagementRate' : id;
        const ordered = data.evidence.filter(v => v[field] != null).sort((a, b) => Number(a[field]) - Number(b[field]));
        if (ordered.length === count && count > 0) {
          const mid = Math.floor(count / 2);
          row.append(' 중앙 위치 영상 ');
          if (count % 2 === 0) row.append(videoLink(ordered[mid - 1], '검색 ' + ordered[mid - 1].rank + '위'), ', ');
          row.append(videoLink(ordered[mid], '검색 ' + ordered[mid].rank + '위'));
        }
      }
      items.append(row);
    }
    guideEvidence.append(items, node('p', '', '항목 점수 합 ' + detailFormat.format(totalPoints) + ' ÷ 반영 배점 ' +
      totalWeight + ' × 100 ≈ ' + data.score + '점 (소수 첫째 자리 반올림)'));
    const example = data.evidence.find(video => video.engagementRate != null) || data.evidence[0];
    const caption = node('p', '', '실제 영상 예시 · ');
    caption.append(videoLink(example));
    guideEvidence.append(caption);
    if (example.dailyViews != null) {
      const days = Math.max(1, (Date.parse(data.observedAt) - Date.parse(example.publishedAt)) / 86_400_000);
      guideEvidence.append(node('p', '', '게시 ' + date(example.publishedAt, true) + ' · 조회 ' + full.format(example.views) +
        '회 ÷ ' + detailFormat.format(days) + '일 ≈ 하루 ' + detailFormat.format(example.dailyViews) + '회'));
    }
    if (example.engagementRate != null) guideEvidence.append(node('p', '', '반응률 = (좋아요 ' + full.format(example.likes) +
      ' + 댓글 ' + full.format(example.comments) + ') ÷ 조회 ' + full.format(example.views) +
      ' × 100 ≈ ' + detailFormat.format(example.engagementRate) + '%'));
  }
  function renderResult(data) {
    const score = node('strong', '', data.score === null ? '평가 보류' : data.score + '점 / 100점');
    const assessment = !data.searchCount ? '이 조건으로 검색된 영상이 없습니다.' :
      !data.filteredCount ? '선택한 조건에 맞는 공개 영상이 없습니다.' : data.assessment;
    const finding = node('p', '', '‘' + data.term + '’ · ' + assessment);
    const sample = node('p');
    sample.append(names[data.country] + ' YouTube 검색 ' + data.searchCount + '편 · 평가 ', termHelp.button('표본'), ' ' + data.sampleSize + '편');
    const publication = data.publishedOn ? '영상 게시일 ' + data.publishedOn + ' (KST)' :
      data.publishedFrom ? '게시 기간 ' + date(data.publishedFrom) + ' ~ ' + date(data.publishedThrough) :
      '게시 기준 ' + date(data.publishedThrough) + '까지';
    const timing = node('p', '', publication + ' · 누적 통계 조회 ' + date(data.observedAt));
    result.replaceChildren(score, finding, sample, timing);
    renderGuide(data, assessment);
    if (!data.sampleSize) return;

    const breakdown = node('dl', 'score-metrics');
    for (const { id, median, count, points, weight } of data.components) {
      const [label, unit] = metrics[id];
      const entry = node('div');
      const display = id === 'engagement' ? rateFormat : metricFormat;
      const heading = node('dt');
      heading.append(termHelp.button(label), ' ', termHelp.button('중앙값'));
      entry.append(heading,
        node('dd', '', median === null ? '자료 없음' : display.format(median) + unit),
        node('dd', 'score-weight', count ? count + '편 · ' + metricFormat.format(points) + ' / ' + weight + '점' : '배점 제외'));
      breakdown.append(entry);
    }
    result.append(breakdown);
    const evidence = node('details', 'score-evidence');
    evidence.append(node('summary', '', '근거 영상 ' + data.sampleSize + '편 보기'));
    const list = node('ol');
    for (const video of data.evidence) {
      const item = node('li');
      item.value = video.rank;
      const link = videoLink(video);
      const stats = ['조회 ' + full.format(video.views) + '회',
        video.likes == null ? '좋아요 미제공' : '좋아요 ' + full.format(video.likes) + '개',
        video.comments == null ? '댓글 미제공' : '댓글 ' + full.format(video.comments) + '개'];
      item.append(link, node('p', '', [video.format?.label, video.channel, ...stats, '게시 ' + date(video.publishedAt).split(' ')[0]].filter(Boolean).join(' · ')));
      item.append(window.EverycollCandidates.button(video));
      list.append(item);
    }
    evidence.append(list);
    result.append(evidence);
  }

  async function evaluate() {
    cancel();
    if (!scope || !term) return;
    const params = new URLSearchParams(scope);
    params.set('keyword', term);
    const controller = new AbortController();
    request = controller;
    result.setAttribute('aria-busy', 'true');
    result.textContent = 'YouTube에서 관련 영상을 검색하고 공개 통계를 조회하는 중…';
    try {
      const response = await fetch('/api/keyword-score?' + params, { signal: controller.signal, cache: 'no-store' });
      const data = await response.json();
      if (request !== controller) return;
      if (!response.ok) throw new Error(data.error);
      renderResult(data);
    } catch (error) {
      if (request !== controller) return;
      const errors = {
        invalid_keyword: '문자나 숫자가 포함된 키워드를 입력해 주세요.',
        invalid_date: '영상 게시일은 한국 시간 기준 오늘까지의 날짜로 선택해 주세요.',
        missing_credentials: 'YouTube 검색을 사용하려면 실시간 모드에서 API 키를 연결해 주세요.',
        upstream_unavailable: 'YouTube 검색 결과를 가져오지 못했습니다. 다시 시도해 주세요.',
        unsupported_market: 'YouTube가 이 국가의 검색 결과를 제공하지 않습니다.',
      };
      result.textContent = errors[error.message] || liveErrors[error.message] || '평가를 불러오지 못했습니다. 다시 시도해 주세요.';
    } finally {
      if (request === controller) { request = null; result.removeAttribute('aria-busy'); }
    }
  }
  input.oninput = () => { term = ''; input.setCustomValidity(''); cancel(); };
  form.onsubmit = event => {
    event.preventDefault();
    term = input.value.trim();
    if (!/[\p{L}\p{N}]/u.test(term)) {
      input.setCustomValidity('문자나 숫자가 포함된 키워드를 입력해 주세요.');
      input.reportValidity();
      return;
    }
    evaluate();
  };
  return next => {
    const nextScope = next?.toString() ?? null;
    if (scope === nextScope) return;
    scope = nextScope;
    panel.hidden = !scope;
    if (scope && term) evaluate();
    else cancel();
  };
}
