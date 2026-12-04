import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

test('Google subjects own independent accounts and reuse existing sessions and access controls', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const migrate = async file => db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'));
  await db.exec('create role anon; create role authenticated; create role dashboard; create schema everycoll;');
  await migrate('20261130012000_everycoll_accounts.sql');
  await db.exec('grant usage on schema everycoll to dashboard; grant execute on function everycoll.account_access(text,text,jsonb) to dashboard;');
  const access = async (action, token, fields) => (await db.query(
    'select everycoll.account_access($1,$2,$3::jsonb) as result', [action, token, JSON.stringify(fields)]
  )).rows[0].result;
  const verifier = 's1$' + '0'.repeat(32) + '$' + '1'.repeat(64);
  const passwordAccount = await access('register', '1'.repeat(64), {
    username: 'existing', verifier, newRecoveryHash: '2'.repeat(64), briefingHandle: '3'.repeat(64)
  });

  await migrate('20261204000000_everycoll_google_login.sql');
  await db.exec('set role dashboard');
  const fields = {subject: 'google-ID-1', briefingHandle: '4'.repeat(64)};
  const first = await access('google_login', 'a'.repeat(64), fields);
  assert.deepEqual(Object.keys(first).sort(), ['id', 'username']);
  assert.match(first.username, /^구글_[a-f0-9]+$/);
  assert.notEqual(first.id, passwordAccount.id);
  await access('add', 'a'.repeat(64), {actor: first.id, videoId: 'abcdefghijk'});

  const returning = await access('google_login', 'b'.repeat(64), {
    ...fields, briefingHandle: '5'.repeat(64), previousToken: 'a'.repeat(64)
  });
  assert.deepEqual(returning, first);
  assert.deepEqual(await access('session', 'a'.repeat(64), {}), {error: 'signed_out'});
  assert.deepEqual(await access('session', 'b'.repeat(64), {}), {...first, briefingHandle: fields.briefingHandle});
  assert.equal((await access('candidates', 'b'.repeat(64), {actor: first.id})).entries[0].videoId, 'abcdefghijk');

  const other = await access('google_login', 'c'.repeat(64), {subject: 'google-id-1', briefingHandle: '6'.repeat(64)});
  assert.notEqual(other.id, first.id);
  assert.deepEqual(await access('candidates', 'c'.repeat(64), {actor: other.id}), {entries: []});
  assert.deepEqual(await access('lookup', null, {username: first.username}), {verifier: null});
  assert.deepEqual(await access('recover', 'd'.repeat(64), {
    username: first.username, verifier, recoveryHash: '2'.repeat(64), newRecoveryHash: '7'.repeat(64)
  }), {error: 'invalid_recovery'});
  assert.deepEqual(await access('login', 'd'.repeat(64), {username: 'existing', verifier}), passwordAccount);
  for (const subject of [null, '', 'x'.repeat(256)]) {
    await assert.rejects(access('google_login', 'e'.repeat(64), {subject, briefingHandle: '8'.repeat(64)}), {code: '23514'});
  }
  await assert.rejects(db.query('select google_subject from everycoll.accounts'), {code: '42501'});
  await db.exec('reset role');
  assert.deepEqual((await db.query('select verifier, recovery_hash from everycoll.accounts where id=$1', [first.id])).rows[0],
    {verifier: null, recovery_hash: null});
  assert.equal((await db.query('select count(*)::int as n from everycoll.accounts')).rows[0].n, 3);
  assert.deepEqual((await db.query(`select has_function_privilege('anon','everycoll.account_access(text,text,jsonb)','execute') as guest,
    has_function_privilege('authenticated','everycoll.account_access(text,text,jsonb)','execute') as member`)).rows[0], {guest: false, member: false});
});
