import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createLiveHandler } from '../dashboard/live-route.mjs';

const origin = 'http://localhost:3008';
const currentKey = 'sample-current-value';
const replacementKey = 'sample-replacement-value';
const setup = '/api/live/credentials';

test('hosted chart reads accept the HTTPS origin and never register a visitor key', async () => {
  const host = 'everycoll.example', headers = {host, origin:'https://' + host};
  const handler = createLiveHandler({hosted:true, readKey:async () => null});
  const missing = await call(handler, '/api/live?country=US', {headers});
  assert.equal(missing.status, 503);
  assert.equal(missing.body.error, 'live_unconfigured');
  assert.equal((await call(handler, '/api/live?country=US', {headers:{host,origin:'https://elsewhere.example'}})).status, 403);
  for (const local of [headers, {host:'localhost:3008', origin}]) {
    assert.equal((await call(handler, setup, {method:'POST', headers:local})).status, 403);
  }
});

test('the candidate board refreshes only selected public titles and validates its batch before accessing YouTube', async t => {
  const id = 'abcdefghijk', other = 'ABCDEFGHIJK';
  const handler = createLiveHandler({ readKey: async () => currentKey });
  const request = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.searchParams.get('id'), id + ',' + other);
    return Response.json({ items: [
      { id, snippet: { title: 'Video', channelTitle: 'Channel' }, status: { privacyStatus: 'public' } },
      { id: other, snippet: { title: 'Hidden' }, status: { privacyStatus: 'private' } },
    ] });
  });
  assert.equal((await call(handler, '/api/candidate-videos?ids=invalid')).status, 400);
  assert.equal((await call(handler, '/api/candidate-videos?ids=' + Array(51).fill(id).join(','))).status, 400);
  const response = await call(handler, '/api/candidate-videos?ids=' + id + ',' + other);
  assert.deepEqual(response.body, { videos: [{ videoId: id, title: 'Video', channel: 'Channel' }] });
  assert.equal(request.mock.callCount(), 1);
});

function chart(code, observedAt) {
  return { code, observedAt, status: 'succeeded', videos: [{
    videoId: code + '-source-video', rank: 1, title: 'Live performance', categoryId: '10', tags: ['Concert'],
  }] };
}

async function call(handler, path, { method = 'GET', headers = {}, body } = {}) {
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  req.method = method;
  req.headers = { host: 'localhost:3008', ...headers };
  const result = {};
  const res = {
    writeHead(status, values) { result.status = status; result.headers = values; },
    end(value) { result.body = JSON.parse(value); },
  };
  await handler(req, res, new URL(path, origin));
  assert.equal(result.headers['Cache-Control'], 'no-store');
  return result;
}

const registration = (country, key = replacementKey) => ({
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: { key, country },
});

test('category rankings use the requested region, topic and archive day, and reject invalid scopes before a source read', async () => {
  const reads = [];
  const handler = createLiveHandler({
    readArchiveTopic: (code, topic, day, format) => { reads.push([code,topic.id,day,format]); return { status:'missing', videos:[] }; },
    readLiveTopic: (code, topic, format) => { reads.push([code,topic.id,format]); return { status:'succeeded', videos:[] }; },
  });
  const path = '/api/topic-chart?country=KR&topic=education&mode=';
  const historical = await call(handler, path + 'archive&date=2026-11-28');
  assert.equal(historical.body.chart.status, 'missing');
  assert.equal(historical.body.videoTopics.length, 20);
  assert.equal((await call(handler,path + 'live&format=shorts')).body.chart.topic, 'education');
  for (const invalid of [path + 'live&date=2026-11-28', path + 'archive&date=2026-02-30', path + 'x',
    path.replace('education','unknown') + 'live', path + 'live&topic=travel', path + 'archive&format=other', path + 'live&format=video&format=shorts']) {
    assert.equal((await call(handler,invalid)).status, 400);
  }
  assert.deepEqual(reads, [['KR','education','2026-11-28',null],['KR','education','shorts']]);
});

test('a typed keyword searches independently of the chart and scores current stats for the filtered publication window', async () => {
  const observedAt = '2026-11-29T00:00:00Z';
  const publishedAt = new Date(Date.parse(observedAt) - 100 * 86_400_000).toISOString();
  const publishedThrough = '2026-08-27T14:59:59.999Z';
  const searches = [];
  const handler = createLiveHandler({
    readCountry: () => assert.fail('unexpected live chart lookup'),
    readArchiveCountry: () => assert.fail('unexpected archive lookup'),
    readKeywordSearch: args => {
      searches.push(args);
      const game = { categoryId: '20', title: 'New world', channelId: 'one', publishedAt, views: 100000, likes: 2500, comments: 500 };
      return { observedAt, publishedThrough, searchCount: 4, videos: [
        { ...game, rank: 1, videoId: 'a' }, { ...game, rank: 2, videoId: 'b', views: 5 },
        { ...game, rank: 3, videoId: 'c', categoryId: '10' }, { ...game, rank: 4, videoId: 'd', publishedAt: '2020-01-01' },
      ] };
    },
  });
  const path = '/api/keyword-score?mode=archive&country=KR&date=2026-08-27&days=7&minViews=100000&category=gaming&keyword=';
  const found = await call(handler, path + 'Orbit');
  assert.equal(found.status, 200);
  assert.deepEqual([found.body.searchCount, found.body.sampleSize, found.body.score], [4, 1, 50]);
  assert.deepEqual(found.body.components.map(c => c.median), [100000, 1000, 3]);
  assert.deepEqual(found.body.evidence.map(v => v.videoId), ['a']);
  assert.equal(found.body.observedAt, observedAt);
  assert.equal(found.body.publishedThrough, publishedThrough);
  assert.deepEqual(searches, [{ term: 'Orbit', country: 'KR', day: '2026-08-27', days: 7 }]);
  assert.equal((await call(handler, path.replace('100000&', '10000000&') + 'Orbit')).body.score, null);
  const unfiltered = await call(handler, '/api/keyword-score?country=JP&keyword=Orbit');
  assert.equal(unfiltered.body.sampleSize, 4);
  assert.deepEqual(searches.at(-1), { term: 'Orbit', country: 'JP', day: null, days: null });
  const exact = await call(handler, '/api/keyword-score?country=KR&keyword=Orbit&publishedOn=2026-08-27&days=30');
  assert.equal(exact.body.publishedOn, '2026-08-27');
  assert.deepEqual(searches.at(-1), { term: 'Orbit', country: 'KR', day: null, days: null, publishedOn: '2026-08-27' });
  for (const query of [path, path + '---', path + 'a&keyword=b', path.replace('08-27','02-30') + 'x',
    path + 'x&publishedOn=2026-02-30', path + 'x&publishedOn=2026-11-27&publishedOn=2026-11-28',
    path.replace('KR','XX') + 'a', path.replace('archive','live') + 'a', path.replace('days=7','days=2') + 'a']) {
    assert.equal((await call(handler, query)).status, 400);
  }
  assert.equal(searches.length, 4);
  const missingKey = await call(createLiveHandler({ readKey: () => null }), '/api/keyword-score?country=KR&keyword=test');
  assert.equal(missingKey.status, 503);
  assert.equal(missingKey.body.error, 'missing_credentials');
});

test('simultaneous live reads coalesce by country and keep the source timestamp for exactly 30 seconds', async () => {
  let time = Date.UTC(2026, 10, 29);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const calls = [];
  const handler = createLiveHandler({
    readKey: () => currentKey, now: () => time,
    readCountry: async (code, { env }) => {
      assert.equal(env.YOUTUBE_API_KEY, currentKey);
      calls.push(code);
      if (calls.length === 1) { started.resolve(); await finish.promise; }
      return chart(code, new Date(time).toISOString());
    },
  });
  const first = call(handler, '/api/live?country=KR');
  await started.promise;
  const joined = call(handler, '/api/live?country=kr');
  const japan = await call(handler, '/api/live?country=JP');
  assert.equal(japan.body.country.code, 'JP');
  assert.deepEqual(calls, ['KR', 'JP']);
  finish.resolve();
  const [a, b] = await Promise.all([first, joined]);
  assert.equal(a.status, 200);
  assert.deepEqual(a.body, b.body);
  assert.equal(a.body.fetchedAt, a.body.country.observedAt);
  assert.ok(a.body.country.videos[0].category.id);
  time += 29_999;
  assert.deepEqual((await call(handler, '/api/live?country=KR')).body, a.body);
  time++;
  const refreshed = await call(handler, '/api/live?country=KR');
  assert.equal(refreshed.body.fetchedAt, new Date(time).toISOString());
  assert.deepEqual(calls, ['KR', 'JP', 'KR']);
});

test('a failed new read yields only an error; the next request can fetch fresh data', async () => {
  let time = 0;
  let reads = 0;
  const handler = createLiveHandler({
    now: () => time, readKey: () => currentKey,
    readCountry: code => {
      reads++;
      if (reads === 2) throw Object.assign(Error('internal provider details'), { code: 'source_quota' });
      return chart(code, new Date(time).toISOString());
    },
  });
  await call(handler, '/api/live?country=US');
  time += 30_000;
  const failed = await call(handler, '/api/live?country=US');
  assert.equal(failed.status, 429);
  assert.equal(failed.body.error, 'quota_exceeded');
  assert.ok(!('country' in failed.body) && !('fetchedAt' in failed.body));
  assert.ok(failed.body.countries.every(entry => !('videos' in entry)));
  const recovered = await call(handler, '/api/live?country=US');
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.fetchedAt, new Date(time).toISOString());
  assert.equal(reads, 3);
});

test('registration validates the proposed key before saving, then replaces the previous country caches', async () => {
  let saved = currentKey;
  const events = [];
  const handler = createLiveHandler({
    readKey: () => saved,
    readCountry: (code, { env }) => {
      const key = env.YOUTUBE_API_KEY;
      events.push(['read', code, key]);
      if (key === 'sample-invalid-value') throw Object.assign(Error(key), { code: 'invalid_credentials' });
      return chart(code, new Date(events.length * 1000).toISOString());
    },
    saveKey: key => { events.push(['save', key]); saved = key; },
  });
  const before = await call(handler, '/api/live?country=JP');
  const refused = await call(handler, setup, registration('KR', 'sample-invalid-value'));
  assert.equal(refused.status, 422);
  assert.ok(!JSON.stringify(refused).includes('sample-invalid-value'));
  assert.deepEqual((await call(handler, '/api/live?country=JP')).body, before.body);
  const accepted = await call(handler, setup, registration('KR'));
  assert.equal(accepted.status, 200);
  assert.ok(!JSON.stringify(accepted).includes(replacementKey));
  assert.deepEqual((await call(handler, '/api/live?country=KR')).body, accepted.body);
  const after = await call(handler, '/api/live?country=JP');
  assert.notEqual(after.body.fetchedAt, before.body.fetchedAt);
  assert.deepEqual(events, [
    ['read', 'JP', currentKey], ['read', 'KR', 'sample-invalid-value'], ['read', 'KR', replacementKey],
    ['save', replacementKey], ['read', 'JP', replacementKey],
  ]);
});

test('a local browser can read live rankings; credential writes require a matching origin', async () => {
  let reads = 0;
  const handler = createLiveHandler({
    readKey: () => null, saveKey: () => assert.fail('unexpected persistence'),
    readCountry: () => { reads++; assert.fail('unexpected upstream access'); },
  });
  const local = await call(handler, '/api/live?country=KR', { headers: { origin } });
  assert.equal(local.status, 503);
  assert.equal(local.body.error, 'missing_credentials');
  assert.equal((await call(handler, '/api/live?country=XX')).status, 400);
  assert.equal((await call(handler, setup)).status, 405);
  for (const headers of [
    { 'content-type': 'application/json' },
    { 'content-type': 'application/json', origin: 'https://example.invalid' },
    { 'content-type': 'application/json', origin, 'sec-fetch-site': 'cross-site' },
    { 'content-type': 'application/json', origin, host: 'example.invalid' },
  ]) {
    const refused = await call(handler, setup, { ...registration('KR'), headers });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error, 'local_only');
  }
  assert.equal(reads, 0);
});

test('filters reuse the displayed live observation after a newer chart arrives, and reject unavailable pins', async () => {
  let time = Date.UTC(2026, 10, 29);
  let reads = 0;
  const handler = createLiveHandler({
    now: () => time,
    readKey: () => currentKey,
    readCountry: code => {
      const source = chart(code, new Date(time).toISOString());
      source.videos[0].videoId = 'observation-' + (++reads);
      source.videos[0].views = reads === 1 ? 110_000 : 70_000;
      return source;
    },
  });
  const first = await call(handler, '/api/live?country=KR');
  time += 30_000;
  const next = await call(handler, '/api/live?country=KR');
  const filter = (code, stamp) => call(handler, '/api/filtered?mode=live&minViews=100000&' +
    new URLSearchParams({ country: code, observedAt: stamp }));
  const oldView = await filter('KR', first.body.fetchedAt);
  assert.equal(oldView.status, 200);
  assert.equal(oldView.body.country.observedAt, first.body.fetchedAt);
  assert.deepEqual(oldView.body.country.videos.map(v => v.videoId), ['observation-1']);
  const newView = await filter('KR', next.body.fetchedAt);
  assert.equal(newView.status, 200);
  assert.deepEqual(newView.body.country.videos, []);
  assert.equal((await filter('JP', next.body.fetchedAt)).body.error, 'chart_changed');
  const mismatch = await filter('KR', new Date(time + 1).toISOString());
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error, 'chart_changed');
  assert.ok(!mismatch.body.country);
  time += 15 * 60_000;
  assert.equal((await filter('KR', first.body.fetchedAt)).body.error, 'chart_changed');
  assert.equal(reads, 2);
});

test('archive filters match equivalent UTC offsets and reject a pin from a different collection', async () => {
  const observedAt = '2026-11-29T00:00:00.000Z';
  const source = chart('JP', observedAt);
  source.videos[0].channelId = 'publisher';
  source.videos[0].rank = 17;
  let statsReads = 0;
  const handler = createLiveHandler({
    readArchiveCountry: code => code === 'JP' ? source : null,
    readKey: () => assert.fail('archive must not refresh the live chart'),
    readStats: ids => {
      assert.deepEqual(ids, ['publisher']);
      statsReads++;
      return new Map([['publisher', { status: 'public', count: 10_000, observedAt }]]);
    },
  });
  const filter = (code, stamp) => call(handler, '/api/filtered?mode=archive&subscribers=10k-100k&' +
    new URLSearchParams({ country: code, observedAt: stamp }));
  const accepted = await filter('JP', '2026-11-29T09:00:00+09:00');
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.country.observedAt, observedAt);
  assert.deepEqual(accepted.body.country.videos.map(v => [v.rank, v.subscriberStats.count]), [[17, 10_000]]);
  const mismatch = await filter('JP', '2026-11-29T09:01:00+09:00');
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error, 'chart_changed');
  assert.ok(!mismatch.body.country);
  const missing = await filter('KR', observedAt);
  assert.equal(missing.status, 503);
  assert.equal(missing.body.error, 'rankings_unavailable');
  assert.equal(statsReads, 1);
});

test('invalid filter choices and observation dates are rejected before loading chart or channel data', async () => {
  const unexpected = () => assert.fail('unexpected read');
  const handler = createLiveHandler({ readKey: unexpected, readCountry: unexpected,
    readArchiveCountry: unexpected, readStats: unexpected });
  for (const query of ['mode=archive&days=29', 'mode=live&minViews=unknown',
    'mode=archive&subscribers=lt10k&subscribers=gte1m', 'mode=live&observedAt=not-a-date',
    'mode=invalid', 'mode=archive&category=nonexistent']) {
    const response = await call(handler, '/api/filtered?country=JP&' + query);
    assert.equal(response.status, 400, query);
    assert.equal(response.body.error, 'invalid_filters');
    assert.ok(!response.body.country);
  }
});

test('channel cases resolve the displayed chart and reject invalid input or a different observation before looking up channels', async () => {
  const observedAt = '2026-11-29T00:00:00.000Z';
  let readings = 0;
  const handler = createLiveHandler({
    readArchiveCountry: async code => chart(code, observedAt),
    readCases: async ({ input, country }) => {
      readings++;
      return { input, id: country.videos[0].videoId };
    },
  });
  const query = '/api/channel-cases?mode=archive&country=JP&';
  const result = await call(handler, query + new URLSearchParams({ input: '@example', observedAt }));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { input: '@example', id: 'JP-source-video' });
  const expired = await call(handler, query + 'input=%40example&observedAt=2026-11-28');
  assert.equal(expired.status, 409);
  for (const suffix of ['', 'input=', 'input=a&input=b']) {
    assert.equal((await call(handler, query + suffix)).status, 400);
  }
  assert.equal(readings, 1);
});

test('hosted reads are bounded per address, and keyword searches more tightly, without affecting other visitors', async () => {
  const host = 'everycoll.example';
  const from = ip => ({host, 'x-vercel-forwarded-for': ip});
  let time = 1_000_000;
  const handler = createLiveHandler({hosted:true, readKey:async () => null, now:() => time});
  for (let i = 0; i < 90; i++) assert.equal((await call(handler, '/api/live?country=US', {headers:from('203.0.113.1')})).status, 503);
  const refused = await call(handler, '/api/live?country=US', {headers:from('203.0.113.1')});
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error, 'quota_exceeded');
  assert.equal(refused.headers['Retry-After'], '60');
  assert.equal((await call(handler, '/api/live?country=US', {headers:from('203.0.113.2')})).status, 503);
  time += 60_001;
  assert.equal((await call(handler, '/api/live?country=US', {headers:from('203.0.113.1')})).status, 503);
  const score = '/api/keyword-score?country=KR&keyword=test';
  for (let i = 0; i < 20; i++) assert.notEqual((await call(handler, score, {headers:from('203.0.113.3')})).status, 429);
  assert.equal((await call(handler, score, {headers:from('203.0.113.3')})).status, 429);
  // A local dashboard uses the operator's own key and is not limited.
  const local = createLiveHandler({readKey:async () => null});
  for (let i = 0; i < 95; i++) assert.equal((await call(local, '/api/live?country=US')).status, 503);
});

test('a keyword list is filtered into only the videos its keywords cite', async () => {
  const observedAt = '2026-11-29T00:00:00.000Z';
  const source = chart('JP', observedAt);
  source.videos = Array.from({ length: 40 }, (_, index) => ({ videoId: 'video-' + String(index).padStart(5, '0'),
    rank: index + 1, title: index < 6 ? 'Camping stove review ' + index : 'Official video', categoryId: '10',
    channelId: 'channel-' + index, channel: 'Channel ' + index, views: 1000 * (41 - index),
    tags: index < 6 ? ['camping stove'] : [] }));
  const options = [];
  const handler = createLiveHandler({
    readArchiveCountry: (code, day, option) => { options.push(option); return code === 'JP' ? source : null; },
    readKey: () => assert.fail('archive must not refresh the live chart'),
    readStats: () => new Map(),
  });
  const query = '/api/filtered?mode=archive&' + new URLSearchParams({ country: 'JP', observedAt });
  const full = (await call(handler, query)).body.country;
  const slim = await call(handler, query + '&list=keywords');
  assert.equal(slim.status, 200);
  const cited = new Set(full.keywordRankings.flatMap(item => item.videoRanks));
  assert.ok(cited.size > 0 && cited.size < full.videos.length);
  assert.equal(slim.body.country.keywordOnly, true);
  assert.equal(slim.body.country.videoCount, full.videos.length);
  assert.deepEqual(slim.body.country.videos.map(video => video.rank), full.videos.map(video => video.rank).filter(rank => cited.has(rank)));
  assert.deepEqual(slim.body.country.keywordRankings, full.keywordRankings);
  assert.deepEqual(options, [undefined, { related: false }]);
  assert.equal((await call(handler, query + '&list=videos')).status, 400);
});
