import { SourceError } from '../worker/http.mjs';
import { getLiveKey } from './live-credentials.mjs';
import { readYouTubePage } from './live.mjs';

const ttl = 24 * 60 * 60 * 1000;
const batchSize = 50;
const channelId = /^UC[A-Za-z0-9_-]{22}$/;

function subscriberStat(statistics, observedAt) {
  if (statistics?.hiddenSubscriberCount === true) return { status: 'hidden', count: null, observedAt };
  const raw = statistics?.subscriberCount;
  if (raw == null) return { status: 'unavailable', count: null, observedAt };
  const count = Number(raw);
  if (!/^\d+$/.test(String(raw)) || !Number.isSafeInteger(count)) throw new SourceError('source_response_shape');
  return { status: 'public', count, observedAt };
}

export function createChannelStatsReader({ readKey = getLiveKey, transport = fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();

  async function readBatch(ids) {
    const key = await readKey();
    if (!key) throw new SourceError('missing_credentials');
    const url = new URL('https://www.googleapis.com/youtube/v3/channels');
    url.searchParams.set('id', ids.join(','));
    url.searchParams.set('part', 'statistics');
    url.searchParams.set('maxResults', String(batchSize));
    url.searchParams.set('fields', 'nextPageToken,items(id,statistics(hiddenSubscriberCount,subscriberCount))');
    const signal = AbortSignal.timeout(15_000);
    const tokens = new Set();
    const items = new Map();
    while (true) {
      const { payload } = await readYouTubePage(url, { 'X-Goog-Api-Key': key }, transport, signal);
      if (!Array.isArray(payload?.items)) throw new SourceError('source_response_shape');
      for (const item of payload.items) {
        if (!ids.includes(item?.id) || items.has(item.id)) throw new SourceError('source_response_shape');
        items.set(item.id, item.statistics);
      }
      const token = payload.nextPageToken;
      if (!token) break;
      if (typeof token !== 'string' || tokens.has(token) || tokens.size >= ids.length) {
        throw new SourceError('source_pagination');
      }
      tokens.add(token);
      url.searchParams.set('pageToken', token);
    }
    // Cache only after the entire batch has been validated. An omitted channel
    // and a hidden channel have distinct meanings, even though both lack a count.
    const completed = now();
    const observedAt = new Date(completed).toISOString();
    const result = new Map(ids.map(id => [id, subscriberStat(items.get(id), observedAt)]));
    for (const [id, stat] of result) cache.set(id, { expires: completed + ttl, stat });
    return result;
  }

  return async function getStats(channelIds) {
    const ids = [...new Set(channelIds)].filter(id => typeof id === 'string' && channelId.test(id));
    const start = now();
    for (const [id, entry] of cache) {
      if (entry.expires <= start) cache.delete(id);
    }
    const missing = ids.filter(id => !cache.has(id) && !pending.has(id));
    for (let i = 0; i < missing.length; i += batchSize) {
      const batch = missing.slice(i, i + batchSize);
      const job = readBatch(batch).finally(() => {
        for (const id of batch) pending.delete(id);
      });
      for (const id of batch) pending.set(id, job);
    }
    return new Map(await Promise.all(ids.map(async id =>
      [id, cache.get(id)?.stat ?? (await pending.get(id)).get(id)])));
  };
}

export const getChannelStats = createChannelStatsReader();
