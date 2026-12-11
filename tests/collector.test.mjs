import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { configuration, scheduleSlot } from '../worker/config.mjs';
import { checkDatabase } from '../worker/database.mjs';
import { requestJson, storedPayload } from '../worker/http.mjs';
import { fetchSnapshot } from '../worker/sources.mjs';
import { runCollection } from '../worker/run.mjs';
import { topicById, topicJob } from '../worker/youtube-topics.mjs';

const env = { EVERYCOLL_COUNTRIES: 'KR,US', X_BEARER_TOKEN: 'sample', TIKTOK_ACCESS_TOKEN: 'sample', TIKTOK_ADVERTISER_ID: 'sample',
  YOUTUBE_API_KEY: 'sample', THREADS_APP_TOKEN: 'sample', THREADS_USER_TOKEN: 'sample',
  THREADS_KEYWORDS: 'everycoll-demo', THREADS_OWN_POST_IDS: '18900000000000001' };
const sql = path => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('chart publication defaults to YouTube and respects an explicit source list', () => {
  assert.deepEqual(configuration({}).displaySources, ['most_popular']);
  assert.deepEqual(configuration({ EVERYCOLL_DISPLAY_SOURCES: '' }).displaySources, []);
  assert.deepEqual(configuration({ EVERYCOLL_DISPLAY_SOURCES: 'trending_topics' }).displaySources, ['trending_topics']);
});

test('the production worker role saves and retries a hundred evidenced keywords per category after a policy upgrade', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated;');
    for (const file of ['supabase/migrations/20261127083635_everycoll_trends.sql',
      'supabase/migrations/20261127084425_everycoll_display_scope.sql','deploy/hostinger/collector-role.sql',
      'supabase/migrations/20261129000000_everycoll_youtube_keywords.sql',
      'supabase/migrations/20261129010000_everycoll_topic_keywords.sql','supabase/migrations/20261129020000_everycoll_briefing_signups.sql',
      'supabase/migrations/20261129030000_everycoll_daily_briefings.sql','supabase/migrations/20261129031000_everycoll_daily_briefing_readers.sql']) await db.exec(await sql(file));
    const jobs = ['gaming','music'].map(id => topicJob('KR',topicById.get(id)));
    const config = {...configuration(env), jobs};
    const now = new Date();
    await db.exec('set role everycoll_worker');
    const collect = job => fetchSnapshot(job,env,async url => {
      const second = url.searchParams.has('pageToken');
      const name = job.key === 'gaming' ? 'Orion' : 'Lunar';
      const items = Array.from({length:50},(_, i) => {
        const n = i + (second ? 50 : 0);
        return {id:job.key + String(n).padStart(11-job.key.length,'0'), statistics:{viewCount:String(500+n)},contentDetails:{duration:'PT10M'},
          snippet: {title:name + ' ' + n, tags:[name + ' Horizon',...Array.from({length:6},(_,i)=>name+' topic '+(n*6+i))], channelId:'UC'+String(n).padStart(22,'0'), categoryId:job.params.videoCategoryId},
          status:{privacyStatus:'public'}};
      });
      return {payload:{items,...(!second && {nextPageToken:'two'})},http_status:200,fetched_at:now.toISOString()};
    });
    const run = () => runCollection(db,config,env,{now,collect,report:()=>{}});
    assert.equal((await run()).succeeded,2);
    assert.equal((await run()).skipped,2);
    await db.exec('reset role');
    const result = await db.query(`select r.scope_key,count(*)::int as terms,count(distinct k.term)::int as distinct_terms,
      bool_and(k.keyword_rank between 1 and 100) as ranks, bool_and(k.evidence->0->>'rank' is not null) as documented
      from everycoll.collection_runs r join everycoll.youtube_keywords k on k.run_id=r.id group by r.scope_key order by 1`);
    assert.deepEqual(result.rows,['gaming','music'].map(scope_key => ({scope_key,terms:100,distinct_terms:100,ranks:true,documented:true})));
    const tags = await db.query("select r.scope_key,k.term,k.evidence from everycoll.collection_runs r join everycoll.youtube_keywords k" +
      " on k.run_id=r.id where k.tag_count=20 order by r.scope_key");
    assert.deepEqual(tags.rows.map(k => k.term),['Orion Horizon','Lunar Horizon']);
    assert.ok(tags.rows.every(row => row.evidence.every(e => e.source==='tag' && e.tag===row.term)));
  } finally { await db.close(); }
});

test('YouTube top 100 follows the chart token and preserves positions across pages', async () => {
  const [job] = configuration({ EVERYCOLL_PLATFORMS: 'youtube', EVERYCOLL_LIMIT: '100' }).jobs;
  assert.equal(job.key, 'chart:top100');
  for (const secondSize of [50, 7]) {
    const pages = [];
    const result = await fetchSnapshot(job, env, async url => {
      const token = url.searchParams.get('pageToken');
      pages.push(token);
      assert.equal(url.searchParams.get('maxResults'), '50');
      const items = Array.from({ length: token ? secondSize : 50 }, (_, i) => ({
        id: String(i + (token ? 51 : 1)), snippet: { title: 'Minecraft Trailer' },
      }));
      return { http_status: 200, fetched_at: new Date().toISOString(),
        payload: { items, ...(token ? {} : { nextPageToken: 'next' }) } };
    });
    assert.deepEqual(pages, [null, 'next']);
    assert.deepEqual(result.responses.map(page => page.response_key), ['chart', 'chart:2']);
    assert.equal(result.items[0].attributes.editorialCategory.id,'game-release');
    assert.match(result.items[0].attributes.editorialCategory.basis,/Minecraft/i);
    assert.deepEqual(result.items.map(video => video.position), Array.from({ length: 50 + secondSize }, (_, i) => i + 1));
  }
});

test('the 1,000-video YouTube target pages through sparse results and leaves other sources at their limit', async () => {
  const settings = { EVERYCOLL_PLATFORMS: 'x,youtube', EVERYCOLL_COUNTRIES: 'KR', EVERYCOLL_LIMIT: '10', EVERYCOLL_YOUTUBE_LIMIT: '1000' };
  const [x, youtube] = configuration(settings).jobs;
  assert.equal(x.limit, 10);
  assert.equal(youtube.key, 'chart:categories1000');
  assert.equal(youtube.limit, 1000);
  assert.equal(configuration({ EVERYCOLL_PLATFORMS: 'youtube' }).jobs[0].limit, 1000);
  assert.throws(() => configuration({ ...settings, EVERYCOLL_YOUTUBE_LIMIT: '1001' }), /1-1000/);
  assert.throws(() => configuration({ ...settings, EVERYCOLL_LIMIT: '1000' }), /1-50/);
  let page = 0;
  let emitted = 0;
  const snapshot = await fetchSnapshot(youtube, env, async url => {
    assert.equal(url.searchParams.get('pageToken'), page ? 'cursor-' + page : null);
    assert.equal(url.searchParams.get('maxResults'), '50');
    const items = Array.from({ length: page === 2 ? 0 : 50 }, () => ({ id: String(++emitted), snippet: { title: 'Example' } }));
    return { http_status: 200, fetched_at: new Date().toISOString(), payload: { items, nextPageToken: 'cursor-' + ++page } };
  });
  assert.equal(snapshot.items.length, 1000);
  assert.equal(snapshot.items.at(-1).position, 1000);
  assert.equal(snapshot.responses.length, 21);
});

test('scheduled collection fills to 1000 unique videos across regional charts, retaining each source rank', async () => {
  const [job] = configuration({ EVERYCOLL_PLATFORMS: 'youtube', EVERYCOLL_COUNTRIES: 'KR' }).jobs;
  const item = id => ({ id: String(id), snippet: { title: 'Video ' + id } });
  const at = new Date().toISOString();
  const reply = (items, nextPageToken) => ({ fetched_at: at, http_status: 200, payload: { items, nextPageToken } });
  const requests = [];
  const snapshot = await fetchSnapshot(job, env, async url => {
    assert.equal(url.searchParams.get('regionCode'), 'KR');
    if (url.pathname.endsWith('videoCategories')) return reply(['10','17','20'].map(id => ({ id, snippet: { title: id } })));
    const id = url.searchParams.get('videoCategoryId');
    const page = Number(url.searchParams.get('pageToken') || 0);
    const size = Number(url.searchParams.get('maxResults'));
    requests.push([id, page]);
    if (!id) return reply(Array.from({ length: 50 }, (_, i) => item(page * 50 + i + 1)), page < 3 ? String(page + 1) : null);
    if (id === '17') throw Object.assign(new Error(), { code: 'unsupported_category' });
    const start = id === '10' ? 200 : 2000;
    const entries = Array.from({ length: size }, (_, i) => item(start + page * 50 + i));
    return reply(entries, String(page + 1));
  });
  const videos = snapshot.items.filter(item => item.kind === 'video');
  assert.equal(videos.length, 1000);
  assert.equal(new Set(videos.map(v => v.external_id)).size, 1000);
  assert.deepEqual(videos.map(v => v.position), Array.from({ length: 1000 }, (_, i) => i + 1));
  assert.deepEqual(videos[199].attributes.chartOrigin, { type: 'country', rank: 200 });
  assert.deepEqual(videos[200].attributes.chartOrigin, { type: 'category', categoryId: '10', label: '10', rank: 2 });
  assert.deepEqual(requests.slice(4, 9), [['10',0],['17',0],['20',0],['10',1],['20',1]]);
  assert.equal(new Set(snapshot.responses.map(r => r.response_key)).size, snapshot.responses.length);
  const unsupported = new URL('https://www.googleapis.com/youtube/v3/videos?chart=mostPopular&videoCategoryId=17');
  await assert.rejects(requestJson(unsupported, {}, { transport: async () =>
    Response.json({ error: { errors: [{ reason: 'notFound' }] } }, { status: 404 }) }), { code: 'unsupported_category' });
  await assert.rejects(fetchSnapshot(job, env, async url => {
    if (url.searchParams.get('videoCategoryId')) throw Object.assign(new Error(), { code: 'source_http_403' });
    return url.pathname.endsWith('videoCategories') ? reply([{ id: '10' }]) : reply([item(1)]);
  }), { code: 'source_http_403' });
});

test('the daily slot uses Seoul time even before 09:00 or on a delayed start', () => {
  assert.equal(scheduleSlot(new Date('2027-01-01T23:59:59Z')).toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(scheduleSlot(new Date('2027-01-02T00:00:00Z')).toISOString(), '2027-01-02T00:00:00.000Z');
  assert.equal(scheduleSlot(new Date('2027-01-02T02:00:00Z'), '10:30').toISOString(), '2027-01-02T01:30:00.000Z');
  assert.throws(() => configuration({ EVERYCOLL_TIME_KST: '30:70' }));
});

test('HTTP retries transient responses, honors long rate limits and keeps exact IDs', async () => {
  const statuses = [503, 200];
  const waits = [];
  const result = await requestJson('https://example.invalid', {}, {
    transport: async () => new Response('{"id":9007199254740993001}', { status: statuses.shift() }),
    sleep: async ms => waits.push(ms),
  });
  assert.deepEqual(waits, [1000]);
  assert.equal(result.payload.id, '9007199254740993001');
  await assert.rejects(requestJson('https://example.invalid', {}, {
    transport: async () => new Response('', { status: 429, headers: { 'Retry-After': '300' } }),
    sleep: async () => assert.fail('must not retry before reset'),
  }), { code: 'source_http_429' });
  const clean = storedPayload({ data: [{ access_token: 'sample', permalink: 'https://example.invalid/post/1' }],
    paging: { next: 'https://example.invalid/?access_token=sample' }, media: 'https://example.invalid/a?sig=sample' });
  assert.deepEqual(clean, { data: [{ permalink: 'https://example.invalid/post/1' }], media: null });
});

test('X discovers the national WOEID and timestamps the chart, and unsupported markets stay explicit', async () => {
  const job = configuration({ EVERYCOLL_PLATFORMS: 'x', EVERYCOLL_COUNTRIES: 'CA' }).jobs[0];
  const seen = [];
  const snapshot = await fetchSnapshot(job, env, async url => {
    seen.push(url.pathname);
    const locations = url.pathname === '/2/trends/locations';
    return { http_status: 200, fetched_at: locations ? '2027-01-01T00:00:00Z' : '2027-01-01T00:00:02Z',
      payload: locations ? { data: [{ place_type: 'town', country_code: 'CA', woeid: 2972 },
        { place_type: 'country', country_code: 'CA', woeid: 23424775 }] }
        : { data: [{ trend_name: 'Sample' }], meta: { location: { country_code: 'CA' } } } };
  });
  assert.deepEqual(seen, ['/2/trends/locations', '/2/trends/by/woeid/23424775']);
  assert.equal(snapshot.observedAt, '2027-01-01T00:00:02Z');
  assert.equal(snapshot.items[0].metrics.length, 0);
  await assert.rejects(fetchSnapshot(job, env, async () => ({
    http_status: 200, fetched_at: new Date().toISOString(), payload: { data: [] },
  })), { code: 'unsupported_market' });
});

test('a concurrent invocation skips all HTTP calls and database changes', async () => {
  const queries = [];
  const busy = { query: async sql => { queries.push(sql); return { rows: [{ acquired: false }] }; } };
  const logs = [];
  await runCollection(busy, configuration(env), env, { report: entry => logs.push(entry),
    collect: async () => assert.fail('lock holder owns the collection') });
  assert.equal(queries.length, 1);
  assert.equal(logs[0].status, 'already_running');
});

test('real SQL, RLS worker, source adapters, rollback, same-slot retry and retention', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated;');
    for (const file of ['supabase/migrations/20261127083635_everycoll_trends.sql',
      'supabase/migrations/20261127084425_everycoll_display_scope.sql', 'supabase/migrations/20261129000000_everycoll_youtube_keywords.sql',
      'supabase/tests/seed.sql', 'deploy/hostinger/collector-role.sql']) await db.exec(await sql(file));
    const { rows } = await db.query(`select r.source, a.response_key, a.payload from everycoll.api_responses a
      join everycoll.collection_runs r on a.run_id=r.id where r.dataset='test'`);
    const fixtures = new Map(rows.map(row => [row.source + '/' + row.response_key, row.payload]));
    const now = new Date();
    function simulated(job) {
      return async url => {
        const path = url.pathname;
        if (path.endsWith('/videoCategories')) return { payload: { items: [] }, http_status: 200, fetched_at: now.toISOString() };
        let key = 'chart:1';
        if (job.source === 'keyword_search') key = 'search:1';
        if (job.source === 'trending_topics') key = 'topics:1';
        if (job.source === 'post_insights') key = path.endsWith('/insights') ? 'insights:1' : 'media:1';
        let payload = structuredClone(fixtures.get(job.source + '/' + key));
        assert.ok(payload, 'fixture for ' + job.source + '/' + key);
        if (job.platform === 'x') payload.meta.location.country_code = job.country;
        if (job.platform === 'tiktok') payload = { code: 0, ...payload };
        return { payload, http_status: 200, fetched_at: now.toISOString() };
      };
    }
    // This live-tagged observation exists only in the isolated test database.
    await db.exec(`insert into everycoll.collection_runs
      (dataset,platform,source,api_version,access_scope,scope_key,reporting_window,scheduled_for,status,expires_at)
      values ('live','x','expiry-proof','v2','public','proof','snapshot',
              now()-interval '2 days','failed',now()-interval '1 day')`);
    await db.exec('set role everycoll_worker');
    await checkDatabase(db);
    const config = configuration(env, { includeTopicCharts: false });
    let introduceFailure = true;
    const calls = [];
    const reports = [];
    const run = () => runCollection(db, config, env, { now, report: row => reports.push(row), collect: async job => {
      calls.push([job.source, job.country]);
      const snapshot = await fetchSnapshot(job, env, simulated(job));
      if (job.source === 'most_popular' && job.country === 'US' && introduceFailure) {
        const video = snapshot.items.find(entry => entry.kind === 'video');
        video.metrics.push(video.metrics[0]);
      }
      return snapshot;
    } });
    assert.deepEqual(await run(), { succeeded: 8, failed: 1, skipped: 0, unsupported: 1 });
    await db.exec('reset role');
    const partial = await db.query(`select (select count(*)::int from everycoll.items i where i.run_id=r.id) as items,
      (select count(*)::int from everycoll.api_responses a where a.run_id=r.id) as raw
      from everycoll.collection_runs r where r.dataset='live' and r.status='failed'`);
    assert.deepEqual(partial.rows, [{ items: 0, raw: 0 }]);
    await db.exec('set role everycoll_worker');
    introduceFailure = false;
    calls.length = 0;
    assert.deepEqual(await run(), { succeeded: 1, failed: 0, skipped: 9, unsupported: 0 });
    assert.deepEqual(calls, [['most_popular', 'US']]);
    assert.deepEqual(await run(), { succeeded: 0, failed: 0, skipped: 10, unsupported: 0 });
    await db.exec('reset role');
    const metrics = await db.query(`select r.source, m.value::text as views from everycoll.collection_runs r
      join everycoll.items i on i.run_id=r.id
      left join everycoll.metrics m on m.run_id=i.run_id and m.item_key=i.item_key and m.metric_name='views'
      where r.dataset='live' and i.external_id='18900000000000001' order by r.source`);
    assert.deepEqual(metrics.rows, [{ source: 'keyword_search', views: null }, { source: 'post_insights', views: '4321' }]);
    assert.equal((await db.query('select count(*)::int as n from everycoll.live_rankings')).rows[0].n, 2);
    const keywords = await db.query(`select r.country_code, k.keyword_rank, k.term, k.best_video_rank, k.evidence
      from everycoll.youtube_keywords k join everycoll.collection_runs r on r.id=k.run_id order by 1,2`);
    assert.ok(keywords.rows.some(row => row.country_code === 'KR'));
    assert.ok(keywords.rows.some(row => row.country_code === 'US'));
    for (const row of keywords.rows) {
      assert.ok(row.keyword_rank > 0 && row.keyword_rank <= 1000);
      assert.equal(row.evidence[0].rank, row.best_video_rank);
    }
    assert.equal((await db.query("select has_table_privilege('everycoll_worker','everycoll.youtube_keywords','select') as allowed")).rows[0].allowed, false);
    assert.equal(reports[0].expired_removed >= 1, true);
    assert.ok(reports.some(row => row.error === '23505'));
  } finally { await db.close(); }
});

test('the worker can expand US and KR charts using evidence and channel registrations from each run', async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated;');
    for (const file of ['supabase/migrations/20261127083635_everycoll_trends.sql',
      'deploy/hostinger/collector-role.sql', 'supabase/migrations/20261130009000_everycoll_kr_video_chart.sql',
      'supabase/migrations/20261130010000_everycoll_chart_channel_country.sql']) await db.exec(await sql(file));
    const observed = new Date().toISOString();
    const national = new Map();
    for (const [country, scope, region] of [['KR','chart:categories1000','KR'], ['US','chart:categories1000','US'],
      ['JP','chart:categories1000','JP'], ['KR','gaming','KR'], ['US','gaming','US'], ['US','music','KR']]) {
      const base = scope === 'chart:categories1000';
      const {rows} = await db.query(`insert into everycoll.collection_runs
        (dataset,platform,source,api_version,access_scope,scope_key,country_code,reporting_window,scheduled_for,observed_at,status,expires_at,parameters)
        values ('live','youtube',$1,'v3','public',$2,$3,'snapshot',$4,$4,'succeeded',$4::timestamptz+interval '1 day',$5) returning id`,
      [base ? 'most_popular' : 'category_top', scope, country, observed, {regionCode:region}]);
      const run = rows[0].id;
      if (base) national.set(country,run);
      await db.query(`insert into everycoll.api_responses(run_id,response_key,endpoint,fetched_at,http_status,payload)
        values ($1,'chart','/youtube/v3/videos',$2,200,$3)`,[run, observed, {items:[country + '-' + scope]}]);
    }
    const start = country => db.query("insert into everycoll.kr_chart_work(run_id,cursor) values ($1,'{}')",[national.get(country)]);
    const channel = 'UC' + 'a'.repeat(22);
    const seed = (country, position, extra) => {
      const videoId = String(position).padStart(11,'0');
      return db.query(`insert into everycoll.kr_chart_videos(run_id,video_id,position,views,video)
        values ($1,$2,$3,10,$4)`,[national.get(country),videoId,position,{videoId,channelId:channel,...extra}]);
    };
    await db.exec('set role everycoll_worker');
    await start('KR');
    await seed('KR',1,{channelCountry:'KR'});
    await db.exec('reset role');
    await db.exec(await sql('supabase/migrations/20261130013000_everycoll_us_video_chart.sql'));
    await db.exec(await sql('supabase/migrations/20261210000000_everycoll_dashboard_read_policies.sql'));
    await db.exec('set role everycoll_worker');
    await start('US');
    await assert.rejects(start('JP'),{code:'42501'});
    for (const code of ['KR','US','JP']) {
      const {rows} = await db.query('select items from everycoll.kr_chart_sources($1) order by kind',[national.get(code)]);
      assert.deepEqual(rows.map(row=>row.items[0]), code==='JP' ? [] : [code+'-chart:categories1000',code+'-gaming']);
    }
    await seed('US',1,{});
    await seed('US',2,{chartOrigin:{channelCountry:'KR'}});
    await seed('US',3,{chartOrigin:{channelCountry:'US'}});
    await seed('KR',2,{}); // The US registration for the same channel belongs to a different run.
    await db.query(`insert into everycoll.kr_chart_registrations(run_id,channel_id,country_code,checked_at)
      values ($1,$2,'US',$3)`,[national.get('US'),channel,observed]);
    const {rows} = await db.query(`select video->>'channelCountry' as market, position
      from everycoll.kr_registered_chart_videos order by market,position`);
    assert.deepEqual(rows,[{market:'KR',position:1},{market:'US',position:1},{market:'US',position:3}]);
  } finally { await db.close(); }
});

test('stored pages keep prose that begins with a link and still drop signed or malformed bare links', () => {
  const kept = storedPayload({ title: 'https://example.com 공식 MV', note: 'http:// 오늘의 뉴스',
    caption: 'https://youtu.be/abc?key=1 new song', link: 'https://example.invalid/watch?v=1' });
  assert.deepEqual(kept, { title: 'https://example.com 공식 MV', note: 'http:// 오늘의 뉴스',
    caption: 'https://youtu.be/abc?key=1 new song', link: 'https://example.invalid/watch?v=1' });
  assert.deepEqual(storedPayload({ a: 'https://example.invalid/v?sig=abc', b: 'https://user:pw@example.invalid/', c: 'https://[bad' }),
    { a: null, b: null, c: null });
});

test('a quota refusal is recognised on every YouTube endpoint, not only search', async () => {
  const quota = () => Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 });
  for (const resource of ['videos', 'channels', 'search']) {
    await assert.rejects(requestJson(new URL('https://www.googleapis.com/youtube/v3/' + resource), {}, { transport: quota }),
      { code: 'source_quota' });
  }
  await assert.rejects(requestJson(new URL('https://www.googleapis.com/youtube/v3/videos'), {},
    { transport: () => Response.json({ error: { errors: [{ reason: 'forbidden' }] } }, { status: 403 }) }), { code: 'source_http_403' });
});
