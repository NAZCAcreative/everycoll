import { readDailyReview, readOverlappingMarkets, readRankingBatch, readRankingCountry, readRankingIndex, readTopicBatch } from './archive-query.mjs';
import { prepareArchiveSnapshot } from './archive-snapshot.mjs';
import { dashboardDatabase } from './postgres.mjs';

// Share in-flight reads within a warm instance. A cold instance always starts
// from PostgreSQL, including the calendar and the actual dated batch.
function cachedReads(limit, ttl, now) {
  const cache = new Map();
  return (key, load) => {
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
  };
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

export function createHostedArchive(query = queryArchive, now = Date.now) {
  const indexes = cachedReads(8, 30_000, now);
  const markets = cachedReads(20, 120_000, now);
  const snapshots = cachedReads(8, 120_000, now);
  const index = day => indexes(day ?? '', () => readRankingIndex(query, day, true));

  async function batchFor(day) {
    const batch = await index(day);
    if (day && !batch.archiveDate) throw Object.assign(new Error('Missing archive'), {
      code: 'archive_not_found', availableDates: batch.availableDates,
    });
    return batch;
  }
  function countryFrom(batch, market) {
    const key = [batch.archiveDate, batch.scheduledFor, batch.scopeKey, market.code].join('/');
    return markets(key, () => readRankingCountry(query, batch, market, true));
  }
  async function rankings(day, code) {
    const batch = await batchFor(day);
    const key = [batch.archiveDate, batch.scheduledFor, batch.scopeKey, code, ...batch.availableDates].join('/');
    const read = countries => readRankingBatch(query, {...batch,countries}, true, undefined, market => countryFrom(batch, market));
    return snapshots(key, async () => {
      if (!code) return prepareArchiveSnapshot(await read(batch.countries));
      const selected = await read(batch.countries.filter(market => market.code === code));
      const matches = await readOverlappingMarkets(query, batch, selected.countries[0]);
      if (matches.length) {
        const others = await read(batch.countries.filter(market => matches.includes(market.code)));
        selected.countries.push(...others.countries);
      }
      return prepareArchiveSnapshot(selected);
    });
  }
  async function regional(day, code) {
    const batch = await batchFor(day);
    const country = await countryFrom(batch, batch.countries.find(market => market.code === code));
    // Topic evidence uses only the national base chart from the same slot.
    return prepareArchiveSnapshot({...batch, countries:[country]});
  }
  return {
    index, rankings, regional,
    topics: (country, day) => readTopicBatch(query, country, day, true),
    review: day => readDailyReview(query, day),
    discovery: async day => (await query('select everycoll.discovery_dashboard($1::date) as report', [day])).report,
  };
}
