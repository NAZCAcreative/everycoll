import { categories, classifyVideo } from './categories.mjs';
import { extractKeywords, summarizeCategoryKeywords } from './keywords.mjs';
import { keywordMethod, matchChartKeywords } from './recommendations.mjs';
import population from './population.json' with { type: 'json' };
import gdp from './gdp.json' with { type: 'json' };
import { topicTarget, videoTopics } from '../worker/youtube-topics.mjs';
import { collectTopicKeywords, presentStoredKeyword } from './collected-keywords.mjs';
import { scoreKeyword } from './keyword-score.mjs';
import { videoFormat } from '../worker/youtube-format.mjs';
import { hasChannelSearch } from '../worker/channel-topics.mjs';
import { compareViews, viewGrowth } from '../worker/topic-performance.mjs';
import { seoulDay } from './archive-date.mjs';
import { generalEdition, sampleSize, verifiedTopicVideo, verifiedTravelVideo } from '../worker/topic-sample.mjs';

const regionNames = new Intl.DisplayNames('ko', { type: 'region' });

export function compareCountryOrder(a, b) {
  if (a.code === b.code) return 0;
  if (a.code === 'KR') return -1;
  if (b.code === 'KR') return 1;
  return (gdp.countries[b.code] ?? -1) - (gdp.countries[a.code] ?? -1) || a.code.localeCompare(b.code);
}

export const catalog = {
  categories,
  videoTopics: videoTopics.map(({ id, label }) => ({ id, label })),
  keywordMethod,
  populationSource: population.source,
  countryOrderSource: gdp.source,
  countries: Object.entries(population.countries).map(([code, value]) => ({
    code, name: code === 'KR' ? '한국' : regionNames.of(code), population: value,
  })).sort(compareCountryOrder),
};

export function enrichVideo(video) {
  return { ...video, format: video.format ?? videoFormat(video), keywords: extractKeywords(video), category: classifyVideo(video) };
}

// Keywords are drawn from the first 1,000 collected positions, so a keyword list
// reads words only from those videos. The others keep what filters and counts use.
export function enrichForKeywords(video) {
  return video.rank <= 1000 ? enrichVideo(video) :
    { ...video, format: video.format ?? videoFormat(video), keywords: [], category: classifyVideo(video) };
}

export function rankCountryChart(country) {
  const unique = new Map();
  for (const video of country.videos) {
    const key = video.videoId || video.rank;
    const first = unique.get(key);
    if (!first || video.rank < first.rank) unique.set(key, video);
  }
  const formatCounts = { all: unique.size, video: 0, shorts: 0, unknown: 0 };
  const ordered = [...unique.values()].sort((a, b) => compareViews(a.views, b.views) || a.rank - b.rank);
  const videos = ordered.map((video, index) => {
    const format = video.format ?? videoFormat(video);
    // Stored keyword evidence still joins on the original collection position in rank.
    return { ...video, format, overallRank: index + 1, formatRank: ++formatCounts[format.id] };
  });
  return { ...country, videos, formatCounts };
}

export function presentCountry(source) {
  const country = rankCountryChart(source);
  return presentEnrichedCountry(country, country.videos.map(enrichVideo));
}

function countFormats(videos) {
  const counts = { all: videos.length, shorts: 0, video: 0, unknown: 0 };
  for (const video of videos) counts[video.format.id]++;
  return counts;
}

function topicCandidates({ storedKeywords, videos: source, ...chart }, previous) {
  let all = source.map(video => ({ ...video, format: video.format ?? videoFormat(video) }));
  if (chart.countryBasis === 'channelRegistration') {
    all.forEach((v,i)=>{v.rank=i+1;});
    storedKeywords=null;
  }
  chart.ranking = (hasChannelSearch(chart.code,{id:chart.topic}) || all.some(v=>v.chartOrigin?.channelCountry === chart.code)) &&
    all.some(v => v.views != null) ? 'views' : 'source';
  if (chart.ranking === 'views') all.sort((a,b) => compareViews(a.views,b.views));
  let general = generalEdition(chart,all,{includeVerified:true});
  if (previous) {
    chart.ranking = 'growth';
    const rising = [];
    chart.comparedByFormat = {shorts:0,video:0,unknown:0};
    for (const video of all) {
      const growth = viewGrowth(video,previous.get(video.videoId),chart.observedAt);
      if (video.format.id === 'video' && !(chart.topic === 'travel' ? verifiedTravelVideo(video,chart) : verifiedTopicVideo(video,chart))) continue;
      if (growth) chart.comparedByFormat[video.format.id]++;
      if (growth?.perDay != null) rising.push({...video,growth});
    }
    all = rising.sort((a,b) => compareViews(a.growth.perDay,b.growth.perDay) || compareViews(a.views,b.views));
    const positives = all.filter(v=>v.format.id === 'video');
    const measured = generalEdition(chart,positives,{includeVerified:true});
    const videos = chart.topic === 'travel' ? measured.videos :
      general.sample.state==='qualified' ? positives.slice(0,sampleSize).map((v,i)=>({...v,rank:i+1})) : [];
    general = {sample:general.sample,videos,verifiedVideos:measured.verifiedVideos};
  }
  if (chart.ranking !== 'source') {
    all.forEach((video,i) => { video.rank = i+1; });
    storedKeywords = null;
  }
  const formatCounts = countFormats(all);
  for (const key of Object.keys(formatCounts)) formatCounts[key] = Math.min(topicTarget, formatCounts[key]);
  formatCounts.video = general.videos.length;
  return { chart: { ...chart, formatCounts, unfilteredVideoCount: all.length }, all, general, storedKeywords };
}

function selectTopicList({ all, general, storedKeywords }, format) {
  if (format === 'video') return {...general,keywords:general.sample.state === 'qualified' ? collectTopicKeywords(general.videos) : []};
  const videos = format ? all.filter(video => video.format.id === format).slice(0, topicTarget)
    .map((video, index) => ({ ...video, rank: index + 1 })) : all.slice(0, topicTarget);
  const keywords = !format && Array.isArray(storedKeywords) ? storedKeywords.map(presentStoredKeyword) : collectTopicKeywords(videos);
  return { videos, keywords };
}

function presentTopicList(chart, format, { videos, keywords, sample, verifiedVideos }, counts, keywordCounts, verifiedCounts) {
  if (chart.observedAt) {
    const byRank = new Map(videos.map(video => [video.rank, video]));
    for (const keyword of keywords) {
      if (keyword.performance) continue;
      const evidence = keyword.videoRanks.map(rank => byRank.get(rank)).filter(Boolean);
      const { score, sampleSize, components: [views, daily, engagement] } = scoreKeyword(keyword.term, evidence, chart.observedAt);
      keyword.performance = { score, sampleSize, medianViews: views.median, medianDailyViews: daily.median,
        medianEngagement: engagement.median, dailyCount: daily.count, engagementCount: engagement.count };
    }
  }
  // The full collection has no publication threshold. It uses the same per-video
  // evidence as the edition and keeps the measured order in a growth view.
  if (verifiedVideos && chart.ranking !== 'growth') verifiedVideos.sort((a,b) => compareViews(a.views,b.views));
  return { ...chart, format, videoTarget:sample ? sampleSize : topicTarget, ...(sample && {sample}), ...(chart.comparedByFormat && {comparedVideos:format ? chart.comparedByFormat[format] :
    Object.values(chart.comparedByFormat).reduce((sum,n)=>sum+n,0)}),
    ...(verifiedVideos && {verifiedVideos:verifiedVideos.map(({tags,topicDetails,...v},i)=>({...v,rank:i+1})),
      verifiedCounts:verifiedCounts ?? (chart.status==='succeeded' ? {[chart.topic]:verifiedVideos.length} : {})}),
    videos: videos.map(({ tags, topicDetails, ...video }) => video), keywords,
    counts, keywordCounts };
}

// All buttons and keyword evidence come from one country's lists for the same format.
function marketLists(charts, previous) {
  const topics = charts.map(chart => topicCandidates(chart, previous));
  const formats = new Map();
  return (id, format = null) => {
    if (!formats.has(format)) {
      const counts = {}, keywordCounts = {}, verifiedCounts = {}, lists = new Map();
      for (const pool of topics) {
        const { chart } = pool;
        const list = selectTopicList(pool, format);
        if (list.verifiedVideos && chart.status === 'succeeded') verifiedCounts[chart.topic] = list.verifiedVideos.length;
        if (chart.status === 'succeeded' && (list.videos.length || (!chart.regionalUnavailable && !chart.channelSearchUnavailable))) {
          counts[chart.topic] = list.videos.length;
          keywordCounts[chart.topic] = list.keywords.length;
        }
        lists.set(chart.topic, { chart, list });
      }
      formats.set(format, { counts, keywordCounts, verifiedCounts, lists });
    }
    const { counts, keywordCounts, verifiedCounts, lists } = formats.get(format);
    const entry = lists.get(id);
    return entry.view ??= presentTopicList(entry.chart, format, entry.list, counts, keywordCounts, verifiedCounts);
  };
}

export function createTopicMarket(charts, readPrevious) {
  const standard = marketLists(charts);
  let rising;
  return (id, format = null, order = 'default') => {
    if (order !== 'growth') return standard(id,format);
    const observed = charts.find(chart => chart.status === 'succeeded' && chart.observedAt);
    const day = observed?.archiveDate ?? seoulDay(observed?.observedAt);
    rising ??= Promise.resolve(day && readPrevious ? readPrevious(observed.code, day) : new Map())
      .then(prior => marketLists(charts,prior)).catch(error => { rising = undefined; throw error; });
    return rising.then(read => read(id,format));
  };
}

export function presentTopicChart(chart, format = null) {
  const pool = topicCandidates(chart);
  const list = selectTopicList(pool, format);
  return presentTopicList(pool.chart, format, list,
    { ...(!format && chart.counts), ...(chart.status === 'succeeded' && { [chart.topic]: list.videos.length }) },
    { ...(!format && chart.keywordCounts), ...(chart.status === 'succeeded' && { [chart.topic]: list.keywords.length }) });
}

// The keyword lists show only the videos their keywords cite, a small part of a
// 10,000-video chart. The counts the page states travel with them.
export function keywordView({ categoryKeywords, ...country }) {
  const cited = new Set([...(country.keywordRankings ?? []), ...(country.collectedKeywords ?? [])]
    .flatMap(item => item.videoRanks ?? []));
  return { ...country, keywordOnly: true, videoCount: country.videos.length,
    keywordVideoCount: country.videos.filter(video => video.rank <= 1000).length,
    videos: country.videos.filter(video => cited.has(video.rank)) };
}

export function presentKeywordCountry(source) {
  const country = rankCountryChart(source);
  return keywordView(presentEnrichedCountry(country, country.videos.map(enrichForKeywords)));
}

export function presentEnrichedCountry({ storedKeywords, ...country }, enriched, matches = matchChartKeywords(enriched)) {
  const keywordRankings = matches.recommendations();
  const videos = enriched.map(({ tags, topicDetails, ...fields }) => fields);
  return { ...country, population: population.countries[country.code] ?? null,
    videos, keywordRankings, categoryKeywords: summarizeCategoryKeywords(videos) };
}
