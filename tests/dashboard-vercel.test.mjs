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

test('Vercel rewrites serve the briefing, legacy studio links and nested API routes', async t => {
  const base = await serve(t, vercelHandler);
  const home = await (await fetch(base + '/api/dashboard?__everycollHome=1')).text();
  assert.match(home, /<title>Everycoll · 유튜브 트렌드 브리핑<\/title>/);
  const studio = await (await fetch(base + '/api/dashboard?__everycollHome=1&country=US')).text();
  assert.match(studio, /id="studioCatalog"/);
  const options = await (await fetch(base + '/api/dashboard?__everycollRoute=briefing%2Foptions')).json();
  assert.equal(options.countries.length, 10);
  const origin = new URL(base).host;
  const signup = await fetch(base + '/api/account/signup', {method:'POST',headers:{
    origin:'https://' + origin,'content-type':'application/json',
  },body:JSON.stringify({username:'x'})});
  assert.equal(signup.status, 400);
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
