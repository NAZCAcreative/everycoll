import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, utimes, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { parseArchiveDate, seoulDay } from '../dashboard/archive-date.mjs';
import { createLatestArchiveReader, parseArchiveCountry, prepareArchiveSnapshot } from '../dashboard/archive-snapshot.mjs';
import { createHostedArchive } from '../dashboard/hosted-archive.mjs';
import { parseRankingPage } from '../dashboard/ranking-pages.mjs';

test('a scoped archive returns one registered market and excludes foreign entries found in another regional chart', () => {
  const observedAt = '2026-11-29T00:00:00Z';
  const shared = { rank: 1, videoId: 'shared', title: 'Moon Harbor', channelId:'UC'+'a'.repeat(22),channelCountry:'KR' };
  const origin = { type: 'category', rank: 2, label: '게임' };
  const record = prepareArchiveSnapshot({ countries: [
    { code: 'US', observedAt, videos: [{ ...shared, rank: 8, chartOrigin: origin },
      { ...shared, videoId: 'us-only', channelId:'UC'+'b'.repeat(22),channelCountry:'US',title: 'Cedar City', rank: 9 }] },
    { code: 'KR', observedAt, videos: [shared] },
  ] });
  const kr = JSON.parse(record.response('KR').content);
  assert.equal(kr.archiveDate, '2026-11-29');
  assert.deepEqual(kr.availableDates, ['2026-11-29']);
  assert.equal(kr.country.code, 'KR');
  assert.deepEqual(kr.country.videos.map(v => v.videoId), ['shared']);
  assert.deepEqual(kr.otherRanks, {});
  assert.deepEqual(JSON.parse(record.response('US').content).country.videos.map(v=>v.videoId),['us-only']);
  assert.equal(kr.countries.length, 10);
  assert.ok(kr.countries.every(c => !('videos' in c)));
  assert.equal(record.response('KR'), record.response('KR'));
  assert.notEqual(record.response('KR').tag, record.response('US').tag);
  const all = JSON.parse(record.response(null).content).countries;
  assert.deepEqual(all.map(c => c.code), ['KR','US']);
  assert.deepEqual(all[0], kr.country);
  const missing = JSON.parse(record.response('JP').content);
  assert.equal(missing.country.status, 'missing');
  assert.deepEqual(missing.country.videos, []);
  assert.equal(parseArchiveCountry(new URLSearchParams('country=us')), 'US');
  assert.equal(parseArchiveCountry(new URLSearchParams()), null);
  for (const query of ['country=', 'country=XX', 'country=US&country=KR']) {
    assert.throws(() => parseArchiveCountry(new URLSearchParams(query)), { code: 'invalid_country' });
  }
});

test('latest and calendar readers pick up the new KST collection after a recent pre-09:00 snapshot', async t => {
  const file = join(tmpdir(), 'everycoll-archive-' + randomUUID() + '.json');
  t.after(() => unlink(file));
  const previous = '2026-11-30', today = '2026-12-01';
  const before = new Date('2026-12-01T08:59:00+09:00');
  const now = Date.parse('2026-12-01T09:05:00+09:00');
  const snapshot = {archiveDate:previous,availableDates:[previous],validUntil:'2026-12-07T00:00:00Z',countries:[]};
  for (const requested of [undefined,today]) {
    await writeFile(file,JSON.stringify(snapshot));
    await utimes(file,before,before);
    const latest = createLatestArchiveReader(file,() => writeFile(file,JSON.stringify({
      ...snapshot,archiveDate:today,availableDates:[today,previous]
    })),900_000,() => now);
    assert.equal((await latest(requested)).archiveDate,today);
  }
});

test('a valid local archive is readable during a refresh; a new date waits for the updated index and expired data stays unavailable', { timeout: 4000 }, async t => {
  const file = join(tmpdir(), 'everycoll-archive-' + randomUUID() + '.json');
  t.after(() => unlink(file));
  const now = Date.parse('2026-11-29T01:00:00Z');
  const day = '2026-11-29', next = '2026-11-30';
  const data = { archiveDate: day, availableDates: [day], validUntil: '2026-12-06T00:00:00Z', countries: [] };
  await writeFile(file, JSON.stringify(data));
  const old = new Date(now - 3_600_000);
  await utimes(file, old, old);
  let finish, secondRefresh, attempts = 0;
  const pending = new Promise(resolve => { finish = resolve; });
  const refreshingNewDate = new Promise(resolve => { secondRefresh = resolve; });
  const latest = createLatestArchiveReader(file, () => {
    if (++attempts === 2) secondRefresh();
    return pending;
  }, 900_000, () => now);
  assert.equal((await latest(day)).archiveDate, day);
  const newer = latest(next);
  await refreshingNewDate;
  await writeFile(file, JSON.stringify({ ...data, archiveDate: next, availableDates: [next, day] }));
  finish();
  assert.equal((await newer).archiveDate, next);
  const expired = createLatestArchiveReader(file, async () => {}, 900_000, () => Date.parse(data.validUntil));
  await assert.rejects(expired(), { code: 'rankings_expired' });
});

test('the latest record button works on an unpinned archive and after choosing a date', async () => {
  const elements = new Map();
  const document = {
    addEventListener() {},
    createElement: () => ({ style: {}, setAttribute() {} }),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { disabled: false, append() {}, replaceChildren() {}, addEventListener() {} });
      return elements.get(id);
    },
  };
  const picker = document.getElementById('archiveCalendar');
  let returnedFocus = false;
  picker.querySelector = () => ({ focus() { returnedFocus = true; } });
  const choices = [];
  const script = await readFile(new URL('../dashboard/public/archive-calendar.js', import.meta.url), 'utf8');
  const render = runInNewContext(script + '\ncreateArchiveCalendar(onSelect)', { document, onSelect: day => choices.push(day) });
  const days = ['2026-11-29','2026-11-28'];
  for (const [available, selected] of [[days,days[0]], [days,days[1]], [[], '']]) {
    picker.open = true;
    returnedFocus = false;
    render(available, selected);
    const latest = document.getElementById('calendarLatest');
    assert.equal(latest.disabled, false);
    latest.onclick();
    assert.equal(picker.open, false);
    assert.equal(returnedFocus, true);
  }
  assert.deepEqual(choices, ['', '', '']);
});

test('calendar uses the KST observation day and selects one coherent, unexpired batch on that date', async () => {
  const db = new PGlite();
  const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
  try {
    await db.exec('create role anon; create role authenticated;');
    for (const name of ['20261127083635_everycoll_trends', '20261127084425_everycoll_display_scope', '20261129000000_everycoll_youtube_keywords',
      '20261130009000_everycoll_kr_video_chart','20261130010000_everycoll_chart_channel_country',
      '20261130013000_everycoll_us_video_chart']) {
      await db.exec(await read('supabase/migrations/' + name + '.sql'));
    }
    const oneDay = 86_400_000;
    const firstDay = seoulDay(new Date(Date.now() - 3 * oneDay).toISOString());
    const nextDay = seoulDay(new Date(Date.now() - 2 * oneDay).toISOString());
    const slot = firstDay + 'T00:00:00Z';
    const beforeMidnight = firstDay + 'T14:59:00Z', afterMidnight = firstDay + 'T15:01:00Z';
    for (const [scope, country, at] of [
      ['chart:top100','KR',beforeMidnight], ['chart:top1000','US',afterMidnight],
      ['chart:categories1000','KR',afterMidnight], ['chart:categories1000','JP',beforeMidnight],
    ]) {
      await db.query(`insert into everycoll.collection_runs
        (dataset,platform,source,api_version,access_scope,scope_key,country_code,reporting_window,scheduled_for,observed_at,status,expires_at)
        values ('live','youtube','most_popular','v3','public',$1,$2,'snapshot',$3,$4,'succeeded',now()+interval '1 day')`,
      [scope, country, slot, at]);
    }
    const sql = await read('dashboard/rankings.sql');
    const query = async (day, country=null, scheduledFor=null, scope=null) =>
      JSON.parse((await db.query(sql, [day,country,scheduledFor,scope,false,false])).rows[0].snapshot);
    const latest = await query(null);
    assert.deepEqual(latest.availableDates, [nextDay, firstDay]);
    assert.equal(latest.archiveDate, nextDay);
    assert.deepEqual(latest.countries.filter(c => c.status === 'succeeded').map(c => c.code), ['KR']);
    const first = await query(firstDay);
    assert.equal(first.archiveDate, firstDay);
    assert.deepEqual(first.countries.filter(c => c.status === 'succeeded').map(c => c.code), ['JP']);
    assert.equal((await query('2000-01-01')).archiveDate, null);
    const base = (await db.query("select id from everycoll.collection_runs where country_code='KR' and scope_key='chart:categories1000'")).rows[0].id;
    await db.query("insert into everycoll.kr_chart_work(run_id,cursor,outcome) values ($1,'{}','target_reached')",[base]);
    await db.query(`insert into everycoll.kr_chart_videos(run_id,video_id,position,views,video)
      select $1,lpad(i::text,11,'0'),i,i,jsonb_build_object('rank',i,'views',i,'videoId',lpad(i::text,11,'0'),'observedAt',$2::text,
        'channelId','UC'||repeat('k',22),'channelCountry',case when i=10002 then 'US' else 'KR' end)
      from generate_series(1,10002) i`,[base,afterMidnight]);
    const expansion = (await query(nextDay)).countries.find(c=>c.code==='KR').expandedChart;
    assert.equal(expansion.count,10000);
    const manifest=await query(nextDay,'index');
    assert.equal(manifest.countries.length,10);
    assert.ok(manifest.countries.every(c=>c.videos.length===0));
    const pinned=await query(nextDay,'KR',manifest.scheduledFor,manifest.scopeKey);
    assert.deepEqual(pinned.countries.map(c=>c.code),['KR']);
    assert.deepEqual(pinned.countries[0].expandedChart,expansion);
    const pageSql=await read('dashboard/kr-chart-page.sql');
    const page=async offset=>(await db.query(pageSql,[expansion.runId,[expansion.positions[offset]],false])).rows[0].videos;
    assert.equal((await page(0))[0].rank,10001);
    assert.equal((await page(9999))[0].rank,2);
    const usRun = (await db.query(`insert into everycoll.collection_runs
      (dataset,platform,source,api_version,access_scope,scope_key,country_code,reporting_window,scheduled_for,observed_at,status,expires_at)
      values ('live','youtube','most_popular','v3','public','chart:categories1000','US','snapshot',$1,$2,'succeeded',now()+interval '1 day')
      returning id`,[slot,afterMidnight])).rows[0].id;
    await db.query("insert into everycoll.kr_chart_work(run_id,cursor,outcome) values ($1,'{}','source_quota')",[usRun]);
    await db.query(`insert into everycoll.kr_chart_videos(run_id,video_id,position,views,video)
      select $1,lpad(i::text,11,'0'),i,i,jsonb_build_object('videoId',lpad(i::text,11,'0'),'rank',i,'views',i,'observedAt',$2::text,
        'channelId','UC'||repeat('u',22),'channelCountry',case when i=1002 then 'KR' else 'US' end)
      from generate_series(1000,1002) i`,[usRun,afterMidnight]);
    const usSnapshot = await query(nextDay,'US',manifest.scheduledFor,manifest.scopeKey);
    const us = usSnapshot.countries[0].expandedChart;
    assert.equal(us.runId,usRun);
    assert.equal(us.target,10000);
    assert.equal(us.count,2);
    assert.deepEqual(us.positions,[1001,1000]);
    us.videos = (await db.query(pageSql,[usRun,us.positions,false])).rows[0].videos;
    const usCountry = JSON.parse(prepareArchiveSnapshot(usSnapshot).response('US').content).country;
    assert.equal(usCountry.videoTarget,10000);
    assert.deepEqual(usCountry.videos.map(v=>[v.channelCountry,v.rank]),[['US',1001],['US',1000]]);
    assert.equal((await query(nextDay,'KR')).countries[0].expandedChart.count,10000);
    assert.ok((await query(firstDay)).countries.every(c=>c.expandedChart===null));
    const readRow = async (sql, values) => (await db.query(sql, values)).rows[0];
    assert.deepEqual((await createHostedArchive(readRow).index()).availableDates, []);
    assert.deepEqual((await readRow(pageSql, [usRun, us.positions, true])).videos, []);
    await db.query('update everycoll.collection_runs set dashboard_allowed=true where id=$1', [usRun]);
    const hosted = createHostedArchive(readRow);
    assert.deepEqual((await hosted.index()).availableDates, [nextDay]);
    await assert.rejects(hosted.rankings(firstDay), {code:'archive_not_found'});
    const publicBatch = await hosted.rankings(nextDay);
    assert.equal(publicBatch.sources.get('KR').status, 'missing');
    assert.deepEqual(publicBatch.sources.get('US').videos.map(v=>v.rank), [1001,1000]);
    assert.equal(JSON.parse((await hosted.rankings(nextDay,'US')).response('US').content).country.videos.length, 2);
    const shared = us.videos[0];
    const thRun = (await db.query(`insert into everycoll.collection_runs
      (dataset,platform,source,api_version,access_scope,scope_key,country_code,reporting_window,scheduled_for,observed_at,status,expires_at,dashboard_allowed)
      values ('live','youtube','most_popular','v3','public','chart:categories1000','TH','snapshot',$1,$2,'succeeded',now()+interval '1 day',true)
      returning id`,[slot,afterMidnight])).rows[0].id;
    await db.query(`insert into everycoll.items(run_id,item_key,kind,external_id,author_external_id,title,position,position_basis,attributes)
      values ($1,'video:shared','video',$2,$3,'Shared',1,'response_order','{}')`,[thRun,shared.videoId,shared.channelId]);
    const topicRun = (await db.query(`insert into everycoll.collection_runs
      (dataset,platform,source,api_version,access_scope,scope_key,country_code,reporting_window,scheduled_for,observed_at,status,expires_at,dashboard_allowed)
      values ('live','youtube','category_top','v3','public','gaming','TH','snapshot',$1,$2,'succeeded',now()+interval '1 day',true)
      returning id`,[slot,afterMidnight])).rows[0].id;
    await db.query(`insert into everycoll.api_responses(run_id,response_key,endpoint,fetched_at,http_status,payload)
      values ($1,'local:channels','/youtube/v3/channels',$2,200,$3)`,[topicRun,afterMidnight,
      JSON.stringify({items:[{id:shared.channelId,snippet:{country:'TH'}}]})]);
    const updated = createHostedArchive(readRow);
    const regional = (await updated.regional(nextDay,'TH')).regionalSources.get('TH');
    assert.equal(regional.videos[0].channelCountry,'TH');
    assert.equal(Date.parse(regional.videos[0].channelCountryCheckedAt),Date.parse(afterMidnight));
    const paged = await updated.rankingPage(nextDay,'US',parseRankingPage(new URLSearchParams()),
      async videos=>videos, async charts=>charts);
    assert.equal(paged.archiveDate,nextDay);
    assert.deepEqual(paged.country.videos.map(v=>v.rank),[1001,1000]);
    assert.equal(paged.country.pageInfo.total,2);
    assert.equal((await updated.relatedRanks(nextDay,'US',shared.videoId))[0].code,'TH');
    const scoped = JSON.parse((await updated.rankings(nextDay,'US')).response('US').content);
    const all = JSON.parse((await updated.rankings(nextDay)).response('US').content);
    assert.deepEqual(scoped.otherRanks, all.otherRanks);
    assert.equal(scoped.otherRanks[shared.videoId][0].code, 'TH');
    assert.equal((await updated.regional(nextDay,'US')).regionalSources.get('US').videos.length, 0);
    // A registration can admit an older candidate without appending a position.
    await db.query(`update everycoll.kr_chart_videos set video=video-'channelCountry'
      where run_id=$1 and position=1002`,[usRun]);
    await db.query(`insert into everycoll.kr_chart_registrations values ($1,$2,'US',now())`,[usRun,shared.channelId]);
    const freshPage = await createHostedArchive(readRow).rankingPage(nextDay,'US',parseRankingPage(new URLSearchParams()),
      async videos=>videos, async charts=>charts);
    assert.deepEqual(freshPage.country.videos.map(v=>v.rank),[1002,1001,1000]);
    assert.equal(parseArchiveDate(new URLSearchParams('date=2028-02-29')), '2028-02-29');
    for (const input of ['date=2026-02-29', 'date=2026-11-29&date=2026-11-28', 'date=']) {
      assert.throws(() => parseArchiveDate(new URLSearchParams(input)), { code: 'invalid_date' });
    }
  } finally { await db.close(); }
});

test('topic archive keeps each regional list and its counts on the selected observation day', async () => {
  const db = new PGlite();
  const read = file => readFile(new URL('../' + file, import.meta.url), 'utf8');
  try {
    await db.exec('create role anon; create role authenticated;');
    await db.exec(await read('supabase/migrations/20261127083635_everycoll_trends.sql'));
    await db.exec(await read('supabase/migrations/20261127084425_everycoll_display_scope.sql'));
    await db.exec(await read('supabase/migrations/20261129000000_everycoll_youtube_keywords.sql'));
    const yesterday = seoulDay(new Date(Date.now() - 86_400_000).toISOString());
    const earlier = seoulDay(new Date(Date.now() - 2 * 86_400_000).toISOString());
    for (const [code,topic,day,title] of [['KR','travel',earlier,'old'],['KR','travel',yesterday,'new'],
      ['KR','gaming',earlier,'game'],['US','education',yesterday,'US video']]) {
      const at = day + 'T00:00:00Z';
      const run = await db.query("insert into everycoll.collection_runs (dataset,platform,source,api_version,access_scope,scope_key," +
        "country_code,reporting_window,scheduled_for,observed_at,status,expires_at) values " +
        "('live','youtube','category_top','v3','public',$1,$2,'snapshot',$3,$3,'succeeded',now()+interval '1 day') returning id",
      [topic,code,at]);
      await db.query("insert into everycoll.items(run_id,item_key,kind,external_id,title,position,position_basis,attributes)" +
        " values ($1,'video:one','video','one',$2,1,'response_order',$3)", [run.rows[0].id,title,
        JSON.stringify({chartOrigin:{type:'views',rank:1}})]);
      await db.query("insert into everycoll.youtube_keywords (run_id,keyword_rank,term,video_count,channel_count," +
        "unknown_channel_video_count,best_video_rank,title_count,tag_count,evidence) values ($1,1,$2,1,0,1,1,1,0,$3)",
      [run.rows[0].id,title,JSON.stringify([{rank:1,source:'title'}])]);
    }
    const sql = await read('dashboard/topic-rankings.sql');
    const get = async (day,topic,code='KR',focus=null) => JSON.parse((await db.query(sql,[day,code,topic,false,focus])).rows[0].snapshot);
    const first = await get(earlier,'travel');
    assert.deepEqual(first.counts,{gaming:1,travel:1});
    assert.equal(Date.parse(first.scheduledFor), Date.parse(earlier + 'T00:00:00Z'));
    assert.deepEqual(first.legacyEntries,{gaming:[['one','views']],travel:[['one','views']]});
    assert.deepEqual(first.keywordCounts,{gaming:1,travel:1});
    assert.deepEqual(first.storedKeywords.map(k => k.term),['old']);
    assert.equal(first.videos[0].title,'old');
    assert.equal(first.videos[0].chartOrigin.type,'views');
    assert.equal((await get(null,'travel')).videos[0].title,'new');
    assert.deepEqual((await get(yesterday,'gaming')).videos,[]);
    assert.equal((await get(yesterday,'gaming')).storedKeywords,null);
    assert.deepEqual((await get(null,'travel')).storedKeywords.map(k => k.term),['new']);
    assert.equal((await get(yesterday,'education')).status,'missing');
    assert.equal((await get(yesterday,'education','US')).videos[0].title,'US video');
    await db.exec("update everycoll.collection_runs set parameters='{\"ranking\":\"regional_charts\"}'; " +
      "update everycoll.items set source_category='19',attributes='{\"chartOrigin\":{\"type\":\"category\"}}' where kind='video'");
    assert.deepEqual((await get(earlier,'travel')).legacyEntries.travel[0],['one','category',{title:'old',categoryId:'19',chartOrigin:{type:'category'}}]);
    await db.exec("update everycoll.collection_runs set parameters='{\"ranking\":\"regional_charts\",\"categoryEvidenceVersion\":2}'");
    assert.deepEqual((await get(earlier,'travel')).legacyEntries,{});
    const { rows: [source] } = await db.query("update everycoll.collection_runs set parameters=parameters || " +
      "'{\"regionCode\":\"KR\",\"videoCategoryId\":\"19\"}' where country_code='KR' and scope_key='travel' " +
      "and (observed_at at time zone 'Asia/Seoul')::date=$1 returning id", [earlier]);
    const row = (id, privacyStatus='public') => ({id, snippet:{title:id, categoryId:'19'}, status:{privacyStatus}});
    for (const [page,items] of [['chart:1',[row('private','private'),row('first')]],['chart:2',[row('later')]],
      ['regional:chart:1',[row('wrong-source')]],['search',[row('not-a-chart')]]]) {
      await db.query("insert into everycoll.api_responses(run_id,response_key,endpoint,fetched_at,http_status,payload) " +
        "values ($1,$2,'/youtube/v3/videos',$3,200,$4)", [source.id,page,earlier + 'T00:00:00Z', JSON.stringify({items})]);
    }
    const market = await get(earlier,'all');
    assert.deepEqual(Object.keys(market.topics).sort(),['gaming','travel']);
    assert.deepEqual(market.topics.travel.videos.slice(0,2).map(v => [v.videoId,v.chartOrigin.rank]),[['first',2],['later',3]]);
    assert.equal(market.topics.travel.videos.length,3);
    assert.deepEqual(Object.keys((await get(yesterday,'all','US')).topics),['education']);
    await db.query("update everycoll.collection_runs set parameters=parameters || '{\"localChannelSearch\":3}' where id=$1",[source.id]);
    const channel = 'UC' + 'a'.repeat(22);
    for (const [key, endpoint, day] of [['local:search','search',earlier],['local:channels','channels',earlier],
      ['local:regional-videos','videos',earlier],['local:uploads:'+channel,'playlistItems',earlier],['local:videos','videos',yesterday],
      ['local:regional-channels','search',earlier]]) {
      await db.query("insert into everycoll.api_responses(run_id,response_key,endpoint,fetched_at,http_status,payload) " +
        "values ($1,$2,$3,$4,200,'{\"items\":[]}')",[source.id,key,'/youtube/v3/'+endpoint,day+'T00:00:00Z']);
    }
    const travel = (await get(earlier,'all')).topics.travel;
    const focused = await get(earlier,'all','KR','travel');
    assert.deepEqual(focused.topics,{travel});
    assert.equal(focused.scheduledFor,first.scheduledFor);
    assert.equal(focused.validUntil,first.validUntil);
    assert.deepEqual(travel.channelPageKeys,['local:channels','local:regional-videos','local:search','local:uploads:'+channel]);
    const pageSql = await read('dashboard/topic-channel-pages.sql');
    const page = async (keys,code,day) => (await db.query(pageSql,[
      JSON.stringify(keys.map(key=>({run_id:travel.runId,response_key:key}))),code,day,false
    ])).rows[0].pages;
    const firstPage = await page(travel.channelPageKeys.slice(0,2),'KR',earlier);
    const secondPage = await page(travel.channelPageKeys.slice(2),'KR',earlier);
    assert.deepEqual([...firstPage,...secondPage].map(p=>p.response_key),travel.channelPageKeys);
    assert.deepEqual(firstPage[0].payload,{items:[]});
    assert.deepEqual(await page(travel.channelPageKeys,'US',earlier),[]);
    assert.deepEqual(await page(travel.channelPageKeys,'KR',yesterday),[]);
    const readRow = async (sql, values) => (await db.query(sql, values)).rows[0];
    const hosted = createHostedArchive(readRow);
    assert.deepEqual((await hosted.topics('KR', earlier)).topics, {});
    await db.query('update everycoll.collection_runs set dashboard_allowed=true where id=$1', [source.id]);
    const visible = await hosted.topics('KR', earlier);
    assert.deepEqual(Object.keys(visible.topics), ['travel']);
    assert.equal(visible.topics.travel.channelPages.length, travel.channelPageKeys.length);
    await db.query("update everycoll.collection_runs set parameters=parameters || '{\"regionCode\":\"US\"}' where id=$1",[source.id]);
    assert.equal((await get(earlier,'all')).topics.travel.channelPageKeys,null);
  } finally { await db.close(); }
});
