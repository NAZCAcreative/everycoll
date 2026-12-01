import { SourceError } from './http.mjs';
import { listYouTubeItems, readYouTubePage } from './youtube-api.mjs';
import { formatMetadata } from './youtube-format.mjs';
import { createRegistrationReader, readRegistrationBatch, videosFromCountry } from './channel-country.mjs';

const sampleLimit = 50;
const cacheMs = 10 * 60_000;
const videoId = /^[A-Za-z0-9_-]{11}$/;

function count(value) {
  if (value == null) return null;
  if (!/^\d{1,20}$/.test(String(value))) throw new SourceError('source_response_shape');
  return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
}

export function createKeywordSearchReader({ readKey, transport = fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  const registrations = createRegistrationReader(async ids => readRegistrationBatch(ids,await readKey(),
    (url,headers)=>readYouTubePage(url,headers,transport,AbortSignal.timeout(15000))));

  async function load(term, country, cutoff, from) {
    const key = await readKey();
    if (!key) throw new SourceError('missing_credentials');
    const signal = AbortSignal.timeout(25_000);
    const list = (resource, params) => listYouTubeItems(resource, params, key, transport, signal);
    const publishedThrough = new Date(cutoff).toISOString();
    const publishedFrom = from === null ? null : new Date(from).toISOString();
    const hits = await list('search', { q: term, type: 'video', order: 'relevance', regionCode: country,
      part: 'snippet', maxResults: String(sampleLimit), fields: 'items(id/videoId)', publishedBefore: publishedThrough,
      ...(publishedFrom && { publishedAfter: publishedFrom }),
    });
    const ranks = new Map();
    for (const [index, hit] of hits.slice(0, sampleLimit).entries()) {
      const id = hit?.id?.videoId;
      if (typeof id !== 'string' || !videoId.test(id)) throw new SourceError('source_response_shape');
      if (!ranks.has(id)) ranks.set(id, index + 1);
    }
    const items = ranks.size ? await list('videos', { id: [...ranks.keys()].join(','), maxWidth: 640, part: 'snippet,statistics,status,contentDetails,player,topicDetails',
      fields: 'items(id,snippet(title,channelId,channelTitle,categoryId,publishedAt,tags),statistics(viewCount,likeCount,commentCount),status/privacyStatus,contentDetails(duration,regionRestriction),player(embedWidth,embedHeight),topicDetails)',
    }) : [];
    // The statistics response can omit a video or return IDs in a different order.
    const byId = new Map(items.map(item => [item.id, item]));
    const videos = [];
    for (const [id, rank] of ranks) {
      const item = byId.get(id);
      const limits = item?.contentDetails?.regionRestriction;
      if (item?.status?.privacyStatus !== 'public' || limits?.blocked?.includes(country) ||
          (limits?.allowed && !limits.allowed.includes(country))) continue;
      const { snippet, statistics } = item;
      const published = Date.parse(snippet?.publishedAt);
      if (!snippet?.title || !Number.isFinite(published)) throw new SourceError('source_response_shape');
      if (published > cutoff || (from !== null && published < from)) continue;
      videos.push({
        rank, videoId: id, title: snippet.title, channel: snippet.channelTitle, channelId: snippet.channelId,
        categoryId: snippet.categoryId, topicDetails: item.topicDetails, publishedAt: snippet.publishedAt, tags: snippet.tags ?? [], ...formatMetadata(item),
        views: count(statistics?.viewCount), likes: count(statistics?.likeCount), comments: count(statistics?.commentCount),
      });
    }
    const profiles = await registrations(videos.map(v=>v.channelId));
    return { country, observedAt: new Date(now()).toISOString(), publishedFrom, publishedThrough, searchCount: ranks.size,
      videos:videosFromCountry(videos,country,profiles) };
  }

  return async function readKeywordSearch({ term, country, day = null, days = null, publishedOn = null }) {
    const started = now();
    const throughDay = publishedOn || day;
    const dayEnd = throughDay ? Date.parse(throughDay + 'T23:59:59.999+09:00') : Infinity;
    const cutoff = Math.min(started, dayEnd);
    const from = publishedOn ? Date.parse(publishedOn + 'T00:00:00+09:00') : days ? cutoff - days * 86_400_000 : null;
    if (from !== null && from > cutoff) throw new SourceError('invalid_date');
    // View, category and subscriber filters can all reuse the same search sample.
    const id = JSON.stringify([country, term.toLowerCase(), cutoff === started ? null : throughDay, publishedOn, publishedOn ? null : days]);
    const cached = cache.get(id);
    if (cached && cached.until > started) return cached.sample;
    if (!pending.has(id)) {
      const job = load(term, country, cutoff, from).then(sample => {
        if (cache.size >= 128) cache.delete(cache.keys().next().value);
        cache.set(id, { sample, until: now() + cacheMs });
        return sample;
      }).finally(() => pending.delete(id));
      pending.set(id, job);
    }
    return pending.get(id);
  };
}
