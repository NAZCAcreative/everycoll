import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import vercelHandler from '../api/dashboard.js';
import { createDashboard } from '../dashboard/application.mjs';

async function serve(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('the entry page is public, introduces videos and keywords, and every way in is the Google sign-in', async t => {
  const base = await serve(t, vercelHandler);
  const landing = await fetch(base + '/');
  assert.equal(landing.status, 200);
  const home = await (await fetch(base + '/api/dashboard?__everycollHome=1')).text();
  assert.equal(home, await landing.text());
  const headline = home.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, '').trim();
  assert.equal(headline, '알고리즘 밖에서, 지금 뜨는 영상.');
  assert.match(home, /국가별 수집 목록에서 발견한 급상승 영상과 20개 분야/);
  assert.match(home, /id="landingScope" hidden/);
  // Nothing but in-page jumps and the sign-in: each area signs in and then opens itself.
  assert.doesNotMatch(home, /<button\b/i);
  const links = [...home.matchAll(/<a\b[^>]*href="([^"]*)"/gi)].map(match => match[1]);
  assert.deepEqual([...new Set(links)].sort(), ['#areas', '#keywords', '#videos', '/api/account/google/start?returnTo=%2Fmy',
    '/api/account/google/start?returnTo=%2Fstudio', '/api/account/google/start?returnTo=%2Fstudio%3Fview%3Dkeywords'].sort());
  for (const id of ['videos', 'keywords']) assert.match(home, new RegExp('<article\\b[^>]*id="' + id + '"'));
  assert.match(home, /<a\b[^>]*href="\/api\/account\/google\/start\?returnTo=%2Fmy"[^>]*>[\s\S]*?Google 계정으로 시작하기[\s\S]*?<\/a>/);
  assert.doesNotMatch(home, /studioCatalog|data-subscribe|id="(?:discovery|preview)"/);
});

test('the public landing count follows country settings and does not publish chart or administrator data', async t => {
  let configured = [{code:'KR',enabled:true},{code:'US',enabled:true},{code:'JP',enabled:false}];
  const base = await serve(t, createDashboard({archive:{}, countries:{list:async () => configured}}));
  const endpoint = base + '/api/collection-scope';
  assert.deepEqual(await (await fetch(endpoint)).json(), {activeCountries:2});
  configured[1].enabled = false;
  assert.deepEqual(await (await fetch(endpoint)).json(), {activeCountries:1});
  configured = [];
  const offline = await fetch(endpoint);
  assert.equal(offline.status, 503);
  assert.deepEqual(await offline.json(), {activeCountries:null});
  assert.equal((await fetch(endpoint,{method:'POST'})).status, 405);
});

test('member pages and data send a signed-out visitor to the entry page', async t => {
  const base = await serve(t, vercelHandler);
  const visit = async path => {
    const response = await fetch(base + path, {redirect:'manual'});
    return [response.status, response.headers.get('location'), response.headers.get('cache-control'), await response.text()];
  };
  const pages = [['/my','/my'], ['/my.html','/my.html'], ['/studio','/studio'], ['/briefing','/briefing'], ['/admin','/admin'], ['/index.html','/index.html'],
    ['/briefing.html','/briefing.html'], ['/admin.html','/admin.html'], ['/?country=US','/studio?country=US'],
    ['/api/dashboard?__everycollPage=studio&view=keywords','/studio?view=keywords'],
    ['/api/dashboard?__everycollPage=admin.html','/admin.html'], ['/api/dashboard?__everycollHome=1&country=US','/studio?country=US']];
  for (const [path, next] of pages) {
    assert.deepEqual(await visit(path), [303, '/?' + new URLSearchParams({next}), 'no-store', ''], path);
  }
  assert.equal((await visit('/studio?googleError=cancelled&country=US'))[1],
    '/?' + new URLSearchParams({googleError:'cancelled', next:'/studio?country=US'}));
  for (const path of ['/api/briefing/options', '/api/rankings/dates', '/api/rankings?country=US', '/api/discovery',
    '/api/collection-review', '/api/topic-chart?country=US', '/api/admin/overview', '/api/account/candidates', '/api/account/interests',
    '/api/dashboard?__everycollRoute=briefing%2Foptions', '/api/dashboard?__everycollRoute=admin%2Fmembers']) {
    const response = await fetch(base + path);
    assert.deepEqual([response.status, await response.json()], [401, {error:'signed_out'}], path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  const posted = await fetch(base + '/api/briefing/subscription', {method:'POST', headers:{'content-type':'application/json'}, body:'{}'});
  assert.equal(posted.status, 401);
  assert.deepEqual(await (await fetch(base + '/api/account/session')).json(), {user:null});
  assert.equal((await fetch(base + '/landing.css')).status, 200);
});

test('signing out and the retired password routes stay reachable without a session', async t => {
  const base = await serve(t, vercelHandler);
  const origin = new URL(base).host;
  const headers = {origin:'https://' + origin,'content-type':'application/json'};
  const logout = await fetch(base + '/api/account/logout', {method:'POST',headers});
  assert.deepEqual([logout.status, await logout.json()], [200, {user:null}]);
  // Password accounts are retired; Google is the only sign-in method.
  for (const path of ['signup','login','recover']) {
    const retired = await fetch(base + '/api/account/' + path, {method:'POST',headers,body:JSON.stringify({username:'x'})});
    assert.equal(retired.status, 401);
  }
});

test('the static build publishes no pages and the routes send every page to the dashboard', async () => {
  const { readFile } = await import('node:fs/promises');
  const routes = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8')).routes;
  const resolve = path => {
    for (const route of routes) {
      if (!route.src) return null;
      const match = path.match(new RegExp(route.src));
      if (match) return route.dest.replace('$1', match[1]);
    }
  };
  assert.equal(resolve('/'), '/api/dashboard?__everycollHome=1');
  assert.equal(resolve('/studio'), '/api/dashboard?__everycollPage=studio');
  assert.equal(resolve('/admin/'), '/api/dashboard?__everycollPage=admin');
  assert.equal(resolve('/my'), '/api/dashboard?__everycollPage=my');
  assert.equal(resolve('/index.html'), '/api/dashboard?__everycollPage=index.html');
  assert.equal(resolve('/admin.html'), '/api/dashboard?__everycollPage=admin.html');
  assert.equal(resolve('/api/admin/members'), '/api/dashboard?__everycollRoute=admin/members');
  assert.equal(resolve('/app.js'), null);
  assert.match(await readFile(new URL('../deploy/build-dashboard.mjs', import.meta.url), 'utf8'), /endsWith\('\.html'\)\) await rm/);
});
test('the hosted rankings route streams a full large edition and supports HEAD and ETags', async t => {
  const content = Buffer.from(JSON.stringify({videos:Array.from({length:10000}, (_,rank) =>
    ({rank:rank+1,title:'한'.repeat(180)}))}));
  assert.ok(content.length > 4.5 * 1024 * 1024);
  const tag = '"edition"';
  const archive = {rankings:async () => ({includeFormats:async () => {},response:() => ({content,tag})})};
  const accounts = {member:async () => ({id:'member'}), session:async () => null};
  const url = await serve(t, createDashboard({hosted:true,archive,accounts})) + '/api/rankings?country=US';
  const get = await fetch(url);
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('etag'), tag);
  assert.deepEqual(Buffer.from(await get.arrayBuffer()), content);
  assert.equal((await (await fetch(url,{method:'HEAD'})).text()).length, 0);
  assert.equal((await fetch(url,{headers:{'if-none-match':tag}})).status, 304);
});

test('a dropped idle database connection is logged instead of ending the process', async () => {
  const { dashboardDatabase } = await import('../dashboard/postgres.mjs');
  const pool = dashboardDatabase('postgres://reader:secret@127.0.0.1:1/everycoll');
  assert.equal(pool.listenerCount('error'), 1);
  await pool.end();
});

test('a path containing a NUL byte is a bad request', async t => {
  const base = await serve(t, vercelHandler);
  assert.equal((await fetch(base + '/x%00.css')).status, 400);
});

test('the keyword list asks for the slim edition and skips the other-country lookup', async t => {
  const asked = [];
  const archive = {rankings:async (day, code, options) => ({includeFormats:async () => {},
    response:(country, keywords) => { asked.push([code, options, country, keywords]); return {content:Buffer.from('{}'),tag:'"k"'}; }})};
  const accounts = {member:async () => ({id:'member'}), session:async () => null};
  const base = await serve(t, createDashboard({hosted:true,archive,accounts}));
  assert.equal((await fetch(base + '/api/rankings?country=US&list=keywords')).status, 200);
  assert.equal((await fetch(base + '/api/rankings?country=US')).status, 200);
  assert.deepEqual(asked, [['US', {related:false}, 'US', true], ['US', undefined, 'US', false]]);
});
