import assert from 'node:assert/strict';
import test from 'node:test';
import { filterChart, parseChartFilters } from '../dashboard/chart-filters.mjs';
import { presentCountry } from '../dashboard/chart.mjs';

const filters = query => parseChartFilters(new URLSearchParams(query));
const observation = '2026-11-29T00:00:00.000Z';
const statTime = '2026-12-02T15:03:00.000Z';
const previousStatTime = '2026-12-02T13:04:00.000Z';
const noRequest = () => assert.fail('Subscriber data was not needed for this request');
function video(rank, title, extra = {}) {
  return { videoId: 'v' + rank, rank, title, tags: [title], channelId: 'channel-' + rank,
    views: 1_000_000, publishedAt: observation, categoryId: '10', ...extra };
}
function country(videos) {
  return { code: 'KR', observedAt: observation, videos };
}
function subscriber(count, observedAt = statTime) {
  return { status: 'public', count, observedAt };
}

test('chart query uses explicit defaults and rejects invalid or repeated filters', () => {
  assert.deepEqual(filters('mode=archive&country=KR'), {
    format: null, subscribers: null, minViews: null, days: null, category: null, withSubscribers: false,
  });
  assert.deepEqual(filters('format=shorts&subscribers=10k-100k&minViews=1000000&days=30&category=music&withSubscribers=1'),
    { format: 'shorts', subscribers: '10k-100k', minViews: 1_000_000, days: 30, category: 'music', withSubscribers: true });
  for (const query of ['subscribers=', 'subscribers=private', 'minViews=3', 'minViews=1e6', 'days=1',
    'days=7&days=30', 'category=movies', 'withSubscribers=true', 'format=short', 'format=shorts&format=video', 'format=all&format=shorts']) {
    assert.throws(() => filters(query), { code: 'invalid_filters' });
  }
});

test('combined and format rankings count each video once and share the same observed view order', async () => {
  const category = { type: 'category', categoryId: '10', rank: 1 };
  const chart = country([
    video(60, 'Later copy', { videoId: 'v53', views: 1, duration: 'PT4M' }),
    video(21, 'Quiet Meadow', { views: '800' }),
    video(9, 'Alpine Sky', { views: 800, duration: 'PT4M' }),
    video(53, 'Coral Reef #shorts', { views: '9007199254740993', chartOrigin: category }),
    video(300, 'Island Dawn #shorts', { views: 0, chartOrigin: { ...category, categoryId: '20' } }),
    video(4, 'Ocean Trail', { views: null, duration: 'PT8M' }),
    video(5, 'Cedar Summit', { views: '9007199254740992', duration: 'PT10M', categoryId: '20' }),
  ]);
  const all = presentCountry(chart);
  assert.deepEqual(all.formatCounts, { all: 6, video: 3, shorts: 2, unknown: 1 });
  assert.deepEqual(all.videos.map(v => [v.rank, v.overallRank, v.format.id, v.formatRank]), [
    [53, 1, 'shorts', 1], [5, 2, 'video', 1], [9, 3, 'video', 2],
    [21, 4, 'unknown', 1], [300, 5, 'shorts', 2], [4, 6, 'video', 3],
  ]);
  for (const format of ['all', 'video', 'shorts', 'unknown']) {
    const selected = await filterChart(chart, filters('format=' + format), noRequest);
    assert.deepEqual(selected.videos, all.videos.filter(v => format === 'all' || v.format.id === format));
    assert.deepEqual(selected.formatCounts, all.formatCounts);
    assert.equal(selected.unfilteredVideoCount, all.formatCounts.all);
  }
  const music = await filterChart(chart, filters('category=music&format=video'), noRequest);
  assert.deepEqual(music.videos.map(v => [v.filteredRank, v.formatRank, v.overallRank]), [[1, 2, 3], [2, 3, 6]]);
  assert.equal(all.videos[0].chartOrigin.rank, 1);
  assert.ok(chart.videos.every(v => !('overallRank' in v)));
});

test('subscriber bands include each lower boundary, distinguish public zero and preserve unknown states', async () => {
  const counts = [0, 9_999, 10_000, 99_999, 100_000, 999_999, 1_000_000];
  const chart = country(Array.from({ length: 10 }, (_, i) => video(i + 1, 'Coral Harbor')));
  chart.videos[9].channelId = null;
  const readStats = ids => {
    assert.equal(ids.length, 9);
    return new Map(ids.map((id, index) => {
      if (index === 7) return [id, { status: 'hidden', count: null, observedAt: previousStatTime }];
      if (index === 8) return [id, { status: 'unavailable', count: null, observedAt: statTime }];
      return [id, subscriber(counts[index])];
    }));
  };
  for (const [band, expected] of Object.entries({
    lt10k: [1, 2], '10k-100k': [3, 4], '100k-1m': [5, 6], gte1m: [7], unknown: [8, 9, 10],
  })) {
    const result = await filterChart(chart, filters('subscribers=' + band), readStats);
    assert.deepEqual(result.videos.map(v => v.rank), expected);
    assert.equal(result.unfilteredVideoCount, 10);
    assert.equal(result.subscriberStatsOldestAt, previousStatTime);
    assert.equal(result.subscriberStatsNewestAt, statTime);
    if (band === 'unknown') {
      assert.deepEqual(result.videos.map(v => v.subscriberStats.status), ['hidden', 'unavailable', 'unavailable']);
      assert.equal(result.videos.at(-1).subscriberStats.observedAt, null);
    }
  }
  const decorated = await filterChart(chart, filters('withSubscribers=1'), readStats);
  assert.equal(decorated.videos.length, 10);
  assert.equal(decorated.videos[0].subscriberStats.count, 0);
  const plain = await filterChart(chart, filters(''), noRequest);
  assert.equal(plain.videos[0].subscriberStats, undefined);
  assert.equal(plain.subscriberStatsNewestAt, null);
});

test('intersect filters before requesting channels and rescore only eligible videos at original chart positions', async () => {
  const chart = country([
    video(1, 'Coral Harbor', { views: '999999' }),
    video(17, 'Coral Harbor', { views: '1000000', publishedAt: '2026-11-22T00:00:00Z' }),
    video(39, 'Coral Harbor', { publishedAt: '2026-11-21T23:59:59.999Z' }),
    video(53, 'Quiet Meadow', { channelId: 'channel-17', views: '9007199254740993' }),
    video(57, 'Coral Harbor'),
    video(70, 'Coral Harbor', { publishedAt: null }),
    video(75, 'Coral Harbor', { publishedAt: '2026-11-29T00:00:00.001Z' }),
    video(82, 'Coral Harbor', { views: null }),
    video(92, 'Coral Harbor', { categoryId: '20' }),
  ]);
  const result = await filterChart(chart, filters('category=music&days=7&minViews=1000000&subscribers=10k-100k'), ids => {
    assert.deepEqual(ids, ['channel-17', 'channel-57']);
    return new Map([['channel-17', subscriber(10_000)], ['channel-57', subscriber(100_000)]]);
  });
  assert.deepEqual(result.videos.map(v => v.rank), [53, 17]);
  assert.ok(result.videos.every(v => !('tags' in v)));
  assert.equal(result.unfilteredVideoCount, chart.videos.length);
  const coral = 1 - 16 / 198, meadow = 1 - 52 / 198;
  assert.deepEqual(result.keywordRankings, [
    { rank: 1, term: 'Coral Harbor', score: 31.5, videoCount: 1, bestRank: 17, tagCount: 1, titleCount: 1, videoRanks: [17],
      evidenceWeight: coral, scoreContributions: [{ rank: 17, strength: coral }],
      channelCount: 1, unknownChannelVideoCount: 0, evidence: [{ rank: 17, source: 'both', tag: 'Coral Harbor' }] },
    { rank: 2, term: 'Quiet Meadow', score: 26.9, evidenceWeight: meadow, scoreContributions: [{ rank: 53, strength: meadow }],
      videoCount: 1, bestRank: 53, tagCount: 1, titleCount: 1, videoRanks: [53],
      channelCount: 1, unknownChannelVideoCount: 0, evidence: [{ rank: 53, source: 'both', tag: 'Quiet Meadow' }] },
  ]);
  assert.deepEqual(result.categoryKeywords, { music: [] });
  assert.ok(chart.videos.every(v => !('subscriberStats' in v) && Array.isArray(v.tags)));
});

test('skips empty candidate batches and propagates provider outages', async () => {
  const chart = country([video(22, 'Coral Harbor')]);
  const empty = await filterChart(chart, filters('minViews=10000000&subscribers=unknown'), noRequest);
  assert.deepEqual(empty.videos, []);
  assert.deepEqual(empty.keywordRankings, []);
  assert.deepEqual(empty.categoryKeywords, {});
  const error = Object.assign(new Error('source_quota'), { code: 'source_quota' });
  await assert.rejects(filterChart(chart, filters('subscribers=unknown'), async () => { throw error }), { code: 'source_quota' });
});
