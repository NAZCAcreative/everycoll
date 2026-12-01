import { SourceError } from './http.mjs';
import { localChannelVideos } from './channel-topics.mjs';
import { topicEvidence } from './regional-topics.mjs';
import { verifiedTopicVideo, verifiedTravelVideo } from './topic-sample.mjs';
import { topicById } from './youtube-topics.mjs';
import { formatMetadata } from './youtube-format.mjs';
import { readYouTubePage } from './youtube-api.mjs';
import { seoulDay } from '../dashboard/archive-date.mjs';

export const chartTarget = 10_000;
export const dailyCallLimit = 1_300;
const videoId = /^[\w-]{11}$/;
const channelId = /^UC[\w-]{22}$/;
const playlistId = /^[\w-]{10,100}$/;
const windowMs = 28 * 86_400_000;
const width = 6;

function recent(date, at) {
  const age = Date.parse(at) - Date.parse(date);
  return age >= 0 && age <= windowMs;
}

function chartVideo(raw, origin, at, day) {
  const s = raw?.snippet, limits = raw?.contentDetails?.regionRestriction;
  if (!videoId.test(raw?.id ?? '') || !channelId.test(s?.channelId ?? '') || !s.title ||
      !/^\d{1,30}$/.test(String(raw.statistics?.viewCount)) || raw.status?.privacyStatus !== 'public' ||
      seoulDay(at) !== day || limits?.blocked?.includes(origin.country) ||
      (limits?.allowed && !limits.allowed.includes(origin.country))) return null;
  return { videoId: raw.id, title: s.title, channelId: s.channelId, channel: s.channelTitle,
    categoryId: s.categoryId, publishedAt: s.publishedAt, thumbnail: s.thumbnails?.medium?.url,
    tags: s.tags ?? [], topicDetails: raw.topicDetails ?? {}, ...formatMetadata(raw),
    views: String(raw.statistics.viewCount), likes: raw.statistics.likeCount, comments: raw.statistics.commentCount,
    observedAt: at, chartOrigin: origin, marketPlayable: true, url: 'https://www.youtube.com/watch?v=' + raw.id };
}

function uploadsProfile(profile, country) {
  const playlist = profile.contentDetails?.relatedPlaylists?.uploads;
  return channelId.test(profile.id ?? '') && profile.snippet?.country === country && playlistId.test(playlist ?? '')
    ? { id: profile.id, playlist, offset: 0 } : null;
}

// Topic editions apply an additional editorial subject test. The country-wide
// edition can reuse an upload when its profile, playlist membership and video
// details independently confirm the same local uploader on the collection day.
export function archivedCountryUploads(rows, day, country = 'KR') {
  const profiles = new Map(), details = new Map(), lists = new Map(), matched = new Map();
  for (const row of rows) {
    if (row.kind !== 'local' || seoulDay(row.fetched_at) !== day) continue;
    if (row.page_key.includes('channels')) {
      for (const item of row.items) {
        const last = profiles.get(item.id);
        if (!last || Date.parse(row.fetched_at) > Date.parse(last.at))
          profiles.set(item.id,{feed:uploadsProfile(item,country),at:row.fetched_at});
      }
    } else if (row.page_key.includes('videos')) {
      for (const item of row.items) {
        const last = details.get(item.id);
        if (!last || Date.parse(row.fetched_at) > Date.parse(last.at)) details.set(item.id,{item,at:row.fetched_at});
      }
    } else {
      const hit = /^local:(travel-uploads|uploads):(UC[\w-]{22})(?::(\d+))?$/.exec(row.page_key);
      if (!hit) continue;
      const key = [row.topic,hit[1],hit[2]].join('/');
      if (!lists.has(key)) lists.set(key,{owner:hit[2],pages:[]});
      lists.get(key).pages.push({number:Number(hit[3]??1),row});
    }
  }
  for (const {owner,pages} of lists.values()) {
    const profile = profiles.get(owner);
    if (!profile?.feed) continue;
    let rank=0, expected=1;
    for (const {number,row} of pages.sort((a,b)=>a.number-b.number)) {
      if (number!==expected++) break;
      for (const entry of row.items) {
        rank++;
        const id=entry.contentDetails?.videoId, detail=details.get(id);
        if (matched.has(id) || !detail || entry.snippet?.videoOwnerChannelId!==owner || entry.status?.privacyStatus!=='public' ||
            !recent(entry.contentDetails.videoPublishedAt,row.fetched_at) || detail.item.snippet?.channelId!==owner ||
            !recent(detail.item.snippet.publishedAt,detail.at)) continue;
        const origin={type:'channelFeed',country,channelCountry:country,rank,playlistId:profile.feed.playlist};
        const video=chartVideo(detail.item,origin,detail.at,day);
        if (video) matched.set(id,{...video,channelCountry:country,channelCountryCheckedAt:profile.at});
      }
    }
  }
  return [...matched.values()].sort((a,b)=>a.videoId.localeCompare(b.videoId,'en'));
}

// Keep the original national collection positions for joins to keyword evidence.
// Extra videos start beyond the 1,000 positions reserved for that source.
export function seedChart(rows, day, country = 'KR') {
  const ordered = rows.filter(r => seoulDay(r.fetched_at) === day).sort((a, b) =>
    a.topic.localeCompare(b.topic) || a.page_key.localeCompare(b.page_key, 'en', { numeric: true }));
  const positions = new Map((ordered.find(r => r.kind === 'positions')?.items ?? []).map(r => [r.id, r]));
  if (!positions.size) throw new SourceError('national_evidence_missing');
  const videos = new Map(), channels = new Set(), profiles = new Map(), local = new Map();
  let nextRank = 1001;
  function add(video, rank) {
    if (!video || videos.has(video.videoId)) return;
    channels.add(video.channelId);
    videos.set(video.videoId, { ...video, rank: rank ?? nextRank++ });
  }
  for (const row of ordered.filter(r => r.kind === 'base')) {
    const category = row.page_key.startsWith('category:') && row.page_key.split(':')[1];
    for (const raw of row.items) {
      const position = positions.get(raw.id);
      if (!position?.origin || (category ? position.origin.type !== 'category' || String(position.origin.categoryId) !== category
        : position.origin.type !== 'country')) continue;
      add(chartVideo(raw, { ...position.origin, country }, row.fetched_at, day), position.rank);
    }
  }
  if (!videos.size) throw new SourceError('national_evidence_missing');
  const genreOffsets = new Map();
  for (const row of ordered) {
    const topic = topicById.get(row.topic);
    if (!topic) continue;
    if (row.kind === 'genre' && topic.genre && topic.genre === row.genre) {
      let rank = genreOffsets.get(topic.id) ?? 0;
      for (const raw of row.items) {
        const origin = { type: 'category', country, categoryId: topic.genre, label: topic.label, rank: ++rank };
        const video = chartVideo(raw, origin, row.fetched_at, day);
        if (video) {
          channels.add(video.channelId);
          if (topicEvidence(topic, video, true)) add(video);
        }
      }
      genreOffsets.set(topic.id, rank);
    }
    if (row.kind === 'local') {
      if (!local.has(topic)) local.set(topic, []);
      local.get(topic).push({ response_key: row.page_key, fetched_at: row.fetched_at, payload: { items: row.items } });
      if (row.page_key.includes('channels')) for (const profile of row.items) {
        const verified = uploadsProfile(profile, country);
        if (verified) profiles.set(verified.id, verified);
      }
    }
  }
  for (const [topic, pages] of local) {
    for (const { video: raw, origin } of localChannelVideos(country, topic, pages)) {
      const video = chartVideo(raw, origin, origin.observedAt, day);
      const verify = topic.id === 'travel' ? verifiedTravelVideo : verifiedTopicVideo;
      if (video && verify(video, { code: country, observedAt: origin.observedAt })) add(video);
    }
  }
  for (const video of archivedCountryUploads(ordered,day,country)) add(video);
  return { videos: [...videos.values()], cursor: { country, day, nextRank, archivedUploads:true,
    channels: [...channels].filter(id => !profiles.has(id)).sort(),
    feeds: [...profiles.values()].sort((a,b) => a.id.localeCompare(b.id)), pending: [] } };
}

export function youtubeChartReader(key) {
  return async (resource, params) => {
    const url = new URL('https://www.googleapis.com/youtube/v3/' + resource);
    url.search = new URLSearchParams(params).toString();
    const { payload, fetched_at } = await readYouTubePage(url, { 'X-Goog-Api-Key': key }, fetch, AbortSignal.timeout(15000));
    if (!Array.isArray(payload?.items)) throw new SourceError('source_response_shape');
    return { ...payload, at: fetched_at };
  };
}

function groupsOf50(list) {
  const groups = [];
  for (let i = 0; i < list.length; i += 50) groups.push(list.slice(i, i + 50));
  return groups;
}

// The caller commits discoveries and the advanced cursor together. Failed batches
// leave their original cursor intact. API calls are reserved before dispatch.
export async function advanceChart(cursor, known, read, reserve) {
  const state = structuredClone(cursor);
  const country = state.country ?? 'KR'; // Older Korean editions resume without a country field.
  const videos = [];
  async function batch(groups, fetchGroup) {
    await reserve(groups.length);
    const results = await Promise.allSettled(groups.map(fetchGroup));
    const failure = results.find(r => r.status === 'rejected');
    if (failure) throw failure.reason;
    return results.map(r => r.value);
  }
  function today(page) {
    if (seoulDay(page.at) !== state.day) throw new SourceError('observation_day_ended');
    return page;
  }
  if (state.pending.length) {
    const groups = groupsOf50(state.pending.splice(0, width * 50));
    const pages = await batch(groups, async group => today(await read('videos', {
      part: 'snippet,statistics,status,contentDetails,player,topicDetails', maxWidth: 640, id: group.map(x => x.id).join(','),
      fields: 'items(id,snippet(title,tags,publishedAt,channelId,channelTitle,categoryId,thumbnails/medium/url),statistics(viewCount,likeCount,commentCount),status/privacyStatus,contentDetails(duration,regionRestriction),player(embedWidth,embedHeight),topicDetails)',
    })));
    for (const [i, page] of pages.entries()) {
      const returned = new Map(page.items.map(v => [v.id, v]));
      for (const candidate of groups[i]) {
        const raw = returned.get(candidate.id);
        if (!raw || raw.snippet?.channelId !== candidate.owner || !recent(raw.snippet.publishedAt, page.at)) continue;
        const origin = { type: 'channelFeed', country, channelCountry: country, rank: candidate.rank, playlistId: candidate.playlist };
        const video = chartVideo(raw, origin, page.at, state.day);
        if (video && !known.has(video.videoId)) videos.push({ ...video, rank: state.nextRank++ });
      }
    }
  } else if (state.channels.length) {
    const groups = groupsOf50(state.channels.splice(0, width * 50));
    const pages = await batch(groups, async group => today(await read('channels', {
      part: 'snippet,contentDetails', id: group.join(','), fields: 'items(id,snippet/country,contentDetails/relatedPlaylists/uploads)',
    })));
    for (const [i, page] of pages.entries()) for (const profile of page.items) {
      if (!groups[i].includes(profile.id)) continue;
      const feed = uploadsProfile(profile, country);
      if (feed) state.feeds.push(feed);
    }
  } else if (state.feeds.length) {
    const feeds = state.feeds.splice(0, width);
    const pages = await batch(feeds, async feed => {
      try {
        return today(await read('playlistItems', { part: 'snippet,contentDetails,status', playlistId: feed.playlist, maxResults: 50,
          fields: 'nextPageToken,items(snippet(videoOwnerChannelId,publishedAt),contentDetails(videoId,videoPublishedAt),status/privacyStatus)',
          ...(feed.token && { pageToken: feed.token }) }));
      } catch (error) {
        if (['source_http_404','playlist_unavailable','invalid_page_token'].includes(error.code)) return null;
        throw error;
      }
    });
    const pending = new Set();
    for (const [i, page] of pages.entries()) {
      if (!page) continue;
      const feed = feeds[i];
      const cutoff = Date.parse(page.at) - windowMs;
      let allOlder = page.items.length > 0;
      for (const item of page.items) {
        feed.offset++;
        const { videoId: id, videoPublishedAt } = item.contentDetails ?? {};
        const addedAt = Date.parse(item.snippet?.publishedAt);
        if (!(Date.parse(videoPublishedAt) < cutoff && addedAt < cutoff)) allOlder = false;
        if (!videoId.test(id ?? '') || item.status?.privacyStatus !== 'public' || item.snippet?.videoOwnerChannelId !== feed.id ||
            !recent(videoPublishedAt, page.at) || known.has(id) || pending.has(id)) continue;
        pending.add(id);
        state.pending.push({ id, owner: feed.id, playlist: feed.playlist, rank: feed.offset });
      }
      const token = page.nextPageToken;
      if (typeof token === 'string' && token && !allOlder && !(feed.tokens ?? []).includes(token)) {
        state.feeds.push({ ...feed, token, tokens: [...(feed.tokens ?? []), token] });
      }
    }
  }
  return { cursor: state, videos };
}
