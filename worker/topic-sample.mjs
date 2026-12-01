import { travelChannels, travelOperators } from './travel-channels.mjs';
import { videoFormat } from './youtube-format.mjs';
import { travelContentEvidence, travelContentVersion } from './travel-relevance.mjs';

export const sampleSize = 20;
export const sampleVersion = 1;
export const travelMarkets = Object.keys(travelChannels);
const month = 28 * 86_400_000;
const localDay = timestamp => Math.floor((Date.parse(timestamp) + 9 * 3_600_000) / 86_400_000);

export function verifiedTopicVideo(video, chart) {
  const origin = video.chartOrigin;
  if (!/^[\w-]{11}$/.test(video.videoId ?? '') || !/^UC[\w-]{22}$/.test(video.channelId ?? '') ||
      !/^\d+$/.test(String(video.views)) || origin?.country !== chart.code || !origin.basis ||
      localDay(video.observedAt ?? origin.observedAt ?? chart.observedAt) !== localDay(chart.observedAt)) return false;
  return ['category','regional'].includes(origin.type) ||
    (['channelSearch','channelFeed'].includes(origin.type) && origin.channelCountry === chart.code);
}

function localTravelCandidate(video, chart) {
  const age = Date.parse(video.observedAt ?? chart.observedAt) - Date.parse(video.publishedAt);
  return verifiedTopicVideo(video,chart) && video.chartOrigin.channelCountry === chart.code && age >= 0 && age <= month;
}

function contentEvidence(video) {
  const origin = video.chartOrigin;
  return Object.hasOwn(origin,'travelContent') ? origin.travelContent : travelContentEvidence(video);
}

export function verifiedTravelVideo(video, chart) {
  return localTravelCandidate(video,chart) && Boolean(contentEvidence(video));
}

// Input is already ordered by the source, cumulative views or measured growth.
// Keep that ordering when checking the first 20 or selecting each channel's representative.
export function generalEdition(chart, ranked, {includeVerified = false} = {}) {
  const creators = chart.topic === 'travel';
  const focus = travelMarkets.includes(chart.code);
  const seenVideos = new Set(), heldVideos = new Set(), channels = new Map(), representatives = [];
  const verified = includeVerified ? [] : null;
  const general = ranked.filter(v => (v.format ?? videoFormat(v)).id === 'video');
  for (const v of general) {
    if (!(creators ? localTravelCandidate(v,chart) : verifiedTopicVideo(v,chart)) || seenVideos.has(v.videoId)) continue;
    const content = creators && contentEvidence(v);
    if (creators && !content) { heldVideos.add(v.videoId); continue; }
    heldVideos.delete(v.videoId);
    seenVideos.add(v.videoId);
    const entry = creators ? {...v, chartOrigin:{...v.chartOrigin,travelContent:content},
      ...(travelOperators.has(v.channelId) && {operatorLabel:travelOperators.get(v.channelId)})} : v;
    if (verified && chart.status === 'succeeded' && (!creators || focus)) verified.push(entry);
    if (creators && channels.has(v.channelId)) continue;
    channels.set(v.channelId,(channels.get(v.channelId) ?? 0) + 1);
    representatives.push(entry);
  }
  const top = creators ? representatives.slice(0,sampleSize) : general.slice(0,sampleSize);
  const frequencies = new Map();
  for (const v of top) frequencies.set(v.channelId,(frequencies.get(v.channelId) ?? 0)+1);
  const largest = Math.max(0,...frequencies.values());
  const complete = chart.status === 'succeeded' && !chart.regionalUnavailable && !chart.channelSearchUnavailable;
  const qualified = top.length === sampleSize && new Set(top.map(v=>v.videoId)).size === sampleSize &&
    top.every(v=>verifiedTopicVideo(v,chart)) && frequencies.size >= 10 && largest <= 5;
  const state = creators && !focus ? 'outside_focus' : !complete ? 'partial' : qualified ? 'qualified' : 'insufficient';
  const sample = {version:sampleVersion,kind:creators?'channels':'videos',state,eligibleVideos:seenVideos.size,
    eligibleChannels:channels.size,topVideos:top.length,topChannels:frequencies.size,largestChannel:largest,target:sampleSize,
    ...(creators && {contentReviewVersion:travelContentVersion,contentHeldVideos:heldVideos.size})};
  // Partial creator coverage can be inspected with its actual count and an explicit status.
  const visible = (creators ? focus : qualified && complete) && chart.status === 'succeeded' ? top : [];
  const videos = visible.map((v,i) => ({...v,rank:i+1}));
  return {videos,sample,...(verified && {verifiedVideos:verified})};
}
