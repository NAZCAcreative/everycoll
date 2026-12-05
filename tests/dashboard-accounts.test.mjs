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
const digest = text => createHash('sha256').update(text).digest('hex');

test('account sessions and private candidates use the migrated database', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create schema everycoll;');
  for (const name of ['20261130012000_everycoll_accounts.sql','20261204000000_everycoll_google_login.sql','20261205000000_everycoll_admin.sql'])
    await db.exec(await readFile(new URL('../supabase/migrations/'+name, import.meta.url),'utf8'));
  const storage = async (op, hash, data) => (await db.query('select everycoll.account_access($1,$2,$3::jsonb) as result',
    [op,hash,JSON.stringify(data)])).rows[0].result;
  const accounts = createAccounts({storage, publicOrigin:base});
  const call = (path, method, options) => request(accounts.handle, '/api/account/'+path, method, options);
  // Sessions start from a verified Google subject, as the callback stores them.
  let serial = 0;
  async function signIn(subject) {
    const token = Buffer.alloc(32, ++serial).toString('base64url');
    const user = await storage('google_login', digest(token), {subject, briefingHandle:String(serial).repeat(64).slice(0,64)});
    return {cookie:'everycoll_session='+token, json:{user}};
  }
  let first, second, alternateSession;

  await t.test('serves Google sessions only and exposes no password entry points', async () => {
    assert.deepEqual((await call('session')).json, {user:null});
    for (const path of ['signup','login','recover']) assert.equal((await call(path,'POST',{body:{username:'creator'}})).status,404);
    assert.equal((await call('logout','POST',{origin:'https://different.test'})).status,403);
    first = await signIn('subject-one');
    alternateSession = await signIn('subject-one');
    assert.deepEqual(Object.keys(first.json.user).sort(),['id','username']);
    assert.deepEqual(alternateSession.json.user,first.json.user);
    assert.deepEqual((await call('session','GET',{cookie:alternateSession.cookie})).json,{user:first.json.user});
    assert.deepEqual((await db.query('select verifier,recovery_hash from everycoll.accounts')).rows,[{verifier:null,recovery_hash:null}]);
    assert.deepEqual((await db.query("select has_function_privilege('anon','everycoll.account_access(text,text,jsonb)','execute') as can_call, has_table_privilege('authenticated','everycoll.accounts','select') as can_read")).rows[0],{can_call:false, can_read:false});
  });

  await t.test('isolates members, saves individual fields and imports guest entries idempotently', async () => {
    second = await signIn('subject-two');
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

  await t.test('each member keeps their own countries, topics and watched terms', async () => {
    const owner = {cookie:first.cookie,actor:first.json.user.id};
    const other = {cookie:second.cookie,actor:second.json.user.id};
    assert.equal((await call('interests','GET')).status,401);
    assert.deepEqual((await call('interests','GET',owner)).json,{interests:null});
    const choice = {countries:['JP','KR'],topics:['travel','music'],terms:[' 먹방 ','브이로그','먹방']};
    assert.equal((await call('interests','PUT',{...owner,body:choice})).json.changed,1);
    const kept = {countries:['JP','KR'],topics:['travel','music'],terms:['먹방','브이로그']};
    assert.deepEqual((await call('interests','GET',{...owner,cookie:alternateSession.cookie})).json,{interests:kept});
    assert.deepEqual((await call('interests','GET',other)).json,{interests:null});
    assert.equal((await call('interests','PUT',{...owner,body:{countries:['US'],topics:['gaming']}})).status,200);
    assert.deepEqual((await call('interests','GET',owner)).json,{interests:{countries:['US'],topics:['gaming'],terms:[]}});
    for (const body of [{countries:[],topics:['music']}, {countries:['KR','US','JP','IN'],topics:['music']},
      {countries:['KR','KR'],topics:['music']}, {countries:['ZZ'],topics:['music']}, {countries:['KR'],topics:['unknown']},
      {countries:['KR'],topics:['music','gaming','travel','education','sports','film']}, {countries:['KR'],topics:['music'],terms:['!!']},
      {countries:['KR'],topics:['music'],terms:['a'.repeat(41)]}, {countries:['KR'],topics:['music'],terms:Array.from({length:11},(_, i) => 'k'+i)},
      {countries:'KR',topics:['music']}, null]) {
      assert.equal((await call('interests','PUT',{...owner,body})).status,400,JSON.stringify(body));
    }
    assert.equal((await call('interests','PUT',{...other,actor:owner.actor,body:choice})).status,409);
    assert.equal((await call('interests','PUT',{...owner,body:choice,origin:'https://different.test'})).status,403);
    assert.deepEqual((await call('interests','GET',owner)).json.interests.countries,['US']);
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

  await t.test('logout ends only the current session and expired sessions stop working',async () => {
    assert.equal((await call('logout','POST',{cookie:first.cookie,actor:second.json.user.id})).status,409);
    const out = await call('logout','POST',{cookie:first.cookie,actor:first.json.user.id});
    assert.equal(out.status,200);
    assert.match(out.headers['Set-Cookie'],/^everycoll_session=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
    assert.equal((await call('session','GET',{cookie:first.cookie})).json.user,null);
    assert.equal((await call('candidates','GET',{cookie:alternateSession.cookie,actor:first.json.user.id})).json.entries.length,1);
    await db.query("update everycoll.account_sessions set expires_at=now()-interval '1 minute' where account_id=$1",[second.json.user.id]);
    assert.equal((await call('session','GET',{cookie:second.cookie})).json.user,null);
  });
});

test('repeated Google sign-in attempts are rate limited and become available again', async () => {
  let time=0;
  const accounts=createAccounts({now:()=>time, publicOrigin:base, storage:async()=>{throw new Error('sign-in start reached storage');}});
  const attempt=async()=>{
    const res={}, url=new URL('/api/account/google/start',base);
    await accounts.handle({method:'GET',headers:{host:'everycoll.test'},socket:{remoteAddress:'127.0.0.1'}},
      {writeHead(status,headers){Object.assign(res,{status,location:headers.Location});},end(){}},url);
    return res.location;
  };
  for (let i=0;i<75;i++) assert.equal(await attempt(),'/studio?googleError=unavailable');
  assert.equal(await attempt(),'/studio?googleError=rate_limit');
  time=600001;
  assert.equal(await attempt(),'/studio?googleError=unavailable');
});
