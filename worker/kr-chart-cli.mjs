import { connectDatabase, pausedCountries } from './database.mjs';
import { SourceError } from './http.mjs';
import { advanceChart, archivedCountryUploads, chartTarget, dailyCallLimit, seedChart, youtubeChartReader } from './kr-video-chart.mjs';
import { seoulDay } from '../dashboard/archive-date.mjs';
import { readRegistrationBatch } from './channel-country.mjs';

const db = connectDatabase(process.env);
const day = seoulDay(new Date().toISOString());
const country = process.argv[2] ?? 'KR';
const log = message => console.log(JSON.stringify({ day, country, ...message }));

async function save(run, { cursor, videos }, outcome, first = false) {
  await db.query('begin');
  try {
    if (first) await db.query('insert into everycoll.kr_chart_work(run_id,cursor) values($1,$2)', [run, cursor]);
    if (videos.length) await db.query(`
      insert into everycoll.kr_chart_videos(run_id,video_id,position,views,video)
      select $1,v->>'videoId',(v->>'rank')::integer,(v->>'views')::numeric,v
      from jsonb_array_elements($2::jsonb) as v`, [run, JSON.stringify(videos)]);
    await db.query('update everycoll.kr_chart_work set cursor=$2,outcome=$3,updated_at=clock_timestamp() where run_id=$1',
      [run, cursor, outcome]);
    await db.query('commit');
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
}

async function collect() {
  if (process.argv.length > 3 || !['KR', 'US'].includes(country)) throw new SourceError('invalid_chart_country');
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new SourceError('missing_youtube_key');
  await db.connect();
  if ((await pausedCountries(db)).has(country)) return log({ outcome: 'paused' });
  const lock =await db.query('select pg_try_advisory_lock(hashtext($1),hashtext($2)) as held',
    ['everycoll.' + country.toLowerCase() + '_video_chart', day]);
  if (!lock.rows[0].held) return log({ outcome: 'already_running' });
  const base = await db.query(`
    select r.id,w.cursor,w.outcome,w.api_calls from everycoll.collection_runs r
    left join everycoll.kr_chart_work w on w.run_id=r.id
    where r.dataset='live' and r.platform='youtube' and r.access_scope='public' and r.source='most_popular'
      and r.scope_key='chart:categories1000' and r.country_code=$2 and r.status='succeeded' and r.expires_at>now()
      and (r.scheduled_for at time zone 'Asia/Seoul')::date=$1
      and (r.observed_at at time zone 'Asia/Seoul')::date=$1
    order by r.scheduled_for desc limit 1`, [day, country]);
  const run = base.rows[0];
  if (!run) throw new SourceError('awaiting_national_chart');
  const known = new Set((await db.query('select video_id from everycoll.kr_chart_videos where run_id=$1', [run.id])).rows.map(r => r.video_id));
  let cursor = run.cursor, calls = run.api_calls ?? 0;
  let eligible = 0;
  const report = outcome => log({ outcome, observed:known.size, registered:eligible, published:Math.min(eligible,chartTarget), target:chartTarget, apiCalls:calls });
  if (!cursor || !cursor.archivedUploads) {
    const { rows } = await db.query('select * from everycoll.kr_chart_sources($1)', [run.id]);
    const evidence=rows.map(r=>({...r,fetched_at:r.fetched_at.toISOString()}));
    const seed=cursor ? {cursor:{...cursor,country,archivedUploads:true},videos:[]} : seedChart(evidence,day,country);
    if (cursor) for (const video of archivedCountryUploads(evidence,day,country)) {
      if (!known.has(video.videoId)) seed.videos.push({...video,rank:seed.cursor.nextRank++});
    }
    await save(run.id, seed, 'collecting', !cursor);
    cursor = seed.cursor;
    for (const v of seed.videos) known.add(v.videoId);
  }
  const reserve = async count => {
    if (calls + count > dailyCallLimit) throw new SourceError('daily_budget');
    // Preserve the cap even if the process stops while the requests are in flight.
    await db.query('update everycoll.kr_chart_work set api_calls=api_calls+$2 where run_id=$1', [run.id, count]);
    calls += count;
  };
  const read = youtubeChartReader(key);
  const registeredCount=async()=>Number((await db.query('select count(*) as n from everycoll.kr_registered_chart_videos where run_id=$1',[run.id])).rows[0].n);
  try {
    // Old editions reached the cap with mixed-country seeds. Keep the raw
    // observations and resume from their cursor if the verified pool is short.
    const unverified = await db.query(`select distinct v.video->>'channelId' as id from everycoll.kr_chart_videos v
      left join everycoll.kr_chart_registrations p on p.run_id=v.run_id and p.channel_id=v.video->>'channelId'
      where v.run_id=$1 and v.video->>'channelId' ~ '^UC[A-Za-z0-9_-]{22}$' and p.channel_id is null
        and coalesce(v.video->>'channelCountry',v.video#>>'{chartOrigin,channelCountry}') is null
      order by 1`,[run.id]);
    for (let i=0; i<unverified.rows.length; i+=50) {
      await reserve(1);
      const entries=await readRegistrationBatch(unverified.rows.slice(i,i+50).map(row=>row.id),key);
      await db.query(`insert into everycoll.kr_chart_registrations(run_id,channel_id,country_code,checked_at)
        select $1, p->>'id', p->>'country',(p->>'checkedAt')::timestamptz from jsonb_array_elements($2::jsonb) p
        on conflict do nothing`,[run.id,JSON.stringify(entries.map(([id,profile])=>({id,...profile})))]);
    }
    eligible=await registeredCount();
    if (eligible >= chartTarget && !cursor.pending.length) {
      if (run.outcome !== 'target_reached') await save(run.id,{cursor,videos:[]},'target_reached');
      return report('target_reached');
    }
    if (['sources_exhausted','daily_budget'].includes(run.outcome)) return report(run.outcome);
    let previous = Math.floor(eligible / 1000);
    for (;;) {
      if (seoulDay(new Date().toISOString()) !== day) throw new SourceError('observation_day_ended');
      const result = await advanceChart(cursor, known, read, reserve);
      const next = result.cursor;
      const outcome = !next.pending.length && eligible + result.videos.length >= chartTarget ? 'target_reached'
        : !next.pending.length && !next.channels.length && !next.feeds.length ? 'sources_exhausted' : 'collecting';
      await save(run.id, result, outcome);
      cursor = next;
      eligible += result.videos.length;
      for (const v of result.videos) known.add(v.videoId);
      if (outcome !== 'collecting') return report(outcome);
      if (Math.floor(eligible / 1000) > previous) {
        previous = Math.floor(eligible / 1000);
        report(outcome);
      }
    }
  } catch (error) {
    eligible=await registeredCount();
    const code = /^[a-z_0-9]{1,48}$/.test(error.code ?? '') ? error.code : 'collection_error';
    const outcome = eligible>=chartTarget && ['source_quota','daily_budget'].includes(code) ? 'target_reached' : code;
    await db.query('update everycoll.kr_chart_work set outcome=$2,updated_at=clock_timestamp() where run_id=$1', [run.id, outcome]);
    report(outcome);
    if (!['target_reached','daily_budget','source_quota','observation_day_ended'].includes(outcome)) throw error;
  }
}

try { await collect(); }
catch (error) {
  console.error('Daily video chart:', /^[a-z_0-9]{1,48}$/i.test(error.code ?? '') ? error.code : 'collection_failed');
  process.exitCode = 1;
} finally { await db.end(); }
