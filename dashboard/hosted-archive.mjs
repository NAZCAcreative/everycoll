import { readDailyReview, readRankingBatch, readRankingIndex, readTopicBatch } from './archive-query.mjs';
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
    throw Object.assign(new Error('Archive database unavailable', {cause:error}), {code:'rankings_unavailable'});
  }
}

export function createHostedArchive(query = queryArchive, now = Date.now) {
  const indexes = cachedReads(8, 30_000, now);
  const snapshots = cachedReads(2, 120_000, now);
  const index = day => indexes(day ?? '', () => readRankingIndex(query, day, true));

  async function rankings(day) {
    const batch = await index(day);
    if (day && !batch.archiveDate) throw Object.assign(new Error('Missing archive'), {
      code: 'archive_not_found', availableDates: batch.availableDates,
    });
    const key = [batch.archiveDate, batch.scheduledFor, batch.scopeKey, ...batch.availableDates].join('/');
    return snapshots(key, async () => prepareArchiveSnapshot(await readRankingBatch(query, batch, true)));
  }
  return {
    index, rankings,
    topics: (country, day) => readTopicBatch(query, country, day, true),
    review: day => readDailyReview(query, day),
    discovery: async day => (await query('select everycoll.discovery_dashboard($1::date) as report', [day])).report,
  };
}
