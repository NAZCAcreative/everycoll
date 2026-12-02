import { topicJob, videoTopics } from './youtube-topics.mjs';
import { categoryChartScope, regionalChartParams } from './youtube-chart.mjs';
export { categoryChartScope };

const sourceNames = ['x', 'tiktok', 'youtube', 'threads'];
const woeids = { KR: '23424868', US: '23424977', JP: '23424856' };

function list(value) {
  return [...new Set((value ?? '').split(',').map(part => part.trim()).filter(Boolean))];
}

export function scheduleSlot(now, time = '09:00') {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('EVERYCOLL_TIME_KST requires HH:MM');
  const kstDate = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10);
  const today = Date.parse(kstDate + 'T' + time + ':00+09:00');
  return new Date(today > now.getTime() ? today - 86400000 : today);
}

export function configuration(env, { includeCategoryCharts = true, includeTopicCharts = includeCategoryCharts } = {}) {
  const platforms = list(env.EVERYCOLL_PLATFORMS ?? sourceNames.join(','));
  const countries = list((env.EVERYCOLL_COUNTRIES ?? 'KR,TH,VN,US,PH,JP,LK,RU,IN,ID').toUpperCase());
  if (!platforms.length || platforms.some(value => !sourceNames.includes(value))) throw new Error('Invalid EVERYCOLL_PLATFORMS');
  if (!countries.length || countries.some(value => !/^[A-Z]{2}$/.test(value))) throw new Error('Invalid EVERYCOLL_COUNTRIES');
  const time = env.EVERYCOLL_TIME_KST || '09:00';
  scheduleSlot(new Date(), time);
  const limit = Number(env.EVERYCOLL_LIMIT || 10);
  const onlyYouTube = platforms.length === 1 && platforms[0] === 'youtube';
  const maxLimit = onlyYouTube ? 1000 : 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > maxLimit) throw new Error('EVERYCOLL_LIMIT must be 1-' + maxLimit);
  const youtubeLimit = Number(env.EVERYCOLL_YOUTUBE_LIMIT || env.EVERYCOLL_LIMIT || 1000);
  if (platforms.includes('youtube') && (!Number.isInteger(youtubeLimit) || youtubeLimit < 1 || youtubeLimit > 1000)) {
    throw new Error('EVERYCOLL_YOUTUBE_LIMIT must be 1-1000');
  }
  const retentionDays = Number(env.EVERYCOLL_RETENTION_DAYS || 7);
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) throw new Error('EVERYCOLL_RETENTION_DAYS requires a positive number of days');
  const regionIds = { ...woeids };
  for (const entry of list(env.X_COUNTRY_WOEIDS)) {
    const match = /^([A-Z]{2})=(\d+)$/.exec(entry);
    if (!match) throw new Error('X_COUNTRY_WOEIDS requires CC=WOEID');
    regionIds[match[1]] = match[2];
  }
  const jobs = [];
  function add(platform, source, version, country, window, key, requires, params, unsupported = false, access = 'public') {
    jobs.push({ platform, source, version, country, window, key, requires, params, unsupported, access,
      limit: platform === 'youtube' ? youtubeLimit : limit });
  }
  for (const country of countries) {
    if (platforms.includes('x')) {
      add('x', 'trends_by_woeid', 'v2', country, 'snapshot', 'chart', ['X_BEARER_TOKEN'],
        { ...(regionIds[country] ? { woeid: regionIds[country] } : {}), max_trends: limit });
    }
    if (platforms.includes('tiktok')) {
      add('tiktok', 'discovery_trending_list', 'v1.3', country, '7d', 'chart',
        ['TIKTOK_ADVERTISER_ID', 'TIKTOK_ACCESS_TOKEN'],
        { country_code: country, date_range: '7DAY', discovery_type: 'HASHTAG', category_name: 'ALL' });
    }
    if (platforms.includes('youtube')) {
      const chartScope = includeCategoryCharts && youtubeLimit === 1000 ? categoryChartScope
        : youtubeLimit > 50 ? 'chart:top' + youtubeLimit : 'chart';
      add('youtube', 'most_popular', 'v3', country, 'snapshot', chartScope, ['YOUTUBE_API_KEY'],
        chartScope === categoryChartScope ? regionalChartParams(country) :
          { regionCode: country, chart: 'mostPopular', maxResults: Math.min(youtubeLimit, 50), maxWidth: 640, part: 'snippet,contentDetails,statistics,status,player,topicDetails' });
    }
    if (platforms.includes('threads')) {
      add('threads', 'trending_topics', 'v1.0', country, 'snapshot', 'chart', ['THREADS_APP_TOKEN'],
        { country_code: country }, !['US', 'JP'].includes(country));
    }
  }
  if (platforms.includes('threads')) {
    for (const q of list(env.THREADS_KEYWORDS)) {
      add('threads', 'keyword_search', 'v1.0', null, 'snapshot', q, ['THREADS_USER_TOKEN'],
        { q, search_type: 'TOP', limit });
    }
    for (const id of list(env.THREADS_OWN_POST_IDS)) {
      if (!/^\d+$/.test(id)) throw new Error('THREADS_OWN_POST_IDS requires numeric media IDs');
      add('threads', 'post_insights', 'v1.0', null, 'lifetime', id,
        ['THREADS_USER_TOKEN'], { media_id: id }, false, 'owner');
    }
  }
  const displaySources = list(env.EVERYCOLL_DISPLAY_SOURCES ?? 'most_popular');
  if (platforms.includes('youtube') && includeTopicCharts && youtubeLimit === 1000) {
    for (const country of countries) for (const topic of videoTopics) jobs.push(topicJob(country, topic));
  }
  const chartSources = ['trends_by_woeid', 'discovery_trending_list', 'most_popular', 'category_top', 'trending_topics'];
  if (displaySources.some(value => !chartSources.includes(value))) throw new Error('Invalid EVERYCOLL_DISPLAY_SOURCES');
  return { jobs, time, retentionDays, displaySources };
}

export function missingKeys(job, env) {
  return job.unsupported ? [] : job.requires.filter(name => !env[name]?.trim());
}
