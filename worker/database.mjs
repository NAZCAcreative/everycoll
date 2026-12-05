import pg from 'pg';

export function connectDatabase(env) {
  if (!env.EVERYCOLL_DATABASE_URL) throw new Error('Missing EVERYCOLL_DATABASE_URL');
  let url;
  try { url = new URL(env.EVERYCOLL_DATABASE_URL); } catch { throw new Error('Invalid EVERYCOLL_DATABASE_URL'); }
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) throw new Error('Expected a PostgreSQL URL');
  if (url.port === '6543' && (url.hostname.endsWith('.pooler.supabase.com') || url.hostname.endsWith('.supabase.co'))) {
    throw new Error('Use Supabase Session pooler port 5432 for the job lock');
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) url.searchParams.set('sslmode', 'verify-full');
  return new pg.Client({ connectionString: url.href, application_name: 'everycoll-worker',
    connectionTimeoutMillis: 10000, statement_timeout: 30000, query_timeout: 35000 });
}

export async function checkDatabase(db, requireYouTubeKeywords = false, requireBriefings = false) {
  const { rows } = await db.query(`
    select has_schema_privilege(current_user, 'everycoll', 'USAGE')
      and has_table_privilege(current_user, 'everycoll.collection_runs', 'SELECT')
      and has_table_privilege(current_user, 'everycoll.collection_runs', 'UPDATE')
      and has_table_privilege(current_user, 'everycoll.collection_runs', 'DELETE')
      and (select bool_and(has_table_privilege(current_user, 'everycoll.' || name, 'INSERT'))
           from unnest(array['collection_runs','api_responses','items','metrics','item_links','explanations']) as t(name))
      and has_sequence_privilege(current_user, pg_get_serial_sequence('everycoll.metrics','id'), 'USAGE')
      and has_function_privilege(current_user, 'everycoll.purge_expired_runs()', 'EXECUTE') as ready`);
  if (!rows[0].ready) throw new Error('Missing collector database privileges');
  if (requireYouTubeKeywords) {
    const check = await db.query("select has_table_privilege(current_user, to_regclass('everycoll.youtube_keywords'), 'INSERT') as ready");
    if (!check.rows[0].ready) throw new Error('Missing YouTube keyword table or collector INSERT privilege');
  }
  if (requireBriefings) {
    const check = await db.query(`select has_table_privilege(current_user,to_regclass('everycoll.tracked_keyword_scores'),'INSERT')
      and has_function_privilege(current_user,to_regprocedure('everycoll.tracked_searches(text[])'),'EXECUTE')
      and has_function_privilege(current_user,to_regprocedure('everycoll.prepare_daily_briefings(timestamptz)'),'EXECUTE') as ready`);
    if (!check.rows[0].ready) throw new Error('Missing automatic briefing migration or collector privileges');
  }
}

// Countries an administrator has paused. Every country runs until the setting exists.
export async function pausedCountries(db) {
  const check = await db.query("select has_table_privilege(current_user, to_regclass('everycoll.collection_countries'), 'SELECT') as ready");
  if (!check.rows[0].ready) return new Set();
  const { rows } = await db.query('select code from everycoll.collection_countries where not enabled');
  return new Set(rows.map(row => row.code));
}

// The oldest waiting re-run request, or nothing when none waits or the setting does not exist yet.
export async function retryRequest(db) {
  const check = await db.query("select has_function_privilege(current_user, to_regprocedure('everycoll.collection_request(text,jsonb)'), 'EXECUTE') as ready");
  if (!check.rows[0].ready) return null;
  const { rows } = await db.query("select everycoll.collection_request('take', '{}'::jsonb) as request");
  const id = rows[0].request?.id;
  if (id == null) return null;
  return { id, finish: result => db.query("select everycoll.collection_request('finish', $1::jsonb)", [JSON.stringify({ id, result })]) };
}

export async function claim(db, job, slot, days) {
  const { rows } = await db.query(`
    insert into everycoll.collection_runs as r
      (dataset, platform, source, api_version, access_scope, scope_key, country_code, reporting_window,
       scheduled_for, status, expires_at, parameters)
    values ('live',$1,$2,$3,$4,$5,$6,$7,$8,'running',$8::timestamptz + $9 * interval '24 hours',$10)
    on conflict (dataset, platform, source, access_scope, scope_key, country_code, reporting_window, scheduled_for)
    do update set status='running', error_code=null, observed_at=null, expires_at=excluded.expires_at,
      parameters=excluded.parameters, api_version=excluded.api_version
      where r.status in ('failed','running')
    returning id`, [job.platform, job.source, job.version, job.access, job.key, job.country, job.window,
    slot.toISOString(), days, JSON.stringify(job.params)]);
  return rows[0]?.id;
}

export async function mark(db, id, status, code) {
  // An interrupted COMMIT response may already have committed the observation.
  await db.query("update everycoll.collection_runs set status=$2, error_code=$3 where id=$1 and status='running'", [id, status, code]);
}

const columns = {
  api_responses: ['response_key','endpoint','fetched_at','http_status','payload'],
  items: ['item_key','kind','external_id','author_external_id','author_handle','title','body_text','permalink',
    'source_published_at','language_code','media_type','source_category','position','position_basis','attributes'],
  item_links: ['from_key','to_key','relation'],
  metrics: ['item_key','metric_name','value','unit','metric_scope','period','dimensions'],
  explanations: ['item_key','locale','category','summary','evidence_status','evidence'],
  youtube_keywords: ['keyword_rank','term','video_count','channel_count','unknown_channel_video_count',
    'best_video_rank','title_count','tag_count','evidence'],
  tracked_keyword_scores: ['report'],
};

async function insertBatch(db, id, table, rows) {
  if (!rows.length) return;
  // Only the static table and column lists above reach the SQL identifiers.
  const fields = columns[table].join(', ');
  await db.query(`insert into everycoll.${table} (run_id, ${fields})
    select $1::uuid, ${fields} from jsonb_populate_recordset(null::everycoll.${table}, $2::jsonb)`,
  [id, JSON.stringify(rows)]);
}

export async function saveSnapshot(db, id, snapshot, days, displayAllowed) {
  await db.query('begin');
  try {
    await insertBatch(db, id, 'api_responses', snapshot.responses);
    await insertBatch(db, id, 'items', snapshot.items.map(entry => ({ attributes: {}, ...entry })));
    await insertBatch(db, id, 'item_links', snapshot.links);
    await insertBatch(db, id, 'metrics', snapshot.items.flatMap(entry =>
      entry.metrics.map(m => ({ dimensions: {}, ...m }))));
    await insertBatch(db, id, 'explanations', snapshot.explanations.map(entry => ({ evidence: [], ...entry })));
    if (snapshot.youtubeKeywords) await insertBatch(db, id, 'youtube_keywords', snapshot.youtubeKeywords);
    if (snapshot.trackedScore) await insertBatch(db, id, 'tracked_keyword_scores', [{ report: snapshot.trackedScore }]);
    await db.query(`update everycoll.collection_runs set status='succeeded', error_code=null, observed_at=$2,
      expires_at=$2::timestamptz + $3 * interval '24 hours', dashboard_allowed=$4,
      parameters=parameters || $5::jsonb where id=$1`,
    [id, snapshot.observedAt, days, displayAllowed,JSON.stringify({
      ...(snapshot.channelChecks && {channelChecks:snapshot.channelChecks}),
      ...(snapshot.topicSample && {topicSample:snapshot.topicSample}),
      ...(snapshot.channelSearchUnavailable && {channelSearchUnavailable:true,channelSearchError:snapshot.channelSearchError}),
    })]);
    await db.query('commit');
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
}
