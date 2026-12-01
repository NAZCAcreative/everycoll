import { SourceError } from '../worker/http.mjs';
import { classifyVideo } from './categories.mjs';
import { getChannelStats } from './channel-stats.mjs';
import { getLiveKey } from './live-credentials.mjs';
import { listYouTubeItems } from './live.mjs';
import { formatMetadata, videoFormat } from '../worker/youtube-format.mjs';
import { viewGrowth } from '../worker/topic-performance.mjs';
import { seoulDay } from './archive-date.mjs';

const idPattern = /^UC[A-Za-z0-9_-]{22}$/;
const handlePattern = /^@[\p{L}\p{M}\p{N}_.·-]{1,100}$/u;
const hosts = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);
const tabPattern = /^(?:videos|shorts|streams|playlists|community|posts|featured|about|releases|podcasts)$/;
const sampleLimit = 12;
const caseLimit = 12;

function channelSample(videos) {
  const counts = new Map();
  for (const { categoryId, category } of videos) {
    if (categoryId === 'unclassified') continue;
    counts.set(categoryId, { id: categoryId, label: category, count: (counts.get(categoryId)?.count ?? 0) + 1 });
  }
  const categories = [...counts.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  const minimum = Math.min(categories[0]?.count ?? Infinity, Math.ceil(videos.length / 5));
  return { limit: sampleLimit, count: videos.length, categories: categories.filter(c => c.count >= minimum).slice(0, 3), videos };
}

export function parseChannelInput(input) {
  const value = typeof input === 'string' ? input.trim().normalize('NFC') : '';
  const fail = () => { throw new SourceError('invalid_channel'); };
  if (!value || value.length > 512 || /[\p{Cc}]/u.test(value)) fail();
  if (idPattern.test(value)) return { id: value };
  if (handlePattern.test(value)) return { forHandle: value };
  if (/^@/.test(value)) fail();
  if (/^(?:https?:|(?:www\.|m\.)?youtube\.com\/)/iu.test(value) || /[/:?#\\]/.test(value)) {
    let link, parts;
    try {
      link = new URL(/^https?:/i.test(value) ? value : 'https://' + value);
      parts = link.pathname.replace(/\/+$/, '').slice(1).split('/').map(decodeURIComponent);
    } catch { fail(); }
    if (!hosts.has(link.hostname) || link.username || link.password || link.port || /\\/.test(value)) fail();
    if (parts.length > 1 && tabPattern.test(parts.at(-1))) parts.pop();
    if (parts.length === 1 && handlePattern.test(parts[0])) return { forHandle: parts[0] };
    if (parts.length === 2 && parts[0] === 'channel' && idPattern.test(parts[1])) return { id: parts[1] };
    if (parts.length === 2 && parts[0] === 'user' && /^[\p{L}\p{M}\p{N}_.-]{1,100}$/u.test(parts[1])) {
      return { forUsername: parts[1] };
    }
    if (parts.length === 2 && parts[0] === 'c' && /^[\p{L}\p{M}\p{N}_.-]{1,100}$/u.test(parts[1])) {
      return { q: parts[1] };
    }
    fail();
  }
  if (value.length > 100 || !/[\p{L}\p{N}]/u.test(value)) fail();
  return { q: value };
}

const validImage = thumbnail => {
  try {
    const link = new URL(thumbnail);
    if (link.protocol === 'https:' && /(^|\.)(ytimg\.com|ggpht\.com|googleusercontent\.com)$/.test(link.hostname)) return link.href;
  } catch {}
  return null;
};

function channelSummary(item) {
  const id = typeof item.id === 'string' ? item.id : item.id?.channelId;
  if (!idPattern.test(id) || !item.snippet?.title) throw new SourceError('source_response_shape');
  return { id, title: item.snippet.title, handle: item.snippet.customUrl ?? null,
    thumbnail: validImage(item.snippet.thumbnails?.default?.url), url: 'https://www.youtube.com/channel/' + id };
}

function subscriberInfo(statistics) {
  if (statistics?.hiddenSubscriberCount === true) return { status: 'hidden', count: null };
  if (statistics?.subscriberCount == null) return { status: 'unavailable', count: null };
  const count = Number(statistics.subscriberCount);
  if (!Number.isSafeInteger(count) || count < 0 || !/^\d+$/.test(String(statistics.subscriberCount))) {
    throw new SourceError('source_response_shape');
  }
  return { status: 'public', count };
}

function sizeBand(count) {
  if (count < 10_000) return '1만 미만';
  if (count < 100_000) return '1만 이상 · 10만 미만';
  if (count < 1_000_000) return '10만 이상 · 100만 미만';
  return '100만 이상';
}

export function createProfileReader({ readKey = getLiveKey, transport = fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  async function load(selector) {
    const key = await readKey();
    if (!key) throw new SourceError('missing_credentials');
    const signal = AbortSignal.timeout(24_000);
    const list = (resource, params) => listYouTubeItems(resource, params, key, transport, signal);
    if (selector.q) {
      const items = await list('search', { ...selector, type: 'channel', maxResults: '5', part: 'snippet',
        fields: 'items(id/channelId,snippet(title,thumbnails/default/url))' });
      if (!items.length) throw new SourceError('channel_not_found');
      const ids = items.map(item => channelSummary(item).id);
      const choices = await list('channels', { id: ids.join(','), part: 'snippet,statistics',
        fields: 'items(id,snippet(title,customUrl,thumbnails/default/url),statistics(hiddenSubscriberCount,subscriberCount))' });
      const channels = new Map(choices.map(item => [item.id, { ...channelSummary(item), subscribers: subscriberInfo(item.statistics) }]));
      if (!channels.size) throw new SourceError('channel_not_found');
      return { kind: 'choices', choices: ids.map(id => channels.get(id)).filter(Boolean) };
    }
    let item;
    try {
      [item] = await list('channels', { ...selector, part: 'snippet,statistics,contentDetails',
        fields: 'items(id,snippet(title,customUrl,thumbnails/default/url),statistics(hiddenSubscriberCount,subscriberCount,videoCount),contentDetails/relatedPlaylists/uploads)' });
    } catch (error) {
      if (error.code === 'source_http_404') throw new SourceError('channel_not_found');
      throw error;
    }
    if (!item) throw new SourceError('channel_not_found');
    const channel = { ...channelSummary(item), subscribers: subscriberInfo(item.statistics) };
    const uploads = item.contentDetails?.relatedPlaylists?.uploads;
    let videos = [];
    if (uploads && String(item.statistics?.videoCount) !== '0') {
      let playlist;
      try {
        playlist = await list('playlistItems', { playlistId: uploads, part: 'contentDetails',
          maxResults: String(sampleLimit), fields: 'items(contentDetails/videoId)' });
      } catch (error) {
        if (error.code !== 'source_http_404') throw error;
        playlist = [];
      }
      const ids = [...new Set(playlist.map(entry => entry?.contentDetails?.videoId).filter(Boolean))];
      if (ids.length) {
        const details = await list('videos', { id: ids.join(','), part: 'snippet,status,contentDetails,player,topicDetails', maxWidth: 640,
          fields: 'items(id,snippet(title,tags,categoryId,channelId,publishedAt),status/privacyStatus,contentDetails/duration,player(embedWidth,embedHeight),topicDetails)' });
        videos = details.filter(video => ids.includes(video.id) && video.status?.privacyStatus === 'public' &&
          video.snippet?.channelId === channel.id && video.snippet.title).map(video => {
          const snippet = video.snippet;
          const category = classifyVideo({ ...snippet, channel: channel.title, topicDetails: video.topicDetails });
          return { id: video.id, title: snippet.title, publishedAt: snippet.publishedAt, category: category.label, categoryId: category.id,
            format: videoFormat({ ...snippet, ...formatMetadata(video) }) };
        });
      }
    }
    return { kind: 'profile', channel, observedAt: new Date(now()).toISOString(), sample: channelSample(videos) };
  }
  return async function readProfile(input) {
    const selector = parseChannelInput(input);
    const key = JSON.stringify(selector);
    const entry = cache.get(key);
    if (entry && entry.until > now()) return entry.result;
    if (!pending.has(key)) {
      const job = load(selector).then(result => {
        if (cache.size >= 128) cache.delete(cache.keys().next().value);
        cache.set(key, { result, until: now() + 60 * 60_000 });
        return result;
      }).finally(() => pending.delete(key));
      pending.set(key, job);
    }
    return pending.get(key);
  };
}

const readChannelProfile = createProfileReader();

export async function findCases({ input, country, format = null, readStats = getChannelStats, readProfile = readChannelProfile, readPrevious }) {
  const profile = await readProfile(input);
  if (profile.kind === 'choices') return profile;
  const { channel } = profile;
  const sample = format ? channelSample(profile.sample.videos.filter(v => v.format?.id === format)) : profile.sample;
  const videos = country.videos.map(v => ({ ...v, format: v.format ?? videoFormat(v) })).filter(v => !format || v.format.id === format);
  const scope = { country: country.code, observedAt: country.observedAt, videoCount: videos.length, ...(format && { format }) };
  const counts = new Map(sample.categories.map(category => [category.id, category.count]));
  const candidates = [];
  for (const video of videos) {
    if (!idPattern.test(video.channelId) || video.channelId === channel.id || !video.videoId) continue;
    const category = classifyVideo(video);
    if (counts.has(category.id)) candidates.push({ video, category });
  }
  const size = channel.subscribers.status === 'public' ? sizeBand(channel.subscribers.count) : null;
  const ids = [...new Set(candidates.map(({ video }) => video.channelId))];
  const stats = size && ids.length ? await readStats(ids) : new Map();
  const comparable = [];
  for (const { video, category } of candidates) {
    const stat = stats.get(video.channelId);
    if (size && (stat?.status !== 'public' || sizeBand(stat.count) !== size)) continue;
    comparable.push({ rank: video.rank, ...(video.chartOrigin && { chartOrigin: video.chartOrigin }),
      videoId: video.videoId, title: video.title, channel: video.channel, format: video.format,
      channelId: video.channelId, category, support: counts.get(category.id), subscribers: stat ?? null,
      views: video.views, observedAt: video.observedAt ?? video.chartOrigin?.observedAt ?? country.observedAt,
      distance: size ? Math.abs(Math.log1p(stat.count) - Math.log1p(channel.subscribers.count)) : 0 });
  }
  comparable.sort((a, b) => b.support - a.support || a.distance - b.distance || a.rank - b.rank);
  const byChannel = new Map();
  for (const { distance, ...match } of comparable) {
    if (!byChannel.has(match.channelId)) byChannel.set(match.channelId, match);
  }
  const matches = [...byChannel.values()].slice(0, caseLimit);
  const day = country.archiveDate || seoulDay(country.observedAt);
  if (readPrevious && day && matches.length) {
    const previous = await readPrevious(country.code, day);
    for (const match of matches) {
      const growth = viewGrowth(match, previous?.get(match.videoId), country.observedAt);
      if (growth) match.growth = growth;
    }
  }
  return { kind: 'cases', channel, sample, scope, profileObservedAt: profile.observedAt, sizeBand: size,
    candidateChannelCount: ids.length, matchCount: byChannel.size, matches };
}
