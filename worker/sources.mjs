import { requestJson, SourceError, storedPayload } from './http.mjs';
import { categoryChartScope, readVideoCharts, regionalChartParams } from './youtube-chart.mjs';
import { readTopicVideos, topicBatch, topicById, topicSource } from './youtube-topics.mjs';
import { channelTopicSource, localChannelVideos, referenceChecks } from './channel-topics.mjs';
import { compareViews } from './topic-performance.mjs';
import { formatMetadata, videoFormat } from './youtube-format.mjs';
import { classifyVideo } from '../dashboard/categories.mjs';
import { generalEdition } from './topic-sample.mjs';
import { registeredCountry } from './channel-country.mjs';

function array(value) {
  if (!Array.isArray(value)) throw new SourceError('source_response_shape');
  return value;
}

function requiredText(value) {
  if (typeof value !== 'string' || !value.trim()) throw new SourceError('source_missing_identifier');
  return value;
}

function metric(item, name, value, unit, scope = 'object_total', period = 'lifetime') {
  if (value == null) return;
  if (!/^\d+$/.test(String(value))) throw new SourceError('source_invalid_metric');
  item.metrics.push({ item_key: item.item_key, metric_name: name, value: String(value), unit, metric_scope: scope, period });
}

function item(kind, id, fields = {}) {
  return { item_key: kind + ':' + requiredText(id), kind, external_id: id, metrics: [], ...fields };
}

function ordered(index) {
  return { position: index + 1, position_basis: 'response_order' };
}

function threadPost(post) {
  return item('post', post.id, {
    author_external_id: post.owner?.id ?? null, author_handle: post.username,
    body_text: post.text, permalink: post.permalink, source_published_at: post.timestamp,
    media_type: post.media_type, attributes: { topic_tag: post.topic_tag, is_quote_post: post.is_quote_post },
  });
}

export async function fetchSnapshot(job, env, request = requestJson, batch = topicBatch(), { fullTopicPool = false, registrations } = {}) {
  const responses = [];
  const items = new Map();
  const links = [];
  const explanations = [];
  let channelSearchError;
  let channelChecks;
  let topicSample;
  function add(entry) {
    items.set(entry.item_key, entry);
    return entry;
  }
  function relate(from, relation, to) {
    links.push({ from_key: from.item_key, relation, to_key: to.item_key });
  }
  async function read(responseKey, base, path, params = {}, headers = {}, pages = responses) {
    const url = new URL(path, base);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    const reply = await request(url, headers);
    const payload = storedPayload(reply.payload);
    if (!payload || typeof payload !== 'object' || payload.error || payload.errors?.length) {
      throw new SourceError('source_api_error');
    }
    pages.push({ response_key: responseKey, endpoint: path, fetched_at: reply.fetched_at,
      http_status: reply.http_status, payload });
    return payload;
  }
  const threads = (key, path, params, token) =>
    read(key, 'https://graph.threads.com', '/v1.0' + path, { ...params, access_token: token });

  switch (job.source) {
    case 'trends_by_woeid': {
      let { woeid, max_trends } = job.params;
      const auth = { Authorization: 'Bearer ' + env.X_BEARER_TOKEN };
      if (!woeid) {
        const locations = await read('locations', 'https://api.x.com', '/2/trends/locations', {}, auth);
        const country = array(locations.data).find(place =>
          place.country_code === job.country && place.place_type === 'country');
        if (!country) throw new SourceError('unsupported_market');
        woeid = country.woeid;
        if (!/^\d+$/.test(String(woeid))) throw new SourceError('source_missing_identifier');
      }
      const data = await read('chart', 'https://api.x.com', '/2/trends/by/woeid/' + woeid,
        { max_trends }, auth);
      const region = data.meta?.location;
      if (region?.country_code && region.country_code !== job.country) throw new SourceError('source_region_mismatch');
      array(data.data).slice(0, job.limit).forEach((trend, index) => {
        const name = requiredText(trend.trend_name);
        const topic = add(item('topic', name, { external_id: null, title: name, ...ordered(index) }));
        metric(topic, 'tweet_count', trend.tweet_count, 'posts', 'source_reported', '24h');
      });
      break;
    }
    case 'discovery_trending_list': {
      const data = await read('chart', 'https://business-api.tiktok.com', '/open_api/v1.3/discovery/trending_list/',
        { ...job.params, advertiser_id: env.TIKTOK_ADVERTISER_ID }, { 'Access-Token': env.TIKTOK_ACCESS_TOKEN });
      if (String(data.code) !== '0') throw new SourceError('tiktok_api_' + (/^\d+$/.test(data.code) ? data.code : 'error'));
      const filter = data.data?.filter_info;
      if ((filter?.country_code && filter.country_code !== job.country) ||
          (filter?.date_range && filter.date_range !== job.params.date_range)) throw new SourceError('source_filter_mismatch');
      const tags = array(data.data?.list).slice(0, job.limit);
      // Positions are unique per run. Mixing provider ranks with response order,
      // or accepting a repeated provider rank, would collide and lose the chart.
      const providerRanks = tags.map(tag => tag.rank_position == null ? null : Number(tag.rank_position));
      const ranked = providerRanks.every(rank => rank !== null) && new Set(providerRanks).size === providerRanks.length;
      tags.forEach((tag, index) => {
        const name = requiredText(tag.hashtag_name);
        const rank = ranked ? providerRanks[index] : null;
        if (providerRanks[index] !== null && (!Number.isSafeInteger(providerRanks[index]) || providerRanks[index] < 1)) throw new SourceError('source_invalid_rank');
        const entry = add(item('hashtag', tag.hashtag_id, {
          title: name.startsWith('#') ? name : '#' + name, source_category: tag.category_name,
          ...(rank === null ? ordered(index) : { position: rank, position_basis: 'provider_rank' }),
          attributes: { rank_change: tag.rank_change, industry_id: tag.industry_id },
        }));
        metric(entry, 'views', tag.views, 'views', 'chart_region', '7d');
        metric(entry, 'posts', tag.posts, 'posts', 'chart_region', '7d');
      });
      break;
    }
    case 'most_popular':
    case topicSource: {
      const youtube = (name, endpoint, params, pages) => read(name, 'https://www.googleapis.com',
        '/youtube/v3/' + endpoint, { ...params, key: env.YOUTUBE_API_KEY }, {}, pages);
      async function loadRegion() {
        if (!batch.regions.has(job.country)) {
          const pages = [];
          const regionalJob = { country: job.country, key: categoryChartScope, limit: 1000, params: regionalChartParams(job.country) };
          const pending = readVideoCharts(regionalJob, (name, endpoint, params) => youtube(name, endpoint, params, pages), registrations)
            .then(entries => ({ pages, entries, rows: entries.map(({ video, position, origin }) => ({
              video, videoId: video.id, rank: position, chartOrigin: origin, topicDetails: video.topicDetails,
              title: video.snippet?.title, tags: video.snippet?.tags, categoryId: video.snippet?.categoryId,
            })) }));
          batch.regions.set(job.country, pending);
          pending.catch(() => { if (batch.regions.get(job.country) === pending) batch.regions.delete(job.country); });
        }
        return batch.regions.get(job.country);
      }
      let videos;
      if (job.source === topicSource) {
        let region;
        videos = await readTopicVideos(job, youtube, async () => {
          region = await loadRegion();
          return region.rows;
        });
        if (job.params.localChannelSearch) {
          const topic = topicById.get(job.key);
          const primaryFormats = new Set(videos.map(({video}) => videoFormat({...video.snippet,...formatMetadata(video)}).id));
          const source = await channelTopicSource(job.country,topic,batch,youtube,region?.rows ?? [],primaryFormats);
          responses.push(...source.pages);
          channelSearchError = source.errorCode;
          const byId = new Map(videos.map(row => [row.video.id,row]));
          for (const row of localChannelVideos(job.country,topic,source.pages)) {
            if (topic.id === 'travel' || !byId.has(row.video.id)) byId.set(row.video.id,row);
          }
          videos = [...byId.values()];
          channelChecks = referenceChecks(job.country,topic,source.pages,new Set(videos.map(row => row.video.snippet.channelId)));
          videos.sort((a,b) => compareViews(a.video.statistics?.viewCount,b.video.statistics?.viewCount));
          videos.forEach((row,i) => { row.position = i+1; });
        }
        if (region) {
          // Retain the original provider pages supporting this topic's regional rows.
          const ids = new Set(videos.filter(row => row.origin.type === 'regional').map(row => row.video.id));
          const pages = region.pages.filter(page => page.endpoint.endsWith('/videos') && page.payload.items.some(video => ids.has(video.id)));
          if (!pages.length && !responses.some(page => page.response_key.startsWith('chart:'))) pages.push(region.pages[0]);
          for (const page of pages) responses.push({ ...page, response_key: 'regional:' + page.response_key });
        }
      } else if (job.key === categoryChartScope) {
        const region = await loadRegion();
        videos = region.entries;
        responses.push(...region.pages);
      } else {
        videos = await readVideoCharts(job, youtube);
      }
      let profiles;
      if (registrations) {
        profiles = await registrations(videos.filter(row=>!row.origin?.channelCountry).map(row=>row.video.snippet?.channelId));
        videos = videos.filter(row => (registeredCountry({chartOrigin:row.origin}) ??
          profiles.get(row.video.snippet?.channelId)?.country) === job.country);
        // Keep national source positions for joins to keyword evidence. Topic
        // publication positions are local to each country's qualified list.
        if (job.source === topicSource) videos = videos.map((row,i)=>({...row,position:i+1}));
      }
      const measuredAt = new WeakMap();
      for (const page of responses) {
        if (page.endpoint === '/youtube/v3/videos') {
          for (const video of page.payload.items) measuredAt.set(video,page.fetched_at);
        }
      }
      if (job.source === topicSource && !fullTopicPool) {
        const observedAt = responses.reduce((last,p)=>!last || Date.parse(p.fetched_at)>Date.parse(last) ? p.fetched_at : last,null);
        const chart = {code:job.country,topic:job.key,status:'succeeded',observedAt,channelSearchUnavailable:Boolean(channelSearchError)};
        const candidates = videos.map(row => ({row,videoId:row.video.id,channelId:row.video.snippet.channelId,chartOrigin:row.origin,
          title:row.video.snippet.title,tags:row.video.snippet.tags,
          views:row.video.statistics?.viewCount,observedAt:measuredAt.get(row.video) ?? row.origin.observedAt ?? observedAt,
          publishedAt:row.video.snippet.publishedAt,format:videoFormat({...row.video.snippet,...formatMetadata(row.video)})}));
        const edition = generalEdition(chart,candidates);
        topicSample = edition.sample;
        videos = edition.videos.map(({row,rank})=>({...row,position:rank}));
      }
      const byViews = job.source === topicSource && job.params.ranking === 'sample_views' &&
        videos.some(row => row.video.statistics?.viewCount != null);
      for (const { video, position, origin } of videos) {
        const snippet = video.snippet;
        if (!snippet || !snippet.title) throw new SourceError('source_response_shape');
        const entry = add(item('video', video.id, {
          title: snippet.title, body_text: snippet.description, author_external_id: snippet.channelId,
          permalink: 'https://www.youtube.com/watch?v=' + encodeURIComponent(video.id),
          source_published_at: snippet.publishedAt, language_code: snippet.defaultLanguage,
          media_type: 'video', source_category: snippet.categoryId, position, position_basis: byViews ? 'sample_views' : 'response_order',
          attributes: { ...(origin && { chartOrigin: origin }), tags: snippet.tags, thumbnails: snippet.thumbnails,
            ...(registrations && {channelCountry:job.country,channelCountryCheckedAt:profiles.get(snippet.channelId)?.checkedAt ?? origin?.observedAt}),
            editorialCategory: classifyVideo({ ...snippet, channel: snippet.channelTitle, topicDetails: video.topicDetails }),
            topicDetails: video.topicDetails, contentDetails: video.contentDetails, status: video.status,
            ...(measuredAt.has(video) && {statisticsObservedAt:measuredAt.get(video)}),
            ...(video.player && { player: { embedWidth: video.player.embedWidth, embedHeight: video.player.embedHeight } }) },
        }));
        for (const [field, unit] of [['viewCount', 'views'], ['likeCount', 'likes'], ['commentCount', 'comments']]) {
          metric(entry, 'statistics.' + field, video.statistics?.[field], unit);
        }
        if (snippet.channelId) {
          const channel = add(item('profile', snippet.channelId, { title: snippet.channelTitle,
            permalink: 'https://www.youtube.com/channel/' + encodeURIComponent(snippet.channelId) }));
          relate(entry, 'authored_by', channel);
        }
      }
      break;
    }
    case 'trending_topics': {
      const data = await threads('chart', '/trending_topics', job.params, env.THREADS_APP_TOKEN);
      array(data.trends).slice(0, job.limit).forEach((trend, index) => {
        add(item('topic', trend.trend_id, { title: requiredText(trend.title), body_text: trend.description, ...ordered(index) }));
      });
      break;
    }
    case 'keyword_search': {
      const fields = 'id,username,text,permalink,timestamp,media_type,has_replies,is_quote_post,is_reply';
      const data = await threads('search', '/keyword_search', { ...job.params, fields }, env.THREADS_USER_TOKEN);
      array(data.data).slice(0, job.limit).forEach(post => add(threadPost(post)));
      break;
    }
    case 'post_insights': {
      const id = job.params.media_id;
      const post = await threads('post', '/' + id, { fields: 'id,owner,username,text,permalink,timestamp,media_type' }, env.THREADS_USER_TOKEN);
      if (post.id !== id) throw new SourceError('source_id_mismatch');
      const entry = add(threadPost(post));
      const metricNames = ['views', 'likes', 'replies', 'reposts', 'quotes', 'shares'];
      const data = await threads('insights', '/' + id + '/insights', { metric: metricNames.join(',') }, env.THREADS_USER_TOKEN);
      for (const record of array(data.data)) {
        if (metricNames.includes(record.name)) metric(entry, record.name, record.values?.[0]?.value,
          record.name, 'object_total', record.period || 'lifetime');
      }
      if (entry.author_external_id) {
        relate(entry, 'authored_by', add(item('profile', entry.author_external_id, { author_handle: entry.author_handle })));
      }
      break;
    }
    default:
      throw new SourceError('unknown_source');
  }
  for (const entry of items.values()) {
    if ((entry.kind === 'topic' || entry.kind === 'hashtag') && job.platform !== 'threads') {
      explanations.push({ item_key: entry.item_key, locale: 'ko', evidence_status: 'unverified' });
    }
  }
  const observation = job.source === topicSource ? responses.reduce((latest, page) =>
    !latest || Date.parse(page.fetched_at) > Date.parse(latest.fetched_at) ? page : latest, null)
    : responses.find(page => ['chart', 'search', 'insights'].includes(page.response_key));
  return { responses, items: [...items.values()], links, explanations, observedAt: observation.fetched_at,
    ...(topicSample && {topicSample}), ...(channelChecks && {channelChecks}), ...(channelSearchError && {channelSearchUnavailable:true,channelSearchError}) };
}
