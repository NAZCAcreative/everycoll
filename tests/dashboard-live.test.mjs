import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchLiveCountry } from '../dashboard/live.mjs';
import { readYouTubePage } from '../worker/youtube-api.mjs';

const env = { YOUTUBE_API_KEY: 'test-credential' };
function video(rank) {
  return {
    id: 'video-' + rank,
    snippet: { title: 'Title ' + rank, channelId: 'UC'+'p'.repeat(22), channelTitle: 'Channel',
      categoryId: '10', tags: ['song'], thumbnails: { medium: { url: 'https://example.org/image.jpg' } } },
    statistics: { viewCount: '9007199254740993', likeCount: '0' },
  };
}

test('live rankings fetch the requested market, follow real page tokens and retain source positions and metadata', async () => {
  const calls = [];
  const result = await fetchLiveCountry('JP', { env, request: async url => {
    if (url.pathname.endsWith('/channels')) return {fetched_at:'2026-11-29T01:00:03Z',
      payload:{items:[{id:'UC'+'p'.repeat(22),snippet:{country:'JP'}}]}};
    calls.push(url.searchParams.get('pageToken'));
    assert.equal(url.searchParams.get('chart'), 'mostPopular');
    assert.equal(url.searchParams.get('regionCode'), 'JP');
    assert.equal(url.searchParams.get('maxResults'), '50');
    assert.ok(url.searchParams.get('part').includes('statistics'));
    assert.ok(url.searchParams.get('part').includes('topicDetails'));
    const first = calls.length === 1;
    const items = Array.from({ length: first ? 50 : 3 }, (_, i) => video(first ? i + 1 : i + 51));
    return { fetched_at: first ? '2026-11-29T01:00:00Z' : '2026-11-29T01:00:02Z', http_status: 200,
      payload: { items, ...(first ? { nextPageToken: 'page-two' } : {}) } };
  } });
  assert.deepEqual(calls, [null, 'page-two']);
  assert.equal(result.code, 'JP');
  assert.equal(result.status, 'succeeded');
  assert.equal(result.observedAt, '2026-11-29T01:00:00Z');
  assert.equal(result.videos.length, 53);
  assert.deepEqual(result.videos.at(-1), {
    rank: 53, videoId: 'video-53', title: 'Title 53', url: 'https://www.youtube.com/watch?v=video-53',observedAt:'2026-11-29T01:00:02Z',
    publishedAt: null, channel: 'Channel', channelId:'UC'+'p'.repeat(22), channelCountry:'JP',
    channelCountryCheckedAt:'2026-11-29T01:00:03Z',categoryId: '10', tags: ['song'],
    thumbnail: 'https://example.org/image.jpg', views: '9007199254740993', likes: 0, comments: null,
  });
  assert.ok(!JSON.stringify(result).includes(env.YOUTUBE_API_KEY));
});

test('a second page failure rejects the entire live chart, whereas a genuinely empty result succeeds', async () => {
  let pages = 0;
  await assert.rejects(fetchLiveCountry('KR', { env, transport: async () => ++pages === 1
    ? Response.json({ items: [video(1)], nextPageToken: 'next' }) : new Response(null, { status: 503 }) }),
  { code: 'source_http_503' });
  // The failing page is attempted three times before the chart is rejected.
  assert.equal(pages, 4);
  let calls = 0;
  const recovered = await readYouTubePage(new URL('https://www.googleapis.com/youtube/v3/videos'), {}, async () => ++calls === 1
    ? new Response(null, { status: 503 }) : Response.json({ items: [] }), AbortSignal.timeout(5000), { sleep: async () => {} });
  assert.deepEqual(recovered.payload, { items: [] });
  assert.equal(calls, 2);
  const empty = await fetchLiveCountry('KR', { env, transport: async () => Response.json({ items: [] }) });
  assert.deepEqual(empty.videos, []);
  assert.ok(Number.isFinite(Date.parse(empty.observedAt)));
});

test('live credential, source and response failures expose only predefined error codes', async () => {
  const never = () => assert.fail('network not expected');
  await assert.rejects(fetchLiveCountry('KR', { env: {}, transport: never }), { code: 'missing_credentials' });
  await assert.rejects(fetchLiveCountry('KR,JP', { env, transport: never }), { code: 'invalid_country' });
  const cases = [
    [400, { error: { errors: [{ reason: 'videoChartNotFound' }] } }, 'unsupported_market'],
    [403, { error: { errors: [{ reason: 'quotaExceeded' }] } }, 'source_quota'],
    [400, { error: { details: [{ reason: 'API_KEY_INVALID' }] } }, 'invalid_credentials'],
    [403, { error: { message: env.YOUTUBE_API_KEY } }, 'source_forbidden'],
    [200, {}, 'source_response_shape'],
  ];
  for (const [status, body, code] of cases) {
    await assert.rejects(fetchLiveCountry('KR', { env, transport: async () => Response.json(body, { status }) }),
      { code, message: code });
  }
  await assert.rejects(fetchLiveCountry('KR', { env, transport: async () => new Response('not-json') }),
    { code: 'source_invalid_json' });
  await assert.rejects(fetchLiveCountry('KR', { env, transport: async () => { throw Error(env.YOUTUBE_API_KEY); } }),
    { code: 'source_network', message: 'source_network' });
});
