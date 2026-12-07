import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createAccounts } from '../dashboard/accounts.mjs';
import { createAdmin } from '../dashboard/admin.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
// Every migration in order, so the activity functions are tried beside whatever the others define.
const migrations = (await readdir(new URL('../supabase/migrations/', import.meta.url))).filter(name => name.endsWith('.sql')).sort();

async function setup(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create role anon; create role authenticated;');
  for (const name of migrations) await db.exec(await readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8'));
  const call = name => async (action, token, data) => (await db.query(
    'select everycoll.' + name + '($1,$2,$3::jsonb) as result', [action, token, JSON.stringify(data)])).rows[0].result;
  const storage = call('account_access'), activity = call('activity_access');
  const people = {};
  for (const [name, admin] of [['admin', true], ['member', false]]) {
    const token = Buffer.alloc(32, name.length).toString('base64url');
    const user = await storage('google_login', digest(token), {subject: 'subject-' + name, briefingHandle: digest(name), admin});
    people[name] = {token, id: user.id};
  }
  const accounts = createAccounts({storage, activity});
  const admin = createAdmin({accounts, archive: {}, storage: call('admin_access'), activity});
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    return url.pathname.startsWith('/api/admin/') ? admin(req, res, url) : accounts.handle(req, res, url);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (who, path, body) => fetch(base + path, {method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: {Cookie: 'everycoll_session=' + people[who].token, 'X-Everycoll-Account': people[who].id, Origin: base,
      ...(body && {'Content-Type': 'application/json'})}});
  return {db, activity, people, send};
}

test('menu clicks are counted per member and menu, and only known menus are accepted', async t => {
  const {db, people, send} = await setup(t);
  for (const menu of ['nav-keywords', 'nav-keywords', 'brief-forecast']) assert.equal((await send('member', '/api/account/activity', {menu})).status, 200);
  assert.equal((await send('member', '/api/account/activity', {menu: 'made-up'})).status, 400);
  assert.equal((await send('member', '/api/account/activity', {menu: 7})).status, 400);
  const rows = (await db.query('select menu, clicks from everycoll.menu_clicks where account_id=$1 order by menu', [people.member.id])).rows;
  assert.deepEqual(rows, [{menu: 'brief-forecast', clicks: 1}, {menu: 'nav-keywords', clicks: 2}]);
  const signedOut = await fetch(new URL('/api/account/activity', (await send('member', '/api/account/session')).url),
    {method: 'POST', body: '{"menu":"nav-my"}', headers: {'Content-Type': 'application/json'}});
  assert.notEqual(signedOut.status, 200);
});

test('administrators see each member\'s address, last click and menus; members cannot read them', async t => {
  const {activity, people, send} = await setup(t);
  await activity('email', digest(people.member.token), {email: 'reader@example.test'});
  await send('member', '/api/account/activity', {menu: 'studio-cases'});
  await send('member', '/api/account/activity', {menu: 'studio-cases'});
  await send('admin', '/api/account/activity', {menu: 'open-admin'});
  const list = await (await send('admin', '/api/admin/members')).json();
  const member = list.members.find(item => item.id === people.member.id);
  assert.equal(member.email, 'reader@example.test');
  assert.equal(member.clicks, 2);
  assert.deepEqual(member.menus, [{menu: 'studio-cases', clicks: 2}]);
  assert.ok(Date.now() - Date.parse(member.lastClickAt) < 60_000);
  assert.equal(list.members.find(item => item.id === people.admin.id).email, null);
  const stats = await (await send('admin', '/api/admin/stats')).json();
  assert.deepEqual(stats.activity.menus, [{menu: 'studio-cases', clicks: 2, members: 1}, {menu: 'open-admin', clicks: 1, members: 1}]);
  assert.equal(stats.activity.days.length, 30);
  assert.equal(stats.activity.days.at(-1).clicks, 3);
  assert.deepEqual(await activity('report', digest(people.member.token), {actor: people.member.id}), {error: 'forbidden'});
  assert.deepEqual(await activity('members', digest(people.member.token), {actor: people.member.id, ids: [people.admin.id]}), {error: 'forbidden'});
});
