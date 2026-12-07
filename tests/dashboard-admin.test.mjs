import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createAccounts } from '../dashboard/accounts.mjs';
import { createDashboard } from '../dashboard/application.mjs';
import { createCollectionCountries } from '../dashboard/collection-countries.mjs';
import { createHostedArchive } from '../dashboard/hosted-archive.mjs';
import { marketPlan } from '../worker/youtube-discovery.mjs';
import { pausedCountries, retryRequest } from '../worker/database.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');

test('members sign in to see the service and only administrators manage members', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create role everycoll_dashboard;');
  for (const name of ['20261127083635_everycoll_trends.sql', '20261127084425_everycoll_display_scope.sql',
    '20261129000000_everycoll_youtube_keywords.sql', '20261129020000_everycoll_briefing_signups.sql',
    '20261130012000_everycoll_accounts.sql', '20261204000000_everycoll_google_login.sql', '20261205000000_everycoll_admin.sql',
    '20261206000000_everycoll_collection_countries.sql', '20261207000000_everycoll_admin_insights.sql',
    '20261208000000_everycoll_forecast_evidence.sql']) {
    if (name === '20261208000000_everycoll_forecast_evidence.sql') {
      // A pre-migration forecast has no proof of the source chart's display approval.
      await db.exec(`insert into everycoll.keyword_forecasts(country_code,target_day,position,term,today_rank)
          values ('PH',current_date,1,'legacy fixture',1);
        insert into everycoll.keyword_forecast_scores(country_code,target_day,size,hits,hits50)
          values ('PH',current_date,1,1,1)`);
    }
    await db.exec(await readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8'));
  }
  const call = name => async (action, token, data) => (await db.query(
    'select everycoll.' + name + '($1,$2,$3::jsonb) as result', [action, token, JSON.stringify(data)])).rows[0].result;
  const storage = call('account_access');
  let time = Date.now();
  const accounts = createAccounts({storage, now:() => time});
  const review = {day:'2026-12-04', reviewedAt:'2026-12-04T15:10:00Z', countries:[{code:'KR', target:1000, verifiedVideos:1000, shortfall:0}]};
  const countries = createCollectionCountries({storage:call('collection_access'), now:() => time});
  const archive = {index:async () => ({archiveDate:'2026-12-05', availableDates:['2026-12-05','2026-12-04']}), review:async () => review};
  const server = createServer(createDashboard({archive, accounts, countries, adminStorage:call('admin_access')}));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;

  let serial = 0;
  async function signIn(subject, admin) {
    const token = Buffer.alloc(32, ++serial).toString('base64url');
    const user = await storage('google_login', digest(token), {subject, briefingHandle:digest('handle' + subject),
      ...(admin !== undefined && {admin})});
    return {id:user.id, username:user.username, error:user.error, cookie:'everycoll_session=' + token};
  }
  async function visit(who, path, body) {
    const response = await fetch(base + path, {redirect:'manual', method:body ? 'POST' : 'GET',
      headers:{...(who && {cookie:who.cookie, 'x-everycoll-account':who.actor ?? who.id}),
        ...(body && {'content-type':'application/json', origin:base})}, ...(body && {body:JSON.stringify(body)})});
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch {}
    return {status:response.status, text, json, location:response.headers.get('location')};
  }

  const admin = await signIn('admin-subject', true);
  const member = await signIn('member-subject', false);
  const other = await signIn('other-subject', false);

  await t.test('a signed-in member opens the studio and the briefing but not the administration', async () => {
    assert.match((await visit(member, '/studio')).text, /id="studioCatalog"/);
    assert.match((await visit(member, '/briefing')).text, /id="discovery"/);
    assert.equal((await visit(member, '/api/briefing/options')).json.countries.length, 10);
    assert.deepEqual((await visit(member, '/api/account/session')).json, {user:{id:member.id, username:member.username}});
    assert.equal((await visit(member, '/admin')).status, 404);
    assert.deepEqual((await visit(member, '/api/admin/overview')).json, {error:'forbidden'});
    assert.equal((await visit(member, '/api/admin/member', {id:other.id, action:'block'})).status, 403);
    assert.equal((await visit(null, '/admin')).location, '/?next=%2Fadmin');
  });

  await t.test('an administrator sees member and collection figures without any address', async () => {
    assert.match((await visit(admin, '/admin')).text, /<title>Everycoll · 관리자<\/title>/);
    assert.deepEqual((await visit(admin, '/api/account/session')).json.user, {id:admin.id, username:admin.username, admin:true});
    await storage('add', digest(Buffer.alloc(32, 2).toString('base64url')), {actor:member.id, videoId:'abcdefghijk'});
    await db.query(`insert into everycoll.briefing_signups(email,manage_hash,country_code,topics,consent_version)
      values('reader@example.test',$1,'JP','{music}','briefing-v1')`, [digest('handlemember-subject')]);
    await db.query(`insert into everycoll.collection_runs(dataset,platform,source,api_version,access_scope,scope_key,country_code,
        reporting_window,scheduled_for,observed_at,status,error_code,expires_at)
      values('live','youtube','most_popular','v3','public','default','KR','daily',now()-interval '1 hour',now(),'succeeded',null,now()+interval '1 day'),
        ('live','youtube','most_popular','v3','public','default','US','daily',now()-interval '2 hours',null,'failed','quota',now()+interval '1 day'),
        ('test','youtube','most_popular','v3','public','default','JP','daily',now()-interval '2 hours',null,'failed','fixture',now()+interval '1 day')`);
    const {countries:switches, notice, retry, ...json} = (await visit(admin, '/api/admin/overview')).json;
    assert.deepEqual([notice.enabled, notice.message, retry], [false, '', null]);
    assert.deepEqual(switches.map(item => [item.code, item.name, item.enabled]).slice(0, 3),
      [['KR','한국',true], ['US','미국',true], ['JP','일본',true]]);
    assert.equal(switches.length, 10);
    assert.deepEqual({...json, failures:json.failures.map(({scheduledFor, ...rest}) => rest)}, {
      members:3, newMembers:3, recentMembers:3, sessions:3, admins:1, blocked:0, candidates:1, subscriptions:1,
      runs:{succeeded:1, failed:1}, failures:[{platform:'youtube', source:'most_popular', country:'US', error:'quota'}],
      collection:{archiveDate:'2026-12-05', availableDates:['2026-12-05','2026-12-04'], review}, hosted:false,
    });
    const list = (await visit(admin, '/api/admin/members')).json;
    assert.equal(list.total, 3);
    assert.deepEqual(list.members.map(row => row.id).sort(), [admin.id, member.id, other.id].sort());
    const row = list.members.find(item => item.id === member.id);
    assert.deepEqual({...row, createdAt:null, lastLogin:null}, {id:member.id, username:member.username, createdAt:null,
      admin:false, blocked:false, google:true, sessions:1, lastLogin:null, candidates:1, briefingCountry:'JP'});
    assert.ok(Math.abs(Date.parse(row.lastLogin) - Date.now()) < 60_000);
    assert.ok(!JSON.stringify(list).includes('example.test') && !JSON.stringify(list).includes('subject'));
    const found = (await visit(admin, '/api/admin/members?search=' + member.id)).json;
    assert.deepEqual([found.total, found.members.map(item => item.id)], [1, [member.id]]);
    assert.equal((await visit(admin, '/api/admin/members?search=' + encodeURIComponent('없는 회원'))).json.total, 0);
    assert.equal((await visit(admin, '/api/admin/members?offset=-1')).status, 400);
  });

  await t.test('blocking signs a member out everywhere until the block is lifted', async () => {
    assert.equal((await visit({...admin, actor:member.id}, '/api/admin/member', {id:member.id, action:'block'})).status, 409);
    assert.equal((await fetch(base + '/api/admin/member', {method:'POST', body:JSON.stringify({id:member.id, action:'block'}),
      headers:{cookie:admin.cookie, 'x-everycoll-account':admin.id, 'content-type':'application/json', origin:'https://other.test'}})).status, 403);
    for (const id of [admin.id, 'not-an-id']) {
      const refused = await visit(admin, '/api/admin/member', {id, action:'block'});
      assert.deepEqual([refused.status, refused.json.error], id === admin.id ? [409, 'protected'] : [400, 'invalid_request']);
    }
    assert.equal((await visit(admin, '/api/admin/member', {id:member.id, action:'remove'})).status, 400);
    assert.equal((await visit(member, '/studio')).status, 200);
    assert.deepEqual((await visit(admin, '/api/admin/member', {id:member.id, action:'block'})).json, {changed:1});
    assert.equal((await visit(member, '/studio')).location, '/?next=%2Fstudio');
    assert.equal((await visit(member, '/api/rankings/dates')).status, 401);
    assert.equal((await signIn('member-subject', false)).error, 'blocked');
    assert.equal((await visit(admin, '/api/admin/overview')).json.blocked, 1);
    assert.deepEqual((await visit(admin, '/api/admin/member', {id:member.id, action:'unblock'})).json, {changed:1});
    const back = await signIn('member-subject', false);
    assert.equal(back.id, member.id);
    assert.equal((await visit(back, '/studio')).status, 200);
    assert.deepEqual((await visit(admin, '/api/admin/member', {id:other.id, action:'signOut'})).json, {changed:1});
    assert.equal((await visit(other, '/briefing')).status, 303);
  });

  await t.test('administration follows the configured list at the next sign-in and cannot be called by other roles', async () => {
    const promoted = await signIn('other-subject', true);
    assert.equal((await visit(promoted, '/api/admin/overview')).status, 200);
    assert.equal((await visit(admin, '/api/admin/member', {id:promoted.id, action:'block'})).json.error, 'protected');
    const demoted = await signIn('other-subject', false);
    assert.equal((await visit(demoted, '/admin')).status, 404);
    // A member confirmed moments ago is reused briefly; the administration check is not.
    assert.equal((await visit(promoted, '/api/admin/overview')).status, 403);
    assert.deepEqual((await db.query(`select has_function_privilege('anon','everycoll.admin_access(text,text,jsonb)','execute') as guest,
      has_function_privilege('authenticated','everycoll.admin_access(text,text,jsonb)','execute') as member,
      has_function_privilege('everycoll_dashboard','everycoll.admin_access(text,text,jsonb)','execute') as dashboard`)).rows[0],
      {guest:false, member:false, dashboard:true});
  });

  await t.test('an administrator pauses a country for the collector and the whole site', async () => {
    const plain = await signIn('plain-subject', false);
    assert.equal((await visit(plain, '/api/admin/country', {code:'RU', enabled:false})).status, 403);
    assert.equal((await visit(admin, '/api/admin/country', {code:'ru', enabled:false})).status, 400);
    assert.equal((await visit(admin, '/api/admin/country', {code:'RU', enabled:'no'})).status, 400);
    assert.equal((await visit(admin, '/api/admin/country', {code:'ZZ', enabled:false})).status, 404);
    assert.equal((await pausedCountries(db)).size, 0);
    for (const code of ['RU','LK'])
      assert.deepEqual((await visit(admin, '/api/admin/country', {code, enabled:false})).json, {changed:1});
    assert.deepEqual((await visit(admin, '/api/admin/country', {code:'RU', enabled:false})).json, {changed:0});

    const listed = (await visit(plain, '/api/briefing/options')).json.countries.map(item => item.code);
    assert.equal(listed.length, 8);
    assert.ok(!listed.includes('RU') && !listed.includes('LK'));
    const page = (await visit(plain, '/studio')).text;
    const served = JSON.parse(/<script id="studioCatalog" type="application\/json">(.*?)<\/script>/s.exec(page)[1]);
    assert.deepEqual(served.countries.map(item => item.code), listed);
    assert.deepEqual((await visit(admin, '/api/admin/overview')).json.countries
      .filter(item => !item.enabled).map(item => item.code).sort(), ['LK','RU']);

    const paused = await pausedCountries(db);
    assert.deepEqual([...paused].sort(), ['LK','RU']);
    const planned = new Set();
    for (let day = 1; day <= 5; day++) for (const hour of ['06','09','12','15','18','21'])
      for (const {country} of marketPlan('2026-12-0' + day + 'T' + hour + ':20:00+09:00', paused)) planned.add(country);
    assert.deepEqual([...planned].sort(), [...listed].sort());

    const index = {archiveDate:'2026-12-05', availableDates:['2026-12-05'], scheduledFor:'2026-12-05T00:00:00Z', scopeKey:'chart',
      countries:[...listed, 'RU', 'LK'].map(code => ({code, name:code, status:'missing', videos:[]}))};
    const hosted = createHostedArchive(async () => ({snapshot:JSON.stringify(index)}), Date.now, countries.paused);
    assert.deepEqual([...(await hosted.rankings()).sources.keys()].sort(), [...listed].sort());
    await assert.rejects(hosted.rankings(undefined, 'RU'), {code:'invalid_country'});

    for (const code of listed.slice(1))
      assert.deepEqual((await visit(admin, '/api/admin/country', {code, enabled:false})).json, {changed:1});
    const last = await visit(admin, '/api/admin/country', {code:listed[0], enabled:false});
    assert.deepEqual([last.status, last.json.error], [409, 'protected']);
    assert.deepEqual((await visit(admin, '/api/admin/country', {code:'RU', enabled:true})).json, {changed:1});
    assert.deepEqual((await visit(plain, '/api/briefing/options')).json.countries.map(item => item.code).sort(), [listed[0], 'RU'].sort());
    assert.deepEqual((await db.query(`select has_function_privilege('anon','everycoll.collection_access(text,text,jsonb)','execute') as guest,
      has_function_privilege('everycoll_dashboard','everycoll.collection_access(text,text,jsonb)','execute') as dashboard`)).rows[0],
      {guest:false, dashboard:true});
  });

  await t.test('tomorrow\'s keywords are forecast and scored, and administrators read usage, notices and their own record', async () => {
    const boss = await signIn('admin-subject', true);
    const reader = await signIn('member-subject', false);
    // Three daily national charts: the forecast for a day is written from the days before it.
    const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    const dayBefore = n => new Date(Date.parse(today + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
    const terms = ['가', '나', '다', '라', '마', '바', '사', '아', '자', '차', '카', '타', '파', '하', '거', '너', '더', '러', '머', '버', '서', '어', '저', '처', '커'];
    async function chart(day, order, {code='KR',scope='chart:categories1000',allowed=true,observed}={}) {
      const at = day + 'T00:00:00+09:00';
      const {rows} = await db.query(`insert into everycoll.collection_runs(dataset,platform,source,api_version,access_scope,scope_key,
          country_code,reporting_window,scheduled_for,observed_at,status,expires_at,dashboard_allowed)
        values('live','youtube','most_popular','v3','public',$2,$3,'daily',$1,$4,'succeeded',$1::timestamptz+interval '20 days',$5)
        returning id`, [at,scope,code,observed ?? at,allowed]);
      const id = rows[0].id;
      await db.query(`insert into everycoll.items(run_id,item_key,kind,external_id,title,position,position_basis)
        values($1,'v1','video','abcdefghij1','예시 영상',1,'provider_rank')`, [id]);
      await db.query(`insert into everycoll.api_responses(run_id,response_key,endpoint,fetched_at,http_status,payload)
        values($1,'page','/youtube/v3/videos',$2,200,'{"items":[]}'),($1,'search','/youtube/v3/search',$2,200,'{"items":[]}')`, [id, at]);
      await db.query(`insert into everycoll.youtube_keywords(run_id,keyword_rank,term,video_count,
          channel_count,unknown_channel_video_count,best_video_rank,title_count,tag_count,evidence)
        select $1,position,term,1,1,0,1,1,0,'[{"rank":1,"source":"title"}]'
        from unnest($2::text[]) with ordinality words(term,position)`, [id,order]);
      return id;
    }
    await chart(dayBefore(2), terms);
    await chart(dayBefore(1), terms);
    // The newest day drops the first two keywords out of the top twenty.
    await chart(today, [...terms.slice(2, 22), terms[0], terms[1], ...terms.slice(22)]);

    // Reading the briefing and admin statistics cannot manufacture a pre-issued forecast.
    assert.equal((await visit(reader, '/api/keyword-forecast?country=KR')).json.targetDay, null);
    assert.deepEqual((await visit(boss, '/api/admin/stats')).json.forecast.days, []);
    await db.exec('select everycoll.keyword_forecast_refresh()');
    const forecast = (await visit(reader, '/api/keyword-forecast?country=KR')).json;
    assert.equal(forecast.targetDay, dayBefore(-1));
    assert.equal(forecast.method, 'prospective');
    assert.equal(forecast.score, null);
    // Two keywords that led on both earlier days stay in the forecast ahead of two newcomers.
    assert.deepEqual(forecast.terms.map(item => item.term), [...terms.slice(2, 20), '가', '나']);
    assert.deepEqual(forecast.history.map(item => [item.day, item.hits, item.size]), [[dayBefore(1), 20, 20], [today, 18, 20]]);
    const past = (await visit(reader, '/api/keyword-forecast?country=KR&date=' + today)).json;
    assert.deepEqual([past.score.hits, past.terms[0].term, past.terms[0].actualRank, past.terms[2].actualRank], [18, '가', 21, 1]);
    assert.deepEqual([past.method, past.score.method, past.score.baselineHits, past.score.baselineSize,
      past.score.newHits, past.score.newTotal, past.score.newPredicted], ['backtest','backtest',18,20,0,2,0]);
    assert.deepEqual([past.overall.backtest.countryDays, past.overall.prospective.countryDays], [2,0]);
    await db.exec('select everycoll.keyword_forecast_refresh()');
    assert.deepEqual((await visit(reader, '/api/keyword-forecast?country=KR')).json, forecast);
    assert.equal((await visit(reader, '/api/keyword-forecast?country=ZZ')).status, 400);

    await visit(reader, '/api/account/interests');
    await storage('save_interests', digest(reader.cookie.split('=')[1]), {actor:reader.id, interests:{countries:['KR'], topics:['music'], terms:['캠핑']}});
    const stats = (await visit(boss, '/api/admin/stats')).json;
    assert.deepEqual(stats.forecast.countries.map(item => [item.code, item.name, item.days, item.hits, item.size]), [['KR', '한국', 2, 38, 40]]);
    assert.deepEqual(stats.interests.countries, [{code:'KR', count:1, name:'한국'}]);
    assert.deepEqual(stats.interests.topics, [{id:'music', count:1, name:'음악'}]);
    assert.ok(stats.logins.some(item => item.day === today && item.count >= 2));
    assert.ok(stats.signups.reduce((sum, item) => sum + item.count, 0) >= 3);

    const system = (await visit(boss, '/api/admin/system')).json;
    assert.ok(system.database.bytes > 0 && system.database.limitBytes === 8 * 1024 ** 3);
    assert.ok(system.database.tables.some(item => item.name === 'collection_runs'));
    assert.deepEqual(system.database.countries.map(item => [item.code, item.name, item.runs]), [['KR', '한국', 3]]);
    assert.equal(system.quota.limit, 10000);
    assert.equal(system.quota.days.reduce((sum, item) => sum + item.units, 0), 303);

    // A notice reaches members only while it is on, and each change is recorded.
    assert.deepEqual((await visit(reader, '/api/notice')).json, {notice:null});
    assert.equal((await visit(boss, '/api/admin/notice', {enabled:true, level:'warn', message:' '})).status, 400);
    assert.equal((await visit(reader, '/api/admin/notice', {enabled:true, level:'warn', message:'점검'})).status, 403);
    assert.equal((await visit(boss, '/api/admin/notice', {enabled:true, level:'warn', message:' 오늘 밤 점검합니다 '})).status, 200);
    time += 61_000;
    const shown = (await visit(reader, '/api/notice')).json.notice;
    assert.deepEqual([shown.level, shown.message], ['warn', '오늘 밤 점검합니다']);

    // One re-run request waits at a time; the collector takes it and reports back.
    assert.equal((await visit(boss, '/api/admin/retry', {})).status, 200);
    assert.deepEqual((await visit(boss, '/api/admin/retry', {})).json, {error:'busy'});
    const request = await retryRequest(db);
    assert.equal(await retryRequest(db), null);
    await request.finish({succeeded:1, failed:0, skipped:4});
    const retried = (await visit(boss, '/api/admin/overview')).json.retry;
    assert.deepEqual([retried.status, retried.result], ['done', {succeeded:1, failed:0, skipped:4}]);
    const events = (await visit(boss, '/api/admin/system')).json.events;
    assert.deepEqual(events.slice(0, 2).map(item => [item.action, item.actor]), [['collection_retry', boss.username], ['notice_on', boss.username]]);
    assert.ok(events.some(item => item.action === 'country_pause' && item.target === 'RU'));
    assert.ok(events.some(item => item.action === 'member_block'));
    assert.doesNotMatch(JSON.stringify([stats, system]), /@/);
    // Withdrawing even a lookback chart immediately hides the affected forecasts and statistics.
    await db.query("update everycoll.collection_runs set dashboard_allowed=false where country_code='KR' and (scheduled_for at time zone 'Asia/Seoul')::date=$1",
      [dayBefore(2)]);
    const revoked = (await visit(reader, '/api/keyword-forecast?country=KR')).json;
    assert.deepEqual([revoked.targetDay,revoked.terms,revoked.history,revoked.overall.backtest.size], [null,[],[],0]);
    assert.deepEqual((await visit(boss, '/api/admin/stats')).json.forecast.countries, []);
    const getForecast = async code => (await visit(reader,'/api/keyword-forecast?country='+code)).json;
    for (const code of ['PH','VN','JP']) await visit(boss,'/api/admin/country',{code,enabled:true});
    const legacy = await getForecast('PH');
    assert.deepEqual([legacy.targetDay,legacy.terms,legacy.history], [null,[],[]]);

    const base = terms.slice(0,20), newcomer = terms[20];
    await chart(dayBefore(1),[newcomer,...base],{code:'VN'});
    await chart(today,[...base,newcomer],{code:'VN'});
    await chart(today,['hidden input'],{code:'VN',scope:'hidden',allowed:false,observed:new Date().toISOString()});
    await chart(today,['one','two','three'],{code:'JP'});
    await db.exec('select everycoll.keyword_forecast_refresh()');
    const vn = await getForecast('VN'), jp = await getForecast('JP');
    assert.ok(vn.terms.some(term => term.term===newcomer && term.todayRank===21));
    assert.ok(!vn.terms.some(term => term.term==='hidden input'));
    assert.equal(jp.terms.length,3);
    // Synthetic observations straddle the real issuance timestamps without a clock override.
    const actual = await chart(dayBefore(-1),[...base.slice(0,19),newcomer],{code:'VN',observed:new Date().toISOString()});
    await chart(dayBefore(-1),['three','four'],{code:'JP',observed:jp.madeAt});
    await db.exec('select everycoll.keyword_forecast_refresh()');
    const vnScore = (await getForecast('VN')).score, jpScore = (await getForecast('JP')).score;
    assert.deepEqual([vnScore.method,vnScore.hits,vnScore.baselineHits,vnScore.newHits,vnScore.newTotal,vnScore.newPredicted],
      ['prospective',20,19,1,1,1]);
    assert.deepEqual([jpScore.method,jpScore.hits,jpScore.size,jpScore.baselineSize,jpScore.newHits,jpScore.newTotal],
      ['backtest',1,3,3,0,1]);
    await db.query("update everycoll.collection_runs set expires_at=observed_at+interval '1 microsecond' where id=$1",[actual]);
    const expired = await getForecast('VN');
    assert.ok(!expired.history.some(s => s.day===dayBefore(-1)));
    assert.equal(expired.overall.prospective.countryDays,0);
  });

  await t.test('a signed-out session stops opening pages once the brief reuse ends', async () => {
    const guest = await signIn('guest-subject');
    assert.equal((await visit(guest, '/studio')).status, 200);
    await db.query('delete from everycoll.account_sessions where account_id=$1', [guest.id]);
    assert.equal((await visit(guest, '/studio')).status, 200);
    time += 60_001;
    assert.equal((await visit(guest, '/studio')).status, 303);
  });
});
