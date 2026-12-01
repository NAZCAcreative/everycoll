import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { scopeArchivedCharts } from './channel-countries.mjs';
import { seoulDay } from './archive-date.mjs';

const queryUrl = 'https://api.supabase.com/v1/projects/woajelcxewisysfugeie/database/query';
const [rankingSql, pageSql] = await Promise.all(['rankings.sql','kr-chart-page.sql'].map(name =>
  readFile(new URL(name, import.meta.url), 'utf8')));

// The management endpoint accepts SQL text. Bind only values from the typed
// date argument and the pinned database batch. Credentials travel in the header.
function bind(sql, values) {
  return sql.replace(/\$(\d+)(?=::)/g, (_, index) => {
    const value = values[Number(index)-1];
    return value == null ? 'null' : "'" + String(value).replaceAll("'","''") + "'";
  });
}
async function parallel(input, read) {
  let next = 0;
  const results = [];
  async function lane() {
    while (next < input.length) {
      const i = next++;
      results[i] = await read(input[i]);
    }
  }
  await Promise.all(Array.from({length:Math.min(input.length,4)},lane));
  return results;
}

async function saveSnapshot(name, json) {
  const file = new URL('./data/' + name + '.json', import.meta.url);
  const temp = new URL('./data/' + name + '-' + randomUUID() + '.tmp', import.meta.url);
  try {
    await writeFile(temp,json,{flag:'wx'});
    await rename(temp,file);
  } finally { await unlink(temp).catch(()=>{}); }
}

async function refreshTopics(query, country, day) {
  const [marketSql, channelSql] = await Promise.all(['topic-rankings.sql','topic-channel-pages.sql'].map(name =>
    readFile(new URL(name,import.meta.url),'utf8')));
  const market = JSON.parse((await query(marketSql,[day,country,'all'])).snapshot);
  if (market.code !== country || (day && market.archiveDate && market.archiveDate !== day)) throw new Error('archive_batch_changed');
  // Fetch only the response keys from the dated edition. A full travel edition
  // can contain hundreds of upload pages, too large for one SQL response.
  const refs = [];
  const topicsByRun = new Map();
  for (const topic of Object.values(market.topics)) {
    const { runId, channelPageKeys: keys } = topic;
    topic.channelPages = keys?.length ? [] : null;
    topicsByRun.set(runId,topic);
    for (const key of keys ?? []) refs.push({run_id:runId,response_key:key});
    delete topic.runId;
    delete topic.channelPageKeys;
  }
  const batches = [];
  for (let i=0; i<refs.length; i+=40) batches.push(refs.slice(i,i+40));
  const pages = await parallel(batches,async batch => {
    const result = await query(channelSql,[JSON.stringify(batch),country,market.archiveDate]);
    const key = row => row.run_id + '/' + row.response_key;
    const received = new Set(result.pages.map(key));
    if (result.pages.length !== batch.length || batch.some(ref=>!received.has(key(ref)))) throw new Error('archive_incomplete_edition');
    return result.pages;
  });
  for (const group of pages) for (const {run_id,...page} of group) topicsByRun.get(run_id).channelPages.push(page);
  const json = JSON.stringify(market);
  if (market.archiveDate && (!day || day === seoulDay(new Date().toISOString()))) await saveSnapshot('topics-'+country,json);
  process.stdout.write(json);
}

async function refresh() {
  const topics = process.argv[2] === '--topics';
  const country = topics ? process.argv[3] : null;
  if (topics && !/^[A-Z]{2}$/.test(country ?? '')) throw new Error('archive_country_index');
  const day = process.argv[topics ? 4 : 2];
  if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('invalid_archive_date');
  const token = (await buffer(process.stdin)).toString('utf8').trim();
  if (!token) throw new Error('missing_archive_credentials');
  async function query(sql, values) {
    const request = () => fetch(queryUrl, { method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({query:bind(sql,values),read_only:true}) });
    let response = await request();
    if (response.status === 429) {
      const seconds = Number(response.headers.get('retry-after') ?? response.headers.get('x-ratelimit-reset') ?? 60);
      if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 60) {
        await response.body?.cancel();
        await delay((seconds+1)*1000);
        response = await request();
      }
    }
    if (!response.ok) throw new Error('archive_query_' + response.status);
    return (await response.json())[0];
  }
  if (topics) return refreshTopics(query,country,day);
  const snapshot = async values => JSON.parse((await query(rankingSql,values)).snapshot);
  const index = await snapshot([day,'index',null,null]);
  if (index.countries.length !== 10) throw new Error('archive_country_index');
  if (index.archiveDate) {
    index.countries = await parallel(index.countries, async market => {
      if (market.status !== 'succeeded') return market;
      const data = await snapshot([index.archiveDate,market.code,index.scheduledFor,index.scopeKey]);
      const country = data.countries[0];
      if (data.scheduledFor !== index.scheduledFor || data.archiveDate !== index.archiveDate ||
          country?.code !== market.code || country.status !== 'succeeded') throw new Error('archive_batch_changed');
      return country;
    });
    // A dated read resolves only the requested market when it is served. Keep
    // unverified source rows on disk during an outage so a later lookup can retry.
    if (!day) {
      const scoped = await scopeArchivedCharts(index.countries);
      index.countries = scoped.map((country,i) => country.countryVerificationPending ? index.countries[i] : country);
    }
    for (const {expandedChart: edition} of index.countries) {
      if (!edition) continue;
      const pageSize = 750, offsets = [];
      for (let i=0; i<edition.count; i+=pageSize) offsets.push(i);
      // Pin the exact membership before paging. A later profile verification
      // can admit an existing raw candidate even without appending a position.
      const pages = await parallel(offsets, async offset => (await query(pageSql,
        [edition.runId,'{'+edition.positions.slice(offset,offset+pageSize).join(',')+'}'])).videos);
      edition.videos = pages.flat();
      if (new Set(edition.videos.map(v=>v.videoId)).size !== edition.count || edition.videos.length !== edition.count)
        throw new Error('archive_incomplete_edition');
      delete edition.runId;
      delete edition.positions;
    }
  }
  const json = JSON.stringify(index);
  if (day) { process.stdout.write(json); return; }
  await saveSnapshot('rankings',json);
  for (const c of index.countries) console.log(c.code,c.status,c.expandedChart?.count ?? c.videos.length);
}

refresh().catch(error=>{
  const detail = error.code ?? error.message;
  console.error(/^(archive_[a-z0-9_]+|source_[a-z0-9_]+|invalid_archive_date|missing_credentials|missing_archive_credentials|E[A-Z0-9]+)$/.test(detail)
    ? detail : 'archive_refresh_failed');
  process.exitCode=1;
});
