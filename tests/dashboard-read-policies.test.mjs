import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {PGlite} from '@electric-sql/pglite';

const migration = name => readFile(new URL('../supabase/migrations/' + name + '.sql', import.meta.url), 'utf8');

test('the read policy upgrade preserves child visibility and enforces later withdrawal and expiry', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create role anon; create role authenticated; create role everycoll_dashboard;');
  for (const name of ['20261127083635_everycoll_trends','20261127084425_everycoll_display_scope',
    '20261130009000_everycoll_kr_video_chart',
    '20261130010000_everycoll_chart_channel_country','20261130013000_everycoll_us_video_chart']) {
    await db.exec(await migration(name));
  }
  const tables = ['kr_chart_work','kr_chart_videos','kr_chart_registrations','kr_registered_chart_videos'];
  await db.exec(`grant usage on schema everycoll to everycoll_dashboard;
    grant select on everycoll.collection_runs, ${tables.map(name => 'everycoll.' + name).join(',')} to everycoll_dashboard;
    create policy dashboard_runs on everycoll.collection_runs for select to everycoll_dashboard using (
      dataset='live' and access_scope='public' and dashboard_allowed and status='succeeded'
      and platform='youtube' and source in ('most_popular','category_top') and expires_at>now());`);
  await db.exec(`insert into everycoll.collection_runs(dataset,platform,source,api_version,access_scope,scope_key,
      country_code,reporting_window,scheduled_for,observed_at,status,expires_at,dashboard_allowed)
    select 'live','youtube','most_popular','v3','public','chart:categories1000',code,'snapshot',
      now()-interval '3 days',now()-interval '3 days','succeeded',now()+interval '1 day',code='KR'
      from (values ('KR'),('US')) markets(code);
    insert into everycoll.kr_chart_work(run_id,cursor) select id,'{}' from everycoll.collection_runs;
    insert into everycoll.kr_chart_videos select id,'12345678901',1,1,
      jsonb_build_object('videoId','12345678901','channelId','UC'||repeat('x',22)) from everycoll.collection_runs;
    insert into everycoll.kr_chart_registrations select id,'UC'||repeat('x',22),country_code,observed_at from everycoll.collection_runs;`);
  const visible = (await db.query("select id from everycoll.collection_runs where country_code='KR'")).rows[0].id;
  async function readAsDashboard() {
    return db.transaction(async tx => {
      await tx.exec('set local role everycoll_dashboard');
      const result = {};
      for (const name of tables) result[name] = (await tx.query('select run_id from everycoll.' + name)).rows.map(r => r.run_id);
      return result;
    });
  }
  const expected = Object.fromEntries(tables.map(name => [name,[visible]]));
  assert.deepEqual(await readAsDashboard(), expected);
  await db.exec(await migration('20261210000000_everycoll_dashboard_read_policies'));
  assert.deepEqual(await readAsDashboard(), expected);
  const empty = Object.fromEntries(tables.map(name => [name,[]]));
  await db.query('update everycoll.collection_runs set dashboard_allowed=false where id=$1',[visible]);
  assert.deepEqual(await readAsDashboard(), empty);
  await db.query("update everycoll.collection_runs set dashboard_allowed=true,expires_at=now()-interval '1 day' where id=$1",[visible]);
  assert.deepEqual(await readAsDashboard(), empty);
});
