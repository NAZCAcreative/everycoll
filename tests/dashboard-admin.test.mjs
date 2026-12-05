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
import { pausedCountries } from '../worker/database.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');

test('members sign in to see the service and only administrators manage members', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create role everycoll_dashboard;');
  for (const name of ['20261127083635_everycoll_trends.sql', '20261129020000_everycoll_briefing_signups.sql',
    '20261130012000_everycoll_accounts.sql', '20261204000000_everycoll_google_login.sql', '20261205000000_everycoll_admin.sql',
    '20261206000000_everycoll_collection_countries.sql'])
    await db.exec(await readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8'));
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
    const {countries:switches, ...json} = (await visit(admin, '/api/admin/overview')).json;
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

  await t.test('a signed-out session stops opening pages once the brief reuse ends', async () => {
    const guest = await signIn('guest-subject');
    assert.equal((await visit(guest, '/studio')).status, 200);
    await db.query('delete from everycoll.account_sessions where account_id=$1', [guest.id]);
    assert.equal((await visit(guest, '/studio')).status, 200);
    time += 60_001;
    assert.equal((await visit(guest, '/studio')).status, 303);
  });
});
