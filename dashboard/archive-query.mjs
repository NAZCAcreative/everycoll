import { readFile } from 'node:fs/promises';

const [rankingSql, pageSql, marketSql, channelSql, reviewSql, overlapSql, pageIndexSql] = await Promise.all([
  'rankings.sql', 'kr-chart-page.sql', 'topic-rankings.sql', 'topic-channel-pages.sql', 'daily-review.sql', 'rank-overlaps.sql', 'expanded-page-index.sql',
].map(name => readFile(new URL(name, import.meta.url), 'utf8')));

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

export async function readTopicBatch(query, country, day, publicOnly, topic = null) {
  const market = JSON.parse((await query(marketSql,[day,country,'all',publicOnly,topic])).snapshot);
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
    const result = await query(channelSql,[JSON.stringify(batch),country,market.archiveDate,publicOnly]);
    const key = row => row.run_id + '/' + row.response_key;
    const received = new Set(result.pages.map(key));
    if (result.pages.length !== batch.length || batch.some(ref=>!received.has(key(ref)))) throw new Error('archive_incomplete_edition');
    return result.pages;
  });
  for (const group of pages) for (const {run_id,...page} of group) topicsByRun.get(run_id).channelPages.push(page);
  return market;
}

export async function readRankingIndex(query, day, publicOnly) {
  const { snapshot } = await query(rankingSql, [day, 'index', null, null, publicOnly, true]);
  const index = JSON.parse(snapshot);
  if (index.countries.length !== 10) throw new Error('archive_country_index');
  return index;
}

export async function readRankingCountry(query, index, market, publicOnly, regionalOnly = false) {
  if (market.status !== 'succeeded') return market;
  const {snapshot} = await query(rankingSql,[index.archiveDate,market.code,index.scheduledFor,index.scopeKey,publicOnly,regionalOnly]);
  const data = JSON.parse(snapshot), country = data.countries[0];
  if (data.scheduledFor !== index.scheduledFor || data.archiveDate !== index.archiveDate ||
      country?.code !== market.code || country.status !== 'succeeded') throw new Error('archive_batch_changed');
  return country;
}

export async function readRankingBatch(query, index, publicOnly, scopeCountries,
  readCountry = market => readRankingCountry(query, index, market, publicOnly)) {
  // The calendar may share its pinned index with multiple requests.
  index = { ...index };
  if (index.archiveDate) {
    index.countries = await parallel(index.countries, async market => {
      const country = await readCountry(market);
      return country.expandedChart ? { ...country, expandedChart:{...country.expandedChart} } : country;
    });
    // A dated read resolves only the requested market when it is served. Keep
    // unverified source rows on disk during an outage so a later lookup can retry.
    if (scopeCountries) {
      const scoped = await scopeCountries(index.countries);
      index.countries = scoped.map((country,i) => country.countryVerificationPending ? index.countries[i] : country);
    }
    for (const {expandedChart: edition} of index.countries) {
      if (!edition) continue;
      const pageSize = publicOnly ? 2000 : 750, offsets = [];
      for (let i=0; i<edition.count; i+=pageSize) offsets.push(i);
      // Pin the exact membership before paging. A later profile verification
      // can admit an existing raw candidate even without appending a position.
      const pages = await parallel(offsets, async offset => (await query(pageSql,
        [edition.runId,'{'+edition.positions.slice(offset,offset+pageSize).join(',')+'}',publicOnly])).videos);
      edition.videos = pages.flat();
      if (new Set(edition.videos.map(v=>v.videoId)).size !== edition.count || edition.videos.length !== edition.count)
        throw new Error('archive_incomplete_edition');
      delete edition.runId;
      delete edition.positions;
    }
  }
  return index;
}

export async function readDailyReview(query, day) {
  return JSON.parse((await query(reviewSql, [day])).snapshot);
}

export async function readOverlappingMarkets(query, batch, country, publicOnly = true) {
  // Consider both sources because a late expansion can fall on another Seoul day.
  const ids = new Set([...country.videos, ...(country.expandedChart?.videos ?? [])].map(v => v.videoId).filter(Boolean));
  if (!ids.size) return [];
  const result = await query(overlapSql, [batch.scheduledFor, batch.scopeKey, batch.archiveDate, country.code, [...ids], publicOnly]);
  return result.codes;
}

export async function readExpandedPageIndex(query, batch, market, publicOnly = true) {
  if (market.status !== 'succeeded' || !['KR','US'].includes(market.code)) return null;
  const result = await query(pageIndexSql, [batch.scheduledFor,batch.scopeKey,market.code,batch.archiveDate,publicOnly]);
  return result?.edition;
}

export async function readExpandedPage(query, runId, positions, publicOnly = true) {
  if (!positions.length) return [];
  const {videos} = await query(pageSql, [runId, positions, publicOnly]);
  if (videos.length !== positions.length) throw Object.assign(new Error('Edition changed'), {code:'archive_page_changed'});
  return videos;
}
