export function parseScoreTerm(params) {
  const values = params.getAll('keyword');
  const term = values[0]?.trim() || '';
  if (values.length !== 1 || term.length > 80 || !/[\p{L}\p{N}]/u.test(term)) {
    throw Object.assign(new Error('invalid_keyword'), { code: 'invalid_keyword' });
  }
  return term;
}

function component(id, weight, baseline, values) {
  values.sort((a, b) => a - b);
  const count = values.length;
  const middle = Math.floor(count / 2);
  const median = count ? (count % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2) : null;
  const points = median === null ? null : weight * median / (median + baseline);
  return { id, weight, baseline, median, count, points };
}

export function scoreKeyword(term, videos, observedAt) {
  const observed = Date.parse(observedAt);
  const totals = [], daily = [], engagement = [], evidence = [];
  for (const { rank, videoId, title, channel, publishedAt, views, likes, comments, format, observedAt: videoObservedAt } of videos) {
    if (views == null) continue;
    const total = Number(views);
    totals.push(total);
    const age = ((videoObservedAt ? Date.parse(videoObservedAt) : observed) - Date.parse(publishedAt)) / 86_400_000;
    const dailyViews = age >= 0 ? total / Math.max(1, age) : null;
    const engagementRate = total > 0 && likes != null && comments != null ? 100 * (Number(likes) + Number(comments)) / total : null;
    if (dailyViews !== null) daily.push(dailyViews);
    if (engagementRate !== null) engagement.push(engagementRate);
    evidence.push({ rank, videoId, title, channel, publishedAt, views, likes, comments, dailyViews, engagementRate, ...(format && { format }) });
  }
  const components = [
    component('views', 60, 100_000, totals),
    component('dailyViews', 30, 1_000, daily),
    component('engagement', 10, 3, engagement),
  ];
  const available = components.filter(part => part.points !== null);
  const weight = available.reduce((sum, part) => sum + part.weight, 0);
  const points = available.reduce((sum, part) => sum + part.points, 0);
  const score = weight ? Math.round(1000 * points / weight) / 10 : null;
  let assessment = '평가할 공개 조회수가 없습니다.';
  if (score !== null) {
    assessment = score >= 75 ? '검색된 영상의 성과가 높은 편입니다.' :
      score >= 45 ? '검색된 영상의 성과가 중간 수준입니다.' : '검색된 영상의 성과가 낮은 편입니다.';
  }
  return { term, score, assessment, sampleSize: evidence.length, components, evidence };
}
