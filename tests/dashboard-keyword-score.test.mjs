import assert from 'node:assert/strict';
import test from 'node:test';
import { scoreKeyword } from '../dashboard/keyword-score.mjs';
import { createKeywordSearchReader } from '../dashboard/keyword-search.mjs';

const observedAt = '2026-11-29T00:00:00.000Z';
const dayMs = 86_400_000;
const dayAgo = new Date(Date.parse(observedAt) - dayMs).toISOString();

test('median performance is resistant to one viral hit and distinguishes missing statistics from zero', () => {
  const video = { publishedAt: dayAgo, views: 100000, likes: 2500, comments: 500 };
  const outlier = { ...video, views: 5_000_000_000, comments: 250_000_000 };
  const recent = { ...video, publishedAt: observedAt };
  const missing = { ...video, views: null };
  const result = scoreKeyword('term', [video, recent, outlier, missing], observedAt);
  assert.equal(result.sampleSize, 3);
  assert.deepEqual(result.components.map(c => c.median), [100000, 100000, 3]);
  assert.deepEqual([result.evidence[0].dailyViews, result.evidence[0].engagementRate], [100000, 3]);
  assert.equal(result.score, 64.7);
  const mixed = scoreKeyword('term', [{ ...video, likes: null }, { ...video, views: 0, comments: null }], observedAt);
  assert.deepEqual(mixed.components.map(c => [c.median, c.count]), [[50000, 2], [50000, 2], [null, 0]]);
  assert.equal(mixed.score, 54.9);
  assert.deepEqual(mixed.evidence.map(v => v.engagementRate), [null, null]);
  assert.equal(scoreKeyword('term', [{ ...video, views: 0 }], observedAt).score, 0);
  assert.equal(scoreKeyword('term', [missing], observedAt).score, null);
  assert.equal(scoreKeyword('term', [], observedAt).score, null);
});

test('search uses regional video relevance, KST publication bounds and a single batched statistics call in rank order', async () => {
  let now = Date.parse(observedAt);
  const calls = [];
  const a = 'a'.repeat(11), b = 'b'.repeat(11), c = 'c'.repeat(11), d = 'd'.repeat(11);
  const transport = async (url, { headers }) => {
    assert.equal(headers['X-Goog-Api-Key'], 'test-key');
    assert.equal(url.searchParams.has('key'), false);
    const resource = url.pathname.split('/').at(-1);
    calls.push(resource);
    if (resource === 'channels') return Response.json({items:[{id:'UC'+'k'.repeat(22),snippet:{country:'KR'}}]});
    if (resource === 'search') {
      assert.equal(url.searchParams.get('q'), '연습 Search');
      assert.equal(url.searchParams.get('regionCode'), 'KR');
      assert.equal(url.searchParams.get('order'), 'relevance');
      assert.equal(url.searchParams.get('type'), 'video');
      assert.equal(url.searchParams.get('maxResults'), '50');
      assert.equal(url.searchParams.get('publishedBefore'), '2026-11-20T14:59:59.999Z');
      assert.equal(url.searchParams.get('publishedAfter'), '2026-11-13T14:59:59.999Z');
      return Response.json({ items: [a, a, b, c, d].map(videoId => ({ id: { videoId } })) });
    }
    assert.equal(resource, 'videos');
    assert.equal(url.searchParams.get('id'), [a, b, c, d].join(','));
    assert.match(url.searchParams.get('part'), /statistics/);
    const make = (id, visibility, statistics) => ({ id, snippet: {
      title: '영상', channelId:'UC'+'k'.repeat(22),categoryId: '20', publishedAt: '2026-11-18T10:00:00Z',
    }, status: { privacyStatus: visibility }, statistics });
    return Response.json({ items: [make(c, 'public', { viewCount: '0' }), make(b, 'unlisted', { viewCount: '123' }),
      make(a, 'public', { viewCount: '9007199254740993', likeCount: '0' })] });
  };
  const read = createKeywordSearchReader({ readKey: () => 'test-key', now: () => now, transport });
  const args = { term: '연습 Search', country: 'KR', day: '2026-11-20', days: 7 };
  const [first, joined] = await Promise.all([read(args), read({ ...args, term: '연습 SEARCH' })]);
  assert.equal(first, joined);
  assert.equal(first.searchCount, 4);
  assert.equal(first.observedAt, observedAt);
  assert.deepEqual(first.videos.map(v => [v.rank, v.videoId, v.views, v.likes, v.comments]),
    [[1, a, '9007199254740993', 0, null], [4, c, 0, null, null]]);
  now += 10 * 60_000 - 1;
  assert.equal(await read(args), first);
  now++;
  assert.notEqual(await read(args), first);
  assert.deepEqual(calls, ['search', 'videos','channels', 'search', 'videos']);
});

test('today uses the current time, empty searches skip statistics, and a quota failure can be retried', async () => {
  const calls = [];
  const read = createKeywordSearchReader({ readKey: () => 'test-key', now: () => Date.parse(observedAt), transport: async url => {
    calls.push(url.searchParams.get('regionCode'));
    assert.ok(url.pathname.endsWith('/search'));
    assert.equal(url.searchParams.get('publishedBefore'), observedAt);
    assert.equal(url.searchParams.has('publishedAfter'), false);
    if (calls.length === 1) return Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 });
    return Response.json({ items: [] });
  } });
  const args = { term: 'niche', country: 'KR', day: '2026-11-29' };
  await assert.rejects(read(args), { code: 'source_quota' });
  const empty = await read(args);
  assert.deepEqual(empty.videos, []);
  assert.equal(empty.searchCount, 0);
  assert.equal(empty, await read({ term: 'niche', country: 'KR' }));
  await read({ ...args, country: 'JP' });
  assert.deepEqual(calls, ['KR', 'KR', 'JP']);
});

test('an exact publication day uses KST midnights, rechecks video timestamps, and has its own cache entry', async () => {
  const instants = ['2026-11-27T14:59:59.999Z', '2026-11-27T15:00:00.000Z', '2026-11-28T14:59:59.999Z',
    '2026-11-28T15:00:00.000Z', observedAt, '2026-11-29T01:00:00.000Z'];
  const bounds = [];
  const videos = instants.map((publishedAt, i) => ({ id: String(i).repeat(11), status: { privacyStatus: 'public' },
    snippet: { title: '영상',channelId:'UC'+'k'.repeat(22),publishedAt }, statistics: { viewCount: '100' } }));
  const read = createKeywordSearchReader({ readKey: () => 'test-key', now: () => Date.parse(observedAt), transport: async url => {
    if (url.pathname.endsWith('/videos')) return Response.json({ items: videos });
    if (url.pathname.endsWith('/channels')) return Response.json({items:[{id:'UC'+'k'.repeat(22),snippet:{country:'KR'}}]});
    bounds.push([url.searchParams.get('publishedAfter'), url.searchParams.get('publishedBefore')]);
    return Response.json({ items: videos.map(v => ({ id: { videoId: v.id } })) });
  } });
  const query = { term: '날짜', country: 'KR' };
  const past = await read({ ...query, publishedOn: '2026-11-28' });
  assert.deepEqual(bounds[0], [instants[1], instants[2]]);
  assert.deepEqual([past.publishedFrom, past.publishedThrough], bounds[0]);
  assert.deepEqual(past.videos.map(v => v.publishedAt), instants.slice(1, 3));
  assert.equal(await read({ ...query, publishedOn: '2026-11-28', days: 30, day: '2026-10-01' }), past);
  const today = await read({ ...query, publishedOn: '2026-11-29' });
  assert.deepEqual(bounds[1], [instants[3], observedAt]);
  assert.deepEqual(today.videos.map(v => v.publishedAt), instants.slice(3, 5));
  const untilToday = await read({ ...query, day: '2026-11-29' });
  assert.equal(untilToday.publishedFrom, null);
  assert.deepEqual(untilToday.videos.map(v => v.publishedAt), instants.slice(0, 5));
  await assert.rejects(read({ ...query, publishedOn: '2026-11-30' }), { code: 'invalid_date' });
  assert.equal(bounds.length, 3);
});
