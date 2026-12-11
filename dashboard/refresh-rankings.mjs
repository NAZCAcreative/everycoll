import { rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { createManagementQuery } from './management-query.mjs';
import { createArchiveCountryScoper } from './channel-countries.mjs';
import { seoulDay } from './archive-date.mjs';
import { readRankingIndex, readRankingBatch, readTopicBatch } from './archive-query.mjs';

const scopeArchivedCharts = createArchiveCountryScoper(new URL('./data/channel-countries.json',import.meta.url));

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
  const query = createManagementQuery(token, {retryRateLimit:true});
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
