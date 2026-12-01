import { topicById, topicTarget, videoTopics } from '../worker/youtube-topics.mjs';
import { categoryEvidenceVersion, regionalTopicVideos, subjectCoverage, topicEvidence } from '../worker/regional-topics.mjs';
import { createTopicMarket, presentTopicChart } from './chart.mjs';
import { seoulDay } from './archive-date.mjs';
import { localChannelVideos, referenceChecks } from '../worker/channel-topics.mjs';
import { formatMetadata } from '../worker/youtube-format.mjs';

// The compact SQL index also covers other topic buttons. Verify their counts
// against the same archived observations and public metadata as the selected list.
export async function enrichArchiveTopicIndex(entries, readDetails) {
  const official = Object.values(entries ?? {}).flat().filter(entry => entry[1] === 'category' && entry[2]);
  if (!official.length) return;
  const rows = await readDetails(official.map(([videoId, , fields]) => ({ ...fields, videoId })));
  official.forEach((entry, index) => { entry[2] = rows[index]; });
}

function addMetadata(video, other) {
  if (!other || (video.duration && other.duration && other.duration !== video.duration)) return video;
  const sameTitle = video.title && video.title === other.title;
  return { ...video, duration: video.duration ?? other.duration,
    ...((!video.topicDetails || (video.topicCheckedAt && !other.topicCheckedAt)) && other.topicDetails && sameTitle &&
      { topicDetails: other.topicDetails, topicCheckedAt: other.topicCheckedAt }),
    ...(!(video.embedWidth && video.embedHeight) && other.embedWidth && other.embedHeight && {
      embedWidth: other.embedWidth, embedHeight: other.embedHeight, ...(other.formatCheckedAt && { formatCheckedAt: other.formatCheckedAt }) }) };
}

function regionalSource(code, archiveDate, record) {
  const source = (record?.regionalSources ?? record?.sources)?.get(code);
  // A delayed run can have yesterday's scheduled slot and today's observed date.
  const country = source?.code === code && source.status === 'succeeded' && record.archiveDate === archiveDate &&
    seoulDay(source.observedAt) === archiveDate ? source : null;
  const videos = (country?.videos ?? []).filter(video => video.marketPlayable !== false);
  return { country, videos, byId: new Map(videos.map(video => [video.videoId, video])), expires: record?.expires };
}

function classifyTopicRun(topic, chart, rows, evidenceVersion, regional) {
  const official = new Map(), supplemental = new Map();
  for (const video of rows) {
    const origin = video.chartOrigin;
    if (!video.videoId || !origin || (origin.country && origin.country !== chart.code)) continue;
    if (origin.type === 'category' && topic.genre && (!origin.categoryId || String(origin.categoryId) === topic.genre)) {
      const evidence = topicEvidence(topic, video, true);
      if (evidence && !official.has(video.videoId)) official.set(video.videoId, { ...video,
        chartOrigin: { ...origin, categoryId: topic.genre, country: chart.code, label: topic.label, ...evidence } });
    } else if (origin.type === 'regional' && origin.country === chart.code && origin.basis && evidenceVersion === categoryEvidenceVersion) {
      supplemental.set(video.videoId, video);
    }
  }
  const ordered = new Map([...official].sort((a, b) => a[1].chartOrigin.rank - b[1].chartOrigin.rank));
  for (const [id, video] of supplemental) if (!ordered.has(id)) ordered.set(id, video);
  for (const video of regionalTopicVideos(topic, chart.code, regional.videos)) {
    if (ordered.has(video.videoId)) continue;
    ordered.set(video.videoId, { ...video, observedAt: video.observedAt ?? regional.country.observedAt });
    chart.regionalObservedAt = regional.country.observedAt;
  }
  if (chart.regionalObservedAt) {
    if (!official.size && !supplemental.size) chart.observedAt = chart.regionalObservedAt;
    if (regional.expires < Date.parse(chart.validUntil)) chart.validUntil = new Date(regional.expires).toISOString();
  }
  if (!regional.country) chart.regionalUnavailable = true;
  if (!topic.genre) chart.regionalTopicCoverage = subjectCoverage(topic, regional.videos);
  chart.videos = Array.from(ordered.values(), (video, index) => ({ ...video, rank: index + 1 }));
  return chart;
}

// Older single-topic exports carry compact official rows for the other menu entries.
export function prepareArchiveTopic({ legacyEntries, ...chart }, record) {
  const regional = regionalSource(chart.code, chart.archiveDate, record);
  chart.videos = chart.videos.map(video => addMetadata(video, regional.byId.get(video.videoId)));
  if (!Object.keys(legacyEntries ?? {}).length) return chart;
  const selectedRows = new Map(chart.videos.map(video => [video.videoId, video]));
  const counts = { ...chart.counts }, keywordCounts = { ...chart.keywordCounts };
  for (const [id, entries] of Object.entries(legacyEntries)) {
    const topic = topicById.get(id);
    if (!topic) continue;
    const rows = [];
    for (const [videoId, type, indexed] of entries) {
      if (type !== 'category') continue;
      const source = id === chart.topic ? selectedRows.get(videoId) : indexed;
      if (!source) continue;
      const video = addMetadata(addMetadata(source, indexed), regional.byId.get(videoId));
      rows.push({ ...video, videoId, chartOrigin: { type, ...video.chartOrigin } });
    }
    const classified = classifyTopicRun(topic, { ...chart, topic: id, storedKeywords: null }, rows, null, regional);
    counts[id] = Math.min(topicTarget, classified.videos.length);
    delete keywordCounts[id];
    if (id === chart.topic) chart = classified;
  }
  return { ...chart, counts, keywordCounts };
}

// Reconstruct from the original dated observations for both SQL and disk archives.
export function withArchivedChannels(chart, pages) {
  if (chart.status !== 'succeeded' || !pages?.length) return chart;
  const topic = topicById.get(chart.topic);
  const videos = chart.videos.filter(v => !['channelFeed','channelSearch'].includes(v.chartOrigin?.type));
  const indices = new Map(videos.map((v,index) => [v.videoId,index]));
  for (const {video,origin} of localChannelVideos(chart.code,topic,pages)) {
    if ((indices.has(video.id) && topic.id !== 'travel') || seoulDay(origin.observedAt) !== chart.archiveDate) continue;
    const index = indices.get(video.id) ?? videos.length;
    indices.set(video.id,index);
    const s = video.snippet;
    videos[index] = {rank:index+1,videoId:video.id,title:s.title,channel:s.channelTitle,
      channelId:s.channelId,categoryId:s.categoryId,tags:s.tags ?? [],publishedAt:s.publishedAt,thumbnail:s.thumbnails?.medium?.url,
      ...formatMetadata(video),topicDetails:video.topicDetails,views:video.statistics?.viewCount,likes:video.statistics?.likeCount,
      comments:video.statistics?.commentCount,observedAt:origin.observedAt,chartOrigin:origin};
  }
  return {...chart,videos,channelChecks:referenceChecks(chart.code,topic,pages,new Set(videos.map(v=>v.channelId)))};
}

export async function archiveTopicMarket(data, record, readDetails, readPrevious, scope) {
  const { code, archiveDate, availableDates, scheduledFor, validUntil, topics } = data;
  const regional = regionalSource(code, archiveDate, record);
  const charts = await Promise.all(videoTopics.map(async topic => {
    const run = topics?.[topic.id];
    const chart = { code, topic: topic.id, archiveDate, availableDates, scheduledFor, validUntil, videoTarget: topicTarget,
      status: run?.status ?? 'missing', observedAt: run?.observedAt ?? null, channelChecks:run?.channelChecks,
      ...(run?.channelSearchUnavailable && {channelSearchUnavailable:true,channelSearchError:run.channelSearchError}), videos: [] };
    if (chart.status !== 'succeeded') return chart;
    const observed = (run.videos ?? []).filter(v => !v.observedAt || seoulDay(v.observedAt) === archiveDate);
    const rows = await readDetails(observed.map(v => addMetadata(v, regional.byId.get(v.videoId))));
    const classified = classifyTopicRun(topic, chart, rows, run.evidenceVersion, regional);
    return withArchivedChannels(classified,run.channelPages);
  }));
  return createTopicMarket(scope ? await scope(charts) : charts,readPrevious);
}

export function previousViewIndex(code, day, charts) {
  const result = new Map();
  for (const chart of charts) {
    if (chart?.code !== code || chart.status !== 'succeeded') continue;
    for (const video of chart.videos ?? []) {
      const observedAt = video.observedAt ?? video.chartOrigin?.observedAt ?? chart.observedAt;
      if (!video.videoId || video.views == null || seoulDay(observedAt) !== day ||
        (video.chartOrigin?.country && video.chartOrigin.country !== code)) continue;
      const prior = result.get(video.videoId);
      if (!prior || Date.parse(prior.observedAt) < Date.parse(observedAt)) result.set(video.videoId,{views:video.views,observedAt});
    }
  }
  return result;
}

export function presentArchiveTopic(data, record, format = null) {
  return presentTopicChart(prepareArchiveTopic(data, record), format);
}

export function topicPreview(chart) {
  const { code, topic, archiveDate, availableDates, status, observedAt, scheduledFor, validUntil } = chart;
  const keywords = chart.keywords.slice(0, 3).map(({ rank, term, videoCount, channelCount, bestRank, performance }) =>
    ({ rank, term, videoCount, channelCount, bestRank, performance }));
  const ranks = new Set(keywords.map(keyword => keyword.bestRank));
  const videos = chart.videos.filter(video => ranks.has(video.rank)).map(({ rank, videoId, title, channel, thumbnail, format, chartOrigin, operatorLabel }) =>
    ({ rank, videoId, title, channel, thumbnail, format, operatorLabel, categoryBasis: chartOrigin?.basis, topicCheckedAt: chartOrigin?.topicCheckedAt }));
  const verifiedPreview = (chart.verifiedVideos ?? []).slice(0,3).map(({videoId,title,channel,thumbnail,format,views,chartOrigin,operatorLabel}) =>
    ({videoId,title,channel,thumbnail,format,views,operatorLabel,categoryBasis:chartOrigin?.basis,topicCheckedAt:chartOrigin?.topicCheckedAt}));
  return { code, topic, archiveDate, availableDates, status, observedAt, scheduledFor, validUntil, categoryEvidenceVersion,
    archiveKind:chart.archiveKind, sample:chart.sample, channelSearchUnavailable:chart.channelSearchUnavailable, videoCount: chart.videos.length,
    verifiedCount:chart.verifiedVideos?.length,verifiedPreview,keywordCount: chart.keywords.length, keywords, videos };
}
