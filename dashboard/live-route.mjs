import { catalog, presentCountry } from './chart.mjs';
import { createLiveTopicReader, fetchLiveCountry } from './live.mjs';
import { topicById } from '../worker/youtube-topics.mjs';
import { parseVideoFormat } from '../worker/youtube-format.mjs';
import { getLiveKey, setLiveKey } from './live-credentials.mjs';
import { getChannelStats } from './channel-stats.mjs';
import { filterChart, parseChartFilters, selectChartVideos } from './chart-filters.mjs';
import { parseArchiveDate } from './archive-date.mjs';
import { parseScoreTerm, scoreKeyword } from './keyword-score.mjs';
import { createKeywordSearchReader } from './keyword-search.mjs';
import { findCases, parseChannelInput } from './channel-cases.mjs';
import { listYouTubeItems } from '../worker/youtube-api.mjs';
import { clientAddress, sameOrigin } from './private-http.mjs';
import { sendBody } from './response-body.mjs';

const reuseMs = 30_000;
const localHosts = new Set(['localhost:3008', '127.0.0.1:3008', '[::1]:3008']);
const markets = new Map(catalog.countries.map(country => [country.code, country]));
const errors = {
  invalid_country: [400, 'invalid_country'],
  invalid_topic: [400, 'invalid_topic'],
  invalid_channel: [400, 'invalid_channel'],
  channel_not_found: [404, 'channel_not_found'],
  missing_credentials: [503, 'missing_credentials'],
  invalid_credentials: [422, 'invalid_credentials'],
  source_forbidden: [403, 'access_restricted'],
  unsupported_market: [422, 'unsupported_market'],
  source_quota: [429, 'quota_exceeded'],
  source_timeout: [504, 'upstream_timeout'],
  invalid_request: [400, 'invalid_request'],
  body_too_large: [413, 'invalid_request'],
  credential_storage_failed: [500, 'credential_storage_failed'],
  invalid_filters: [400, 'invalid_filters'],
  invalid_date: [400, 'invalid_date'],
  archive_not_found: [404, 'archive_not_found'],
  invalid_keyword: [400, 'invalid_keyword'],
  chart_changed: [409, 'chart_changed'],
  rankings_unavailable: [503, 'rankings_unavailable'],
  rankings_expired: [503, 'rankings_expired'],
};

function sendJson(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  return sendBody(res, JSON.stringify(data));
}

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

async function readRegistration(req) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') fail('invalid_request');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2048) fail('body_too_large');
    chunks.push(chunk);
  }
  let input;
  try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail('invalid_request'); }
  const key = typeof input?.key === 'string' ? input.key.trim() : '';
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(key)) fail('invalid_credentials');
  return { key, country: input.country };
}

function getMarket(code) {
  const market = markets.get(typeof code === 'string' ? code.toUpperCase() : '');
  if (!market) fail('invalid_country');
  return market;
}

export function createLiveHandler({ readCountry = fetchLiveCountry, readKey = getLiveKey,
  saveKey = setLiveKey, readArchiveCountry, readStats = getChannelStats, readCases = findCases, readCasePrevious,
  now = Date.now, readKeywordSearch = createKeywordSearchReader({ readKey, now }),
  readArchiveTopic, readLiveTopic = createLiveTopicReader(readKey, now), hosted = false } = {}) {
  const cache = new Map();
  const recentSources = new Map();
  let registering = false;
  // The hosted routes spend the deployment's own YouTube quota, and a caller
  // without a browser can omit Origin. Bound each address, and bound keyword
  // searches as a whole because every new term costs a 100-unit search.
  const windows = new Map();
  function overLimit(key, limit, ms) {
    const at = now();
    if (windows.size >= 5000) for (const [name, window] of windows) if (window.until <= at) windows.delete(name);
    let window = windows.get(key);
    if (!window || window.until <= at) {
      if (windows.size >= 5000) return true;
      window = { count: 0, until: at + ms };
      windows.set(key, window);
    }
    return ++window.count > limit;
  }

  async function fetchChart(market, key) {
    if (!key) fail('missing_credentials');
    const source = { ...market, ...await readCountry(market.code, { env: { YOUTUBE_API_KEY: key } }) };
    const country = presentCountry(source);
    // Keep several recent observations so a filter applied in one tab still
    // uses the chart displayed there after another tab refreshes the country.
    const at = now();
    const older = (recentSources.get(market.code) || []).filter(item =>
      item.source.observedAt !== source.observedAt && at - item.at < 15 * 60_000);
    recentSources.set(market.code, [{ source, at }, ...older.slice(0, 3)]);
    return { ...catalog, country, fetchedAt: country.observedAt };
  }

  function current(market) {
    const prior = cache.get(market.code);
    if (prior?.pending || (prior?.value && now() - prior.at < reuseMs)) return prior.pending || prior.value;
    const entry = {};
    entry.pending = (async () => {
      const value = await fetchChart(market, await readKey());
      entry.value = value;
      entry.at = now();
      return value;
    })().finally(() => { entry.pending = null; });
    cache.set(market.code, entry);
    return entry.pending;
  }

  async function resolveChart(params, keywords = false) {
    const market = getMarket(params.get('country'));
    const mode = params.get('mode');
    const day = parseArchiveDate(params);
    if (day && mode !== 'archive') fail('invalid_date');
    let observation = params.get('observedAt');
    if (observation !== null && !Number.isFinite(Date.parse(observation))) fail('invalid_filters');
    let source;
    if (mode === 'archive') {
      source = await readArchiveCountry(market.code, day, keywords ? {related:false} : undefined);
      if (!source) fail('rankings_unavailable');
    } else if (mode === 'live') {
      observation ??= (await current(market)).fetchedAt;
      const recent = recentSources.get(market.code) || [];
      source = recent.find(item => now() - item.at < 15 * 60_000
        && Date.parse(item.source.observedAt) === Date.parse(observation))?.source;
    } else {
      fail('invalid_filters');
    }
    if (!source || (observation !== null && Date.parse(source.observedAt) !== Date.parse(observation))) fail('chart_changed');
    return source;
  }

  return async function handleLive(req, res, url) {
    const setup = url.pathname === '/api/live/credentials';
    const method = setup ? 'POST' : 'GET';
    if (req.method !== method) return sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: method });
    const { host, origin, 'sec-fetch-site': site } = req.headers;
    if (hosted && setup) return sendJson(res, 403, { error: 'local_only' });
    const allowed = hosted ? (!origin || sameOrigin(req, 'https://' + host)) :
      localHosts.has(host) && (!origin || origin === 'http://' + host) && (!setup || origin);
    if (!allowed || (site && !['none', 'same-origin'].includes(site))) {
      return sendJson(res, 403, { error: 'local_only' });
    }
    if (hosted) {
      const ip = clientAddress(req, true), scoring = url.pathname === '/api/keyword-score';
      // Evaluate every window so a refused request still counts against the address.
      const refused = [overLimit('ip/' + ip, 90, 60_000),
        scoring && overLimit('score/' + ip, 20, 600_000), scoring && overLimit('score', 60, 3_600_000)];
      if (refused.some(Boolean)) return sendJson(res, 429, { ...catalog, error: 'quota_exceeded' }, { 'Retry-After': '60' });
    }
    try {
      const params = url.searchParams;
      if (url.pathname === '/api/candidate-videos') {
        const ids = (params.get('ids') || '').split(',');
        if (params.getAll('ids').length !== 1 || ids.length > 50 || ids.some(id => !/^[\w-]{11}$/.test(id))) fail('invalid_filters');
        const key = await readKey();
        if (!key) fail('missing_credentials');
        const items = await listYouTubeItems('videos', { id: ids.join(','), part: 'snippet,status',
          fields: 'items(id,snippet(title,channelTitle),status/privacyStatus)' }, key, fetch, AbortSignal.timeout(12_000));
        const videos = items.filter(item => ids.includes(item.id) && item.status?.privacyStatus === 'public' && item.snippet?.title)
          .map(item => ({ videoId: item.id, title: item.snippet.title, channel: item.snippet.channelTitle }));
        return sendJson(res, 200, { videos });
      }
      if (url.pathname === '/api/topic-chart') {
        const market = getMarket(params.get('country'));
        const topic = topicById.get(params.get('topic'));
        if (!topic || params.getAll('topic').length !== 1) fail('invalid_topic');
        const mode = params.get('mode');
        if (!['archive', 'live'].includes(mode)) fail('invalid_filters');
        const day = parseArchiveDate(params);
        if (mode === 'live' && day) fail('invalid_date');
        const format = parseVideoFormat(params);
        const order = params.get('order') ?? 'default';
        if (!['default','growth'].includes(order) || params.getAll('order').length > 1) fail('invalid_filters');
        const chart = mode === 'archive' ? await readArchiveTopic(market.code, topic, day, format, order) : await readLiveTopic(market.code, topic, format, order);
        return sendJson(res, 200, { ...catalog, chart: { ...chart, topic: topic.id } });
      }
      if (url.pathname === '/api/keyword-score') {
        const term = parseScoreTerm(params);
        const market = getMarket(params.get('country'));
        const filters = parseChartFilters(params);
        const day = parseArchiveDate(params);
        const publishedOn = parseArchiveDate(params, 'publishedOn');
        const mode = params.get('mode');
        if (mode !== null && !['archive', 'live'].includes(mode)) fail('invalid_filters');
        if (mode === 'live' && day) fail('invalid_date');
        if (publishedOn) filters.days = null;
        const sample = await readKeywordSearch({ term, country: market.code, day, days: filters.days, ...(publishedOn && { publishedOn }) });
        const { selected } = await selectChartVideos({ videos: sample.videos, observedAt: sample.publishedThrough }, filters, readStats);
        return sendJson(res, 200, { country: market.code, observedAt: sample.observedAt, publishedOn,
          publishedFrom: sample.publishedFrom, publishedThrough: sample.publishedThrough,
          searchCount: sample.searchCount, filteredCount: selected.length, ...scoreKeyword(term, selected, sample.observedAt) });
      }
      if (url.pathname === '/api/filtered') {
        const filters = parseChartFilters(params);
        const lists = params.getAll('keywordSet');
        if (lists.length > 1 || (lists.length && lists[0] !== 'collected')) fail('invalid_filters');
        const views = params.getAll('list');
        if (views.length > 1 || (views.length && views[0] !== 'keywords')) fail('invalid_filters');
        const chart = await filterChart(await resolveChart(params, views.length > 0), filters, readStats, {
          includeCollected: lists[0] === 'collected',
          // A keyword list is sent with only the videos it cites.
          keywords: views.length > 0,
        });
        return sendJson(res, 200, { country: chart });
      }
      if (url.pathname === '/api/channel-cases') {
        const inputs = params.getAll('input');
        if (inputs.length !== 1) fail('invalid_channel');
        parseChannelInput(inputs[0]);
        const format = parseVideoFormat(params);
        return sendJson(res, 200, await readCases({ input: inputs[0], country: await resolveChart(params), format, readStats, readPrevious: readCasePrevious }));
      }
      if (!setup) return sendJson(res, 200, await current(getMarket(url.searchParams.get('country'))));
      const input = await readRegistration(req);
      const market = getMarket(input.country);
      if (registering) return sendJson(res, 409, { ...catalog, error: 'setup_in_progress' });
      registering = true;
      try {
        const result = await fetchChart(market, input.key);
        try { await saveKey(input.key); } catch { fail('credential_storage_failed'); }
        cache.clear();
        cache.set(market.code, { at: now(), value: result });
        return sendJson(res, 200, result);
      } finally { registering = false; }
    } catch (error) {
      const [status, code] = Object.hasOwn(errors, error.code) ? errors[error.code] : [502, 'upstream_unavailable'];
      if (hosted && ['missing_credentials','invalid_credentials','access_restricted'].includes(code))
        return sendJson(res, status, { ...catalog, error: 'live_unconfigured' });
      return sendJson(res, status, { ...catalog, error: code });
    }
  };
}
