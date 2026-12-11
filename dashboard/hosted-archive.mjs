import { readDailyReview, readExpandedPage, readExpandedPageIndex, readOverlappingMarkets, readRankingBatch, readRankingCountry, readRankingIndex, readTopicBatch } from './archive-query.mjs';
import { otherCountryRanks, prepareArchiveSnapshot } from './archive-snapshot.mjs';
import { createRankingPages } from './ranking-pages.mjs';
import { seoulDay } from './archive-date.mjs';
import { dashboardDatabase } from './postgres.mjs';

// Share in-flight reads within a warm instance. A cold instance always starts
// from PostgreSQL, including the calendar and the actual dated batch.
function cachedReads(limit, ttl, now) {
  const cache = new Map();
  function read(key, load) {
    const prior = cache.get(key);
    if (prior && prior.until > now()) return prior.value;
    cache.delete(key);
    if (cache.size >= limit) cache.delete(cache.keys().next().value);
    const entry = { until: Infinity };
    entry.value = load().then(result => {
      const expiry = result.validUntil ? Date.parse(result.validUntil) : result.expires;
      entry.until = Math.min(now() + ttl, Number.isFinite(expiry) ? expiry : Infinity);
      return result;
    }).catch(error => {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    });
    cache.set(key, entry);
    return entry.value;
  }
  read.invalidate = key => cache.delete(key);
  return read;
}

async function queryArchive(sql, values) {
  try {
    const db = dashboardDatabase(process.env.EVERYCOLL_DASHBOARD_DATABASE_URL);
    return (await db.query(sql, values)).rows[0];
  } catch (error) {
    const reason = /^[A-Z0-9_]+$/.test(error.code ?? '') ? error.code :
      /time.?out/i.test(error.message) ? 'timeout' : 'connection_or_query';
    console.error('Dashboard database read failed', reason);
    throw Object.assign(new Error('Archive database unavailable', {cause:error}), {code:'rankings_unavailable'});
  }
}

export function createHostedArchive(query = queryArchive, now = Date.now, paused = async () => new Set(), {publicOnly = true} = {}) {
  const indexes = cachedReads(8, 30_000, now);
  const markets = cachedReads(20, 120_000, now);
  const snapshots = cachedReads(8, 120_000, now);
  const pageIndexes = cachedReads(12, 120_000, now);
  const index = day => indexes(day ?? '', () => readRankingIndex(query, day, publicOnly));

  async function batchFor(day) {
    const [batch, off] = await Promise.all([index(day), paused()]);
    if (day && !batch.archiveDate) throw Object.assign(new Error('Missing archive'), {
      code: 'archive_not_found', availableDates: batch.availableDates,
    });
    // A paused country is absent from every chart, comparison and rank lookup.
    return off.size ? {...batch, countries:batch.countries.filter(market => !off.has(market.code))} : batch;
  }
  function marketOf(batch, code) {
    const market = batch.countries.find(entry => entry.code === code);
    if (!market) throw Object.assign(new Error('Country not served'), {code:'invalid_country'});
    return market;
  }
  function countryFrom(batch, market, regionalOnly = false) {
    const key = [batch.archiveDate, batch.scheduledFor, batch.scopeKey, market.code, regionalOnly].join('/');
    return markets(key, () => readRankingCountry(query, batch, market, publicOnly, regionalOnly));
  }
  // The keyword lists need no other country's chart, so they skip the search for shared videos.
  async function rankings(day, code, {related = true} = {}) {
    const batch = await batchFor(day);
    if (code) marketOf(batch, code);
    const key = [batch.archiveDate, batch.scheduledFor, batch.scopeKey, code, related, ...batch.availableDates,
      ...batch.countries.map(market => market.code)].join('/');
    const read = countries => readRankingBatch(query, {...batch,countries}, publicOnly, undefined, market => countryFrom(batch, market));
    return snapshots(key, async () => {
      if (!code) return prepareArchiveSnapshot(await read(batch.countries));
      const selected = await read(batch.countries.filter(market => market.code === code));
      const matches = related ? await readOverlappingMarkets(query, batch, selected.countries[0], publicOnly) : [];
      if (matches.length) {
        const others = await read(batch.countries.filter(market => matches.includes(market.code)));
        selected.countries.push(...others.countries);
      }
      return prepareArchiveSnapshot(selected);
    });
  }
  function regionalFrom(batch, market) {
    const key = ['regional',batch.archiveDate,batch.scheduledFor,batch.scopeKey,market.code,...batch.availableDates].join('/');
    return snapshots(key, async () => {
      const country = await countryFrom(batch, market, true);
      return prepareArchiveSnapshot({...batch, countries:[country]});
    });
  }
  async function regional(day, code) {
    const batch = await batchFor(day);
    return regionalFrom(batch, marketOf(batch, code));
  }
  async function rankingPage(day, code, options, readFormats, scopeCountries, retry = true) {
    const batch = await batchFor(day);
    const market = marketOf(batch, code);
    const key = [batch.archiveDate,batch.scheduledFor,batch.scopeKey,code].join('/');
    const model = await pageIndexes(key, async () => {
      let source, details;
      const expanded = await readExpandedPageIndex(query,batch,market,publicOnly);
      if (expanded && seoulDay(expanded.observedAt) === batch.archiveDate) {
        const {rows,runId,...metadata} = expanded;
        const compact = rows.map(([rank,videoId,views,title,channel,channelId,categoryId,tags,topicDetails,duration,
          embedWidth,embedHeight,publishedAt,type,sourceType,formatCheckedAt,topicCheckedAt]) => ({rank,videoId,views,title,channel,channelId,categoryId,
          tags,topicDetails,duration,embedWidth,embedHeight,publishedAt,formatCheckedAt,topicCheckedAt,channelCountry:code,chartOrigin:{type,sourceType}}));
        const [verified] = await scopeCountries([{...market,videos:compact}]);
        source = {...verified,archiveDate:batch.archiveDate,videos:await readFormats(verified.videos),videoTarget:10000,
          observedAt:expanded.observedAt,expandedChart:{...metadata,target:10000,count:rows.length}};
        details = positions => readExpandedPage(query,runId,positions,publicOnly);
      } else {
        const record = await regionalFrom(batch,market);
        await record.includeFormats(code,readFormats,scopeCountries);
        source = record.regionalSources.get(code);
      }
      return {validUntil:batch.validUntil,read:createRankingPages(source,{details})};
    });
    try {
      return {archiveDate:batch.archiveDate,availableDates:batch.availableDates,validUntil:batch.validUntil,
        country:await model.read(options)};
    } catch (error) {
      if (error.code === 'archive_page_changed') {
        pageIndexes.invalidate(key);
        if (retry && !options.edition) return rankingPage(day,code,options,readFormats,scopeCountries,false);
        throw Object.assign(new Error('Edition changed'), {code:'chart_changed'});
      }
      throw error;
    }
  }
  async function relatedRanks(day, code, videoId) {
    const batch = await batchFor(day), selected = {code,videos:[{videoId}]};
    const codes = await readOverlappingMarkets(query,batch,selected,publicOnly);
    const others = await Promise.all(batch.countries.filter(m=>codes.includes(m.code)).map(async market => {
      const country = await countryFrom(batch,market), expanded = country.expandedChart;
      if (!expanded || seoulDay(expanded.observedAt) !== batch.archiveDate) return country;
      const row = await query(`select v.position,v.video from everycoll.kr_registered_chart_videos v
        join everycoll.collection_runs r on r.id=v.run_id
        where v.run_id=$1::uuid and v.video_id=$2::text and (r.dashboard_allowed or not $3::boolean) and r.expires_at>now()`,[expanded.runId,videoId,publicOnly]);
      return {...country,expandedChart:null,videos:row && expanded.positions.includes(row.position) ? [row.video] : []};
    }));
    return otherCountryRanks(selected,prepareArchiveSnapshot({...batch,countries:others}).sources)[videoId] ?? [];
  }
  return {
    index, rankings, regional, rankingPage, relatedRanks, supportsTopicFilter:true,
    topics: (country, day, topic) => readTopicBatch(query, country, day, publicOnly, topic),
    review: day => readDailyReview(query, day),
    discovery: async day => (await query('select everycoll.discovery_dashboard($1::date) as report', [day])).report,
  };
}
