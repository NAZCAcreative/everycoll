import { rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import { createArchiveCountryScoper } from './channel-countries.mjs';
import { seoulDay } from './archive-date.mjs';
import { readRankingIndex, readRankingBatch, readTopicBatch } from './archive-query.mjs';

const queryUrl = 'https://api.supabase.com/v1/projects/woajelcxewisysfugeie/database/query';
const scopeArchivedCharts = createArchiveCountryScoper(new URL('./data/channel-countries.json',import.meta.url));

// The management endpoint accepts SQL text. Bind only values from the typed
// date argument and the pinned database batch. Credentials travel in the header.
function bind(sql, values) {
  return sql.replace(/\$(\d+)(?=::)/g, (_, index) => {
    const value = values[Number(index)-1];
    return value == null ? 'null' : "'" + String(value).replaceAll("'","''") + "'";
  });
}

async function saveSnapshot(name, json) {
  const file = new URL('./data/' + name + '.json', import.meta.url);
  const temp = new URL('./data/' + name + '-' + randomUUID() + '.tmp', import.meta.url);
  try {
    await writeFile(temp,json,{flag:'wx'});
    await rename(temp,file);
  } finally { await unlink(temp).catch(()=>{}); }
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
  if (topics) {
    const market = await readTopicBatch(query, country, day, false);
    const json = JSON.stringify(market);
    if (market.archiveDate && (!day || day === seoulDay(new Date().toISOString()))) await saveSnapshot('topics-'+country,json);
    process.stdout.write(json);
    return;
  }
  const index = await readRankingIndex(query, day, false);
  const data = await readRankingBatch(query, index, false, day ? undefined : scopeArchivedCharts);
  const json = JSON.stringify(data);
  if (day) { process.stdout.write(json); return; }
  await saveSnapshot('rankings',json);
  for (const c of data.countries) console.log(c.code,c.status,c.expandedChart?.count ?? c.videos.length);
}

refresh().catch(error=>{
  const detail = error.code ?? error.message;
  console.error(/^(archive_[a-z0-9_]+|source_[a-z0-9_]+|invalid_archive_date|missing_credentials|missing_archive_credentials|E[A-Z0-9]+)$/.test(detail)
    ? detail : 'archive_refresh_failed');
  process.exitCode=1;
});
