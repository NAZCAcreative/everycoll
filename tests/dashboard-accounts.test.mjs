import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createAccounts } from '../dashboard/accounts.mjs';
import { createBriefingHandler } from '../dashboard/briefing-subscriptions.mjs';

const base = 'https://everycoll.test';
async function request(handler, path, method = 'GET', {cookie, actor, body, origin = base} = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  Object.assign(req, {method, headers:{host:'everycoll.test', origin, cookie, 'x-everycoll-account':actor,
    'content-type':'application/json'}, socket:{remoteAddress:'127.0.0.1'}});
  const res = {};
  await handler(req, {writeHead(status, headers) { Object.assign(res, {status, headers}); },
    end(data) { res.json = JSON.parse(data); }}, new URL(path, base));
  res.cookie = res.headers['Set-Cookie']?.split(';')[0];
  return res;
}
const pass = 'a sufficiently long test password';
const fields = (username, password = pass) => ({username,password});

test('account sessions, private candidates and recovery use the migrated database', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create schema everycoll;');
  await db.exec(await readFile(new URL('../supabase/migrations/20261130012000_everycoll_accounts.sql', import.meta.url),'utf8'));
  const storage = async (op, hash, data) => (await db.query('select everycoll.account_access($1,$2,$3::jsonb) as result',
    [op,hash,JSON.stringify(data)])).rows[0].result;
  const accounts = createAccounts({storage, publicOrigin:base});
  const call = (path, method, options) => request(accounts.handle, '/api/account/'+path, method, options);
  let first, second, recovered, alternateSession;

  await t.test('registers canonical usernames and stores only verifiers and digests', async () => {
    assert.deepEqual((await call('session')).json, {user:null});
    assert.equal((await call('signup','POST',{body:fields('A'),origin:'https://different.test'})).status,403);
    assert.equal((await call('signup','POST',{body:fields('A')})).json.error,'username');
    assert.equal((await call('signup','POST',{body:fields('creator','short')})).json.error,'password');
    first = await call('signup','POST',{body:fields(' 한글_Creator ')});
    assert.equal(first.status,201);
    assert.deepEqual(Object.keys(first.json.user).sort(),['id','username']);
    assert.equal(first.json.user.username,'한글_creator');
    assert.match(first.json.recoveryCode,/^(?:[A-F0-9]{4}-){7}[A-F0-9]{4}$/);
    assert.match(first.headers['Set-Cookie'],/HttpOnly; SameSite=Lax; Max-Age=2592000; Secure/);
    assert.equal(first.headers['Cache-Control'],'no-store');
    assert.equal((await call('signup','POST',{body:fields('한글_creator')})).json.error,'username_taken');
    assert.equal((await call('login','POST',{body:fields('한글_creator','wrong')})).json.error,'invalid_login');
    assert.equal((await call('login','POST',{body:fields('unknown_account')})).json.error,'invalid_login');
    alternateSession = await call('login','POST',{body:fields('한글_CREATOR')});
    assert.equal(alternateSession.status,200);
    assert.notEqual(alternateSession.cookie,first.cookie);
    assert.deepEqual((await call('session','GET',{cookie:alternateSession.cookie})).json,{user:first.json.user});
    const secret = (await db.query('select verifier,recovery_hash from everycoll.accounts')).rows[0];
    assert.match(secret.verifier,/^s1\$[a-f0-9]{32}\$[a-f0-9]{64}$/);
    assert.match(secret.recovery_hash,/^[a-f0-9]{64}$/);
    const raw = first.cookie.split('=')[1];
    assert.equal((await db.query('select count(*)::int as n from everycoll.account_sessions where token_hash=$1',
      [createHash('sha256').update(raw).digest('hex')])).rows[0].n,1);
    assert.deepEqual((await db.query("select has_function_privilege('anon','everycoll.account_access(text,text,jsonb)','execute') as can_call, has_table_privilege('authenticated','everycoll.accounts','select') as can_read")).rows[0],{can_call:false, can_read:false});
  });

  await t.test('isolates members, saves individual fields and imports guest entries idempotently', async () => {
    second = await call('signup','POST',{body:fields('other_account')});
    const owner = {cookie:first.cookie,actor:first.json.user.id};
    const other = {cookie:second.cookie,actor:second.json.user.id};
    const one = {videoId:'aaaaaaaaaaa'}, two = {videoId:'bbbbbbbbbbb', savedAt:100, note:'비회원 메모', used:true};
    assert.equal((await call('candidates','GET')).status,401);
    assert.equal((await call('candidates','POST',{...owner,body:one})).json.changed,1);
    assert.equal((await call('candidates','PATCH',{...owner,body:{...one,note:'내 메모'}})).json.changed,1);
    assert.equal((await call('candidates','PATCH',{...owner,body:{...one,used:true}})).json.changed,1);
    for (let i=0; i<2; ++i) {
      const imported = await call('candidates/import','POST',{...owner,body:{entries:[{...two,...one},two]}});
      assert.equal(imported.json.changed,i===0 ? 1 : 0);
    }
    const entries = (await call('candidates','GET',{...owner,cookie:alternateSession.cookie})).json.entries;
    assert.deepEqual(entries.map(e => [e.videoId,e.note,e.used]),[[one.videoId,'내 메모',true],[two.videoId,'비회원 메모',true]]);
    assert.deepEqual((await call('candidates','GET',other)).json.entries,[]);
    assert.equal((await call('candidates','DELETE',{...other,actor:owner.actor,body:one})).json.error,'different_account');
    assert.equal((await call('candidates','GET',{cookie:first.cookie})).status,409);
    assert.equal((await call('candidates','PATCH',{...owner,body:{...one,used:'true'}})).status,400);
    assert.equal((await call('candidates','PATCH',{...owner,body:{...one,note:'a'.repeat(8193)}})).status,400);
    assert.equal((await call('candidates','DELETE',{...owner,body:one})).json.changed,1);
    assert.equal((await call('candidates','PATCH',{...owner,body:{...one,note:'old'}})).json.changed,0);
  });

  await t.test('briefing preferences follow the signed-in account and preserve the original guest subscription', async () => {
    const records = new Map();
    const briefing = createBriefingHandler({readAccount:accounts.session, publicOrigin:base, storage:async (action,handle,data) => {
      if (action==='create') records.set(handle,{country:data.country});
      if (action==='cancel') records.delete(handle);
      return records.get(handle) || {};
    }});
    const callBrief = (method,options) => request(briefing,'/api/briefing/subscription',method,options);
    const body = {email:'owner@example.test',country:'KR',topics:['music'],consent:true};
    const guest = await callBrief('GET',{actor:'guest'});
    await callBrief('POST',{cookie:guest.cookie,actor:'guest',body});
    const member = {cookie:first.cookie+'; '+guest.cookie,actor:first.json.user.id};
    assert.equal((await callBrief('GET',member)).json.subscription,null);
    assert.equal((await callBrief('POST',{...member,body:{...body,email:'other@example.test',country:'US'}})).status,202);
    assert.deepEqual((await callBrief('GET',{...member,cookie:alternateSession.cookie})).json.subscription,{country:'US'});
    assert.equal((await callBrief('DELETE',{...member,actor:'guest'})).status,409);
    assert.equal((await callBrief('GET',{cookie:second.cookie,actor:second.json.user.id})).json.subscription,null);
    assert.equal((await callBrief('DELETE',member)).headers['Set-Cookie'],undefined);
    assert.deepEqual((await callBrief('GET',{cookie:guest.cookie,actor:'guest'})).json.subscription,{country:'KR'});
  });

  await t.test('recovery rotates the single-use code and revokes all earlier sessions',async () => {
    const body={...fields('한글_creator','a new and long test password'),recoveryCode:first.json.recoveryCode};
    assert.equal((await call('recover','POST',{body:{...body,recoveryCode:'0000'.repeat(8)}})).json.error,'invalid_recovery');
    recovered = await call('recover','POST',{body});
    assert.equal(recovered.status,200);
    assert.notEqual(recovered.json.recoveryCode,first.json.recoveryCode);
    assert.deepEqual(recovered.json.user,first.json.user);
    assert.equal((await call('recover','POST',{body})).json.error,'invalid_recovery');
    assert.equal((await call('login','POST',{body:fields('한글_creator')})).status,401);
    for (const expired of [first,alternateSession]) assert.equal((await call('session','GET',{cookie:expired.cookie})).json.user,null);
    assert.equal((await call('candidates','GET',{cookie:recovered.cookie,actor:first.json.user.id})).json.entries.length,1);
    const again = await call('login','POST',{cookie:recovered.cookie,body:fields('한글_creator',body.password)});
    assert.equal(again.status,200);
    assert.equal((await call('session','GET',{cookie:recovered.cookie})).json.user,null);
    assert.equal((await call('logout','POST',{cookie:again.cookie,actor:second.json.user.id})).status,409);
    assert.equal((await call('logout','POST',{cookie:again.cookie,actor:first.json.user.id})).status,200);
    assert.equal((await call('session','GET',{cookie:again.cookie})).json.user,null);
    await db.query("update everycoll.account_sessions set expires_at=now()-interval '1 minute' where account_id=$1",[second.json.user.id]);
    assert.equal((await call('session','GET',{cookie:second.cookie})).json.user,null);
  });
});

test('repeated account attempts are rate limited and become available again', async () => {
  let time=0;
  const accounts=createAccounts({now:()=>time, publicOrigin:base, storage:async()=>{throw new Error('invalid request reached storage');}});
  const attempt=()=>request(accounts.handle,'/api/account/signup','POST',{body:fields('x')});
  for (let i=0;i<12;i++) assert.equal((await attempt()).status,400);
  const limited=await attempt();
  assert.equal(limited.status,429); assert.equal(limited.headers['Retry-After'],'600');
  time=600001;
  assert.equal((await attempt()).status,400);
});
