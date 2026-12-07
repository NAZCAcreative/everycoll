import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { sendBody } from './response-body.mjs';
import { renderStudio } from './studio-page.mjs';
import { catalog, createTopicMarket } from './chart.mjs';
import { archiveTopicMarket, previousViewIndex, topicPreview, withArchivedChannels } from './archive-topics.mjs';
import { localChannelVideos } from '../worker/channel-topics.mjs';
import { createArchiveFormatReader } from './archive-formats.mjs';
import { createArchiveCountryScoper } from './channel-countries.mjs';
import { topicById } from '../worker/youtube-topics.mjs';
import { otherCountryRanks, parseArchiveCountry } from './archive-snapshot.mjs';
import { createRankingPages, parseRankingPage } from './ranking-pages.mjs';
import { createLiveHandler } from './live-route.mjs';
import { createLiveTopicReader } from './live.mjs';
import { getLiveKey } from './live-credentials.mjs';
import { parseArchiveDate, seoulDay } from './archive-date.mjs';
import { createBriefingHandler } from './briefing-subscriptions.mjs';
import { createAccounts } from './accounts.mjs';
import { createAdmin } from './admin.mjs';
import { createCollectionCountries } from './collection-countries.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(directory, 'public');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
// The entry page uses the active country count. Chart data requires a signed-in member.
const openApi = new Set(['/api/collection-scope', '/api/account/session', '/api/account/logout', '/api/account/google/start', '/api/account/google/callback']);
const memberPages = new Set(['/index.html', '/briefing.html', '/admin.html', '/my.html']);

function send(req, res, status, type, content, headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin', ...headers });
  return sendBody(res, req.method === 'HEAD' ? undefined : content);
}

export function createDashboard({ archive, hosted = false, localTopics, readArchiveBriefing = hosted,
  readFormats = createArchiveFormatReader({includeTopics:true}), scopeArchivedCharts = createArchiveCountryScoper(),
  accounts = createAccounts({hosted}), adminStorage, activityStorage, countries = createCollectionCountries() }) {
  const refreshInterval = 15 * 60_000;
  const localPages = new WeakMap();
  const pendingTopicReads = new Map();
  const topicHistory = new Map();
  const discoveryCache = new Map();
  const handleAdmin = createAdmin({accounts, archive, hosted, countries, ...(adminStorage && {storage:adminStorage}), ...(activityStorage && {activity:activityStorage})});
  const handleBriefing = createBriefingHandler({
    hosted,
    visibleCountries: countries.visible,
    readAccount: accounts.session,
    readEdition: readArchiveBriefing
      ? async ({ country, topic, date }, preview) => topicPreview(await loadArchiveTopic(country, topicById.get(topic),
        date, 'video', 'default', {includeLocal:preview, singleTopic:hosted}))
      : undefined,
  });
  const handleLive = createLiveHandler({
    hosted,
    readArchiveCountry: async (code, day, options) => (await archiveWithFormats(day, code, false, options)).sources.get(code),
    readCasePrevious: async (code, day) => {
      const prior = previousDay(day);
      const [archive, local] = await Promise.all([
        archiveWithFormats(prior, code).catch(() => null), localTopics?.read(code, prior).catch(() => null),
      ]);
      return previousViewIndex(code, prior, [archive?.sources.get(code), archive?.regionalSources.get(code), ...(local?.charts ?? [])]);
    },
    readArchiveTopic: loadArchiveTopic,
    readLiveTopic: createLiveTopicReader(getLiveKey,Date.now,fetch,localTopics,code => {
      for (const key of topicHistory.keys()) if (key.startsWith('studio/' + code + '/')) topicHistory.delete(key);
    }, previousViews),
  });

  async function archiveWithFormats(day, code, regional = false, options) {
    const record = regional && archive.regional ? await archive.regional(day, code) : await archive.rankings(day, code, options);
    await record.includeFormats(code, readFormats, scopeArchivedCharts);
    return record;
  }

  function readTopicArchive(code, day, topic = null) {
    const key = [code,day,topic].join('/');
    if (!pendingTopicReads.has(key)) {
      pendingTopicReads.set(key, archive.topics(code,day,topic).finally(() => pendingTopicReads.delete(key)));
    }
    return pendingTopicReads.get(key);
  }

  function previousDay(day) {
    return new Date(Date.parse(day+'T00:00:00Z')-86400000).toISOString().slice(0,10);
  }

  async function previousViews(code, day) {
    const priorDay = previousDay(day);
    const [local, topics, national] = await Promise.all([
      localTopics?.read(code,priorDay), readTopicArchive(code,priorDay).catch(() => null),
      (archive.regional ? archive.regional(priorDay, code) : archive.rankings(priorDay)).catch(() => null),
    ]);
    const charts = [...(local?.charts ?? []), national?.regionalSources.get(code)];
    if (topics?.archiveDate === priorDay) for (const [id,run] of Object.entries(topics.topics)) {
      const topic = topicById.get(id);
      if (!topic || run.status !== 'succeeded') continue;
      const localRows = localChannelVideos(code,topic,run.channelPages).map(({video,origin}) => ({
        videoId:video.id,views:video.statistics?.viewCount,observedAt:origin.observedAt,
      }));
      charts.push({...run,code,videos:[...(run.videos ?? []),...localRows]});
    }
    return previousViewIndex(code,priorDay,charts);
  }

  async function loadArchiveTopic(code, topic, day, format = null, order = 'default', {includeLocal=true, singleTopic=false} = {}) {
    const requestedTopic = singleTopic ? topic.id : null;
    const key = [includeLocal ? 'studio' : 'briefing', code, day, requestedTopic].join('/');
    const cachedTopic = topicHistory.get(key);
    if (cachedTopic && Date.now() < cachedTopic.expires) return (await cachedTopic.value)(topic.id, format, order);
    const entry = { expires: Infinity };
    entry.value = (async () => {
      try {
        const days = includeLocal && localTopics ? await localTopics.dates(code) : [];
        const selectedDay = day || days[0];
        const local = days.includes(selectedDay) ? await localTopics.read(code,selectedDay) : null;
        const data = await readTopicArchive(code, day, requestedTopic).catch(error => {
          if (!local) throw error;
          return {code, availableDates:[], topics:{}};
        });
        data.availableDates = [...new Set([...data.availableDates,...days])].sort().reverse();
        const remoteAt = Math.max(0,...Object.values(data.topics ?? {}).map(run => Date.parse(run.observedAt) || 0));
        if (local && (!data.archiveDate || local.archiveDate > data.archiveDate ||
          (local.archiveDate === data.archiveDate && Date.parse(local.observedAt) >= remoteAt))) {
          entry.expires = Math.min(Date.now() + refreshInterval,Date.parse(local.validUntil));
          const charts = local.charts.map(chart => withArchivedChannels({...chart,archiveDate:local.archiveDate,
            archiveKind:'local', validUntil:local.validUntil,availableDates:data.availableDates},local.channelPages?.[code+'/'+chart.topic]));
          return createTopicMarket(await scopeArchivedCharts(charts),previousViews);
        }
        const complete = singleTopic ? data.topics?.[requestedTopic]?.status === 'succeeded' :
          catalog.videoTopics.every(({id}) => data.topics?.[id]?.status === 'succeeded');
        let regional;
        if (data.archiveDate) {
          try { regional = await archiveWithFormats(data.archiveDate, code, true); }
          catch { /* Official observations remain usable when the national archive is unavailable. */ }
        }
        const market = await archiveTopicMarket(data, regional, readFormats, previousViews, scopeArchivedCharts);
        entry.expires = Math.min(Date.now() + (complete && regional ? refreshInterval : 15_000), Date.parse(data.validUntil) || Infinity,
          regional?.expires || Infinity);
        return market;
      } catch {
        if (topicHistory.get(key) === entry) topicHistory.delete(key);
        throw Object.assign(new Error(), { code: 'rankings_unavailable' });
      }
    })();
    if (topicHistory.size >= 20) topicHistory.delete(topicHistory.keys().next().value);
    topicHistory.set(key, entry);
    return (await entry.value)(topic.id, format, order);
  }

  async function discoveryReport(day) {
    const date = day ?? seoulDay(new Date().toISOString());
    const cached = discoveryCache.get(date);
    if (cached && cached.until > Date.now()) return cached.promise;
    const promise = archive.discovery(date);
    if (discoveryCache.size>=8) discoveryCache.delete(discoveryCache.keys().next().value);
    discoveryCache.set(date,{until:Date.now()+120000,promise});
    try { return await promise; }
    catch {
      discoveryCache.delete(date);
      throw Object.assign(new Error(),{code:'rankings_unavailable'});
    }
  }

  return async function handleDashboard(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/') && !openApi.has(url.pathname)) {
        let viewer;
        try { viewer = await accounts.member(req); }
        catch { return send(req, res, 503, 'application/json; charset=utf-8', JSON.stringify({error:'unavailable'}), {'Cache-Control':'no-store'}); }
        if (!viewer) return send(req, res, 401, 'application/json; charset=utf-8', JSON.stringify({error:'signed_out'}), {'Cache-Control':'no-store'});
      }
      if (url.pathname.startsWith('/api/admin/')) return await handleAdmin(req,res,url);
      if (url.pathname.startsWith('/api/account/')) return await accounts.handle(req,res,url);
      if (['/api/briefing/subscription','/api/briefing/options','/api/briefing/edition','/api/briefing/issues'].includes(url.pathname))
        return await handleBriefing(req,res,url);
      if (['/api/live', '/api/live/credentials', '/api/filtered', '/api/channel-cases', '/api/candidate-videos', '/api/keyword-score', '/api/topic-chart'].includes(url.pathname)) return await handleLive(req, res, url);
      if (!['GET', 'HEAD'].includes(req.method)) return send(req, res, 405, 'text/plain', '', { Allow: 'GET, HEAD' });
      const pathname = decodeURIComponent(url.pathname);
      if (pathname.includes('\0')) return send(req, res, 400, 'text/plain', http.STATUS_CODES[400]);
      if (pathname === '/api/collection-scope') {
        const configured = await countries.list();
        const count = configured.length ? configured.filter(country => country.enabled).length : null;
        return send(req, res, count === null ? 503 : 200, 'application/json; charset=utf-8', JSON.stringify({activeCountries:count}),
          {'Cache-Control':count === null ? 'no-store' : 'public, max-age=60'});
      }
      if (pathname === '/api/discovery') {
        const report = await discoveryReport(parseArchiveDate(url.searchParams));
        return send(req,res,report ? 200 : 404,'application/json; charset=utf-8',JSON.stringify(report ?? {error:'archive_not_found'}),
          {'Cache-Control':'private, no-cache'});
      }
      if (pathname === '/api/notice') {
        return send(req,res,200,'application/json; charset=utf-8',JSON.stringify({notice:await countries.notice()}),{'Cache-Control':'no-store'});
      }
      if (pathname === '/api/keyword-forecast') {
        const code = parseArchiveCountry(url.searchParams);
        if (!code || (await countries.paused()).has(code)) throw Object.assign(new Error(),{code:'invalid_country'});
        const report = await countries.forecast(code, parseArchiveDate(url.searchParams));
        return send(req,res,200,'application/json; charset=utf-8',JSON.stringify(report),{'Cache-Control':'no-store'});
      }
      if (pathname === '/api/collection-review') {
        const report = await archive.review(parseArchiveDate(url.searchParams));
        const shown = Array.isArray(report?.countries) ? {...report, countries:await countries.visible(report.countries)} : report;
        return send(req,res,200,'application/json; charset=utf-8',JSON.stringify(shown),{'Cache-Control':'no-store'});
      }
      if (pathname === '/api/rankings/dates') {
        const { archiveDate, availableDates } = await archive.index();
        return send(req, res, 200, 'application/json; charset=utf-8', JSON.stringify({ archiveDate, availableDates }),
          { 'Cache-Control': 'private, no-cache' });
      }
      if (pathname === '/api/rankings/page') {
        const params = url.searchParams, code = parseArchiveCountry(params), day = parseArchiveDate(params);
        if (!code) throw Object.assign(new Error(),{code:'invalid_country'});
        const options = parseRankingPage(params);
        let result;
        if (archive.rankingPage) result = await archive.rankingPage(day,code,options,readFormats,scopeArchivedCharts);
        else {
          const record = await archiveWithFormats(day,code);
          const source = record.sources.get(code) ?? {...catalog.countries.find(market=>market.code===code),
            archiveDate:record.archiveDate,status:'missing',observedAt:null,videos:[]};
          if (!localPages.has(source)) localPages.set(source,createRankingPages(source));
          result = {archiveDate:record.archiveDate,availableDates:record.availableDates,
            country:await localPages.get(source)(options)};
        }
        const headers = {'Cache-Control':'private, no-cache'};
        // Charts are for signed-in members, so no shared cache may keep a copy.
        return send(req,res,200,'application/json; charset=utf-8',JSON.stringify(result),headers);
      }
      if (pathname === '/api/rankings/related') {
        const params = url.searchParams, code = parseArchiveCountry(params), day = parseArchiveDate(params);
        const id = params.get('videoId');
        if (!code || !day || params.getAll('videoId').length !== 1 || !/^[\w-]{11}$/.test(id ?? ''))
          throw Object.assign(new Error(),{code:'invalid_page'});
        const matches = archive.relatedRanks ? await archive.relatedRanks(day,code,id) :
          otherCountryRanks({code,videos:[{videoId:id}]},(await archive.rankings(day)).sources)[id] ?? [];
        return send(req,res,200,'application/json; charset=utf-8',JSON.stringify({matches}),{'Cache-Control':'private, no-cache'});
      }
      if (pathname === '/api/rankings') {
        res.setHeader('Cache-Control', 'private, no-cache');
        const code = parseArchiveCountry(url.searchParams);
        // A keyword list is sent with only the videos it cites.
        const keywords = Boolean(code) && url.searchParams.get('list') === 'keywords';
        const record = await archiveWithFormats(parseArchiveDate(url.searchParams), code, false, keywords ? {related:false} : undefined);
        const { content, tag } = record.response(code, keywords);
        if (req.headers['if-none-match'] === tag) { res.writeHead(304, { ETag: tag }); return res.end(); }
        return send(req, res, 200, 'application/json; charset=utf-8', content,
          { 'Cache-Control': 'private, no-cache', ETag: tag });
      }
      const chartKeys = ['country','view','topic','date','mode','list','format','category','subscribers','days','minViews','publishedOn'];
      let page = pathname;
      if (pathname === '/') {
        page = chartKeys.some(key => url.searchParams.has(key)) ? '/index.html' : '/landing.html';
      } else if (pathname === '/studio' || pathname === '/studio/') {
        page = '/index.html';
      } else if (pathname === '/briefing' || pathname === '/briefing/') {
        page = '/briefing.html';
      } else if (pathname === '/admin' || pathname === '/admin/') {
        page = '/admin.html';
      } else if (pathname === '/my' || pathname === '/my/') {
        page = '/my.html';
      }
      if (memberPages.has(page)) {
        let viewer;
        try { viewer = await accounts.member(req); }
        catch { return send(req, res, 503, 'text/plain', http.STATUS_CODES[503], {'Cache-Control':'no-store'}); }
        if (!viewer) {
          // The entry page signs the visitor in and then opens the page they asked for.
          const entry = new URLSearchParams();
          const reason = url.searchParams.get('googleError');
          if (reason) entry.set('googleError', reason);
          url.searchParams.delete('googleError');
          entry.set('next', (pathname === '/' ? '/studio' : url.pathname) + url.search);
          res.writeHead(303, {Location:'/?' + entry, 'Cache-Control':'no-store'});
          return res.end();
        }
        if (page === '/admin.html' && viewer.isAdmin !== true) return send(req, res, 404, 'text/plain', 'Not found', {'Cache-Control':'no-store'});
      }
      const file = path.resolve(publicDir, '.' + page);
      const type = types[path.extname(file)];
      if (!file.startsWith(publicDir + path.sep) || !type) return send(req, res, 404, 'text/plain', 'Not found');
      const content = file === path.join(publicDir, 'index.html')
        ? renderStudio(await readFile(file, 'utf8'), await countries.visible(catalog.countries))
        : await readFile(file);
      return send(req, res, 200, type, content, { 'Cache-Control': memberPages.has(page) ? 'private, no-store' : 'no-cache' });
    } catch (error) {
      const errors = {rankings_unavailable:503,rankings_expired:503,archive_not_found:404,invalid_date:400,
        invalid_country:400,invalid_page:400,invalid_filters:400,chart_changed:409,missing_credentials:503,
        invalid_credentials:422,source_quota:429,source_timeout:504,source_forbidden:403};
      if (Object.hasOwn(errors,error.code)) {
        const status = errors[error.code];
        return send(req, res, status, 'application/json; charset=utf-8',
          JSON.stringify({ ...catalog, availableDates: error.availableDates, error: error.code }), { 'Cache-Control': 'no-store' });
      }
      const status = error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 404 : error instanceof URIError ? 400 : 500;
      return send(req, res, status, 'text/plain', http.STATUS_CODES[status]);
    }
  };
}
