import { configuration } from '../worker/config.mjs';
import { SourceError } from '../worker/http.mjs';
import { fetchSnapshot } from '../worker/sources.mjs';
import { topicBatch, topicJob, topicTarget, videoTopics } from '../worker/youtube-topics.mjs';
import { formatMetadata } from '../worker/youtube-format.mjs';
import { subjectCoverage } from '../worker/regional-topics.mjs';
import { createTopicMarket } from './chart.mjs';
import { readYouTubePage } from '../worker/youtube-api.mjs';
import { seoulDay } from './archive-date.mjs';
import { createRegistrationReader, readRegistrationBatch } from '../worker/channel-country.mjs';
export { readYouTubePage, listYouTubeItems } from '../worker/youtube-api.mjs';

const thumbnailSizes = ['maxres', 'standard', 'high', 'medium', 'default'];


export async function fetchLiveCountry(code, { env = process.env, transport = fetch, request } = {}) {
  if (typeof code !== 'string' || !/^[A-Z]{2}$/.test(code)) throw new SourceError('invalid_country');
  const key = env.YOUTUBE_API_KEY?.trim();
  if (!key) throw new SourceError('missing_credentials');

  const [job] = configuration({
    EVERYCOLL_PLATFORMS: 'youtube',
    EVERYCOLL_COUNTRIES: code,
    EVERYCOLL_LIMIT: '1000',
  }, { includeCategoryCharts: false }).jobs;
  const deadline = AbortSignal.timeout(75_000);
  const read = request ?? ((url, headers) => readYouTubePage(url, headers, transport, deadline));
  const registrations = createRegistrationReader(ids=>readRegistrationBatch(ids,key,read));
  const snapshot = await fetchSnapshot(job, { YOUTUBE_API_KEY: key },read,undefined,{registrations});
  return snapshotCountry(code, snapshot, job.limit);
}

function snapshotCountry(code, snapshot, target) {
  const channels = new Map(snapshot.items.filter(item => item.kind === 'profile')
    .map(item => [item.external_id, item.title]));
  const videos = snapshot.items.filter(item => item.kind === 'video').map(item => {
    const stats = new Map(item.metrics.map(({ metric_name, value }) => {
      const number = Number(value);
      return [metric_name, Number.isSafeInteger(number) ? number : value];
    }));
    const thumbnails = item.attributes.thumbnails;
    const thumbnail = thumbnailSizes.map(size => thumbnails?.[size]?.url).find(Boolean);
    return {
      rank: item.position, ...formatMetadata(item.attributes),
      ...(item.attributes.chartOrigin && { chartOrigin: item.attributes.chartOrigin }),
      ...((item.attributes.statisticsObservedAt || item.attributes.chartOrigin?.observedAt) &&
        {observedAt:item.attributes.statisticsObservedAt ?? item.attributes.chartOrigin.observedAt}),
      videoId: item.external_id,
      title: item.title,
      url: item.permalink,
      publishedAt: item.source_published_at ?? null,
      channel: channels.get(item.author_external_id) ?? null,
      channelId: item.author_external_id ?? null,
      channelCountry:item.attributes.channelCountry, channelCountryCheckedAt:item.attributes.channelCountryCheckedAt,
      categoryId: item.source_category ?? null,
      ...(item.attributes.topicDetails && { topicDetails: item.attributes.topicDetails }),
      tags: Array.isArray(item.attributes.tags) ? item.attributes.tags : [],
      thumbnail: thumbnail ?? null,
      views: stats.get('statistics.viewCount') ?? null,
      likes: stats.get('statistics.likeCount') ?? null,
      comments: stats.get('statistics.commentCount') ?? null,
    };
  });
  return { code, status: 'succeeded', countryBasis:'channelRegistration', observedAt: snapshot.observedAt, videoTarget: target, videos };
}

export function createLiveTopicReader(readKey, now = Date.now, transport = fetch, archive, onSaved, readPrevious) {
  const markets = new Map();
  const dayPages = new Map();
  let searchRetryAt = 0;
  async function loadMarket(code) {
    const credential = await readKey();
    if (!credential) throw new SourceError('missing_credentials');
    const batch = topicBatch(), deadline = AbortSignal.timeout(90_000);
    const day = seoulDay(new Date(now()).toISOString());
    let saved = dayPages.get(code);
    if (saved?.day !== day) {
      const prior = await archive?.read(code,day);
      saved = {day,pages:new Map(Object.entries(prior?.channelPages ?? {}))};
      dayPages.set(code,saved);
    }
    batch.channelPages = saved.pages;
    batch.searchQuotaReached = now() < searchRetryAt;
    const read = async (url, headers) => {
      try { return await readYouTubePage(url, headers, transport, deadline); }
      catch (error) {
        if (error.code === 'source_quota' && url.pathname.endsWith('/search')) searchRetryAt = now() + 15 * 60_000;
        throw error;
      }
    };
    const registrations = createRegistrationReader(ids=>readRegistrationBatch(ids,credential,read));
    async function collect(topic) {
      const job = topicJob(code, topic);
      const snapshot = await fetchSnapshot(job, { YOUTUBE_API_KEY: credential }, read, batch, { fullTopicPool:true,registrations });
      const regional = !topic.genre && await batch.regions.get(code);
      return { ...snapshotCountry(code, snapshot, job.limit), topic: topic.id,
        ...(snapshot.channelChecks && {channelChecks:snapshot.channelChecks}),
        ...(snapshot.channelSearchUnavailable && {channelSearchUnavailable:true,channelSearchError:snapshot.channelSearchError}),
        ...(regional && { regionalTopicCoverage: subjectCoverage(topic, regional.rows) }) };
    }
    // Resolve the national source once, including country-wide quota or access failures.
    const regionalTopics = videoTopics.filter(topic => !topic.genre);
    const charts = [await collect(regionalTopics[0])];
    charts.push(...await Promise.all(regionalTopics.slice(1).map(collect)));
    const genres = videoTopics.filter(topic => topic.genre);
    async function collectGenre(topic) {
      try { return await collect(topic); }
      catch (error) {
        if (!['source_response_shape','source_pagination','source_invalid_json'].includes(error.code) &&
          !/^source_http_5\d\d$/.test(error.code)) throw error;
        return { code, topic: topic.id, videoTarget: topicTarget, status: 'failed', videos: [] };
      }
    }
    for (let i = 0; i < genres.length; i += 3) {
      charts.push(...await Promise.all(genres.slice(i, i + 3).map(collectGenre)));
    }
    if (archive && await archive.save(code,charts,batch.channelPages)) onSaved?.(code);
    return { read: createTopicMarket(charts,readPrevious), complete: charts.every(chart => chart.status === 'succeeded') };
  }
  return async (code, topic, format = null, order = 'default') => {
    let entry = markets.get(code);
    if (!entry || now() >= entry.expires) {
      entry = { expires: Infinity };
      entry.load = loadMarket(code).then(({ read, complete }) => {
        entry.expires = now() + (complete ? 15 * 60_000 : 15_000);
        return read;
      });
      markets.set(code, entry);
    }
    try { return (await entry.load)(topic.id, format, order); }
    catch (error) { if (markets.get(code) === entry) markets.delete(code); throw error; }
  };
}
