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

test('the homepage has one studio entry and the briefing remains available separately', async t => {
  const base = await serve(t, vercelHandler);
  const landing = await fetch(base + '/');
  assert.equal(landing.status, 200);
  const home = await (await fetch(base + '/api/dashboard?__everycollHome=1')).text();
  assert.equal(home, await landing.text());
  const headline = home.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/)?.[1].replace(/<[^>]+>/g, '').trim();
  assert.equal(headline, '내 유튜브 홈 밖에선, 지금 뭐가 뜰까?');
  assert.match(home, /<p>10개국에서 빠르게 뜨는 영상과 20개 분야의 키워드를 한눈에 확인하세요\.<\/p>/);
  assert.equal([...home.matchAll(/<(?:a|button)\b/gi)].length, 1);
  assert.match(home, /<a\b[^>]*href="\/studio"[^>]*>[\s\S]*?들어가기[\s\S]*?<\/a>/);
  assert.doesNotMatch(home, /data-subscribe|id="(?:discovery|preview)"/);
  const briefing = await fetch(base + '/briefing');
  assert.equal(briefing.status, 200);
  const html = await briefing.text();
  assert.match(html, /id="discovery"/);
  assert.match(html, /id="preview"/);
  assert.match(html, /data-subscribe/);
});

test('Vercel rewrites serve legacy studio links and nested API routes', async t => {
  const base = await serve(t, vercelHandler);
  const studio = await (await fetch(base + '/api/dashboard?__everycollHome=1&country=US')).text();
  assert.match(studio, /id="studioCatalog"/);
  const options = await (await fetch(base + '/api/dashboard?__everycollRoute=briefing%2Foptions')).json();
  assert.equal(options.countries.length, 10);
  const origin = new URL(base).host;
  const headers = {origin:'https://' + origin,'content-type':'application/json'};
  const logout = await fetch(base + '/api/account/logout', {method:'POST',headers});
  assert.deepEqual([logout.status, await logout.json()], [200, {user:null}]);
  // Password accounts are retired; Google is the only sign-in method.
  for (const path of ['signup','login','recover']) {
    const retired = await fetch(base + '/api/account/' + path, {method:'POST',headers,body:JSON.stringify({username:'x'})});
    assert.equal(retired.status, 404);
  }
});

test('the hosted rankings route streams a full large edition and supports HEAD and ETags', async t => {
  const content = Buffer.from(JSON.stringify({videos:Array.from({length:10000}, (_,rank) =>
    ({rank:rank+1,title:'한'.repeat(180)}))}));
  assert.ok(content.length > 4.5 * 1024 * 1024);
  const tag = '"edition"';
  const archive = {rankings:async () => ({includeFormats:async () => {},response:() => ({content,tag})})};
  const url = await serve(t, createDashboard({hosted:true,archive})) + '/api/rankings?country=US';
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
