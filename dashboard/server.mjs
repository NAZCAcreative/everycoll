import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { json as readJsonStream } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { catalog, createTopicMarket } from './chart.mjs';
import { archiveTopicMarket, previousViewIndex, topicPreview, withArchivedChannels } from './archive-topics.mjs';
import { localChannelVideos } from '../worker/channel-topics.mjs';
import { createArchiveFormatReader } from './archive-formats.mjs';
import { scopeArchivedCharts } from './channel-countries.mjs';
import { topicById } from '../worker/youtube-topics.mjs';
import { createLatestArchiveReader, parseArchiveCountry, prepareArchiveSnapshot } from './archive-snapshot.mjs';
import { createLiveHandler } from './live-route.mjs';
import { createLiveTopicReader } from './live.mjs';
import { getLiveKey } from './live-credentials.mjs';
import { localTopicArchive } from './local-topic-archive.mjs';
import { parseArchiveDate, seoulDay } from './archive-date.mjs';
import { createBriefingHandler } from './briefing-subscriptions.mjs';
import { createAccounts } from './accounts.mjs';

const exec = promisify(execFile);
const directory = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(directory, 'public');
const snapshot = path.join(directory, 'data', 'rankings.json');
const readFormats = createArchiveFormatReader({ cacheFile: path.join(directory, 'data', 'video-formats.json'), includeTopics: true });
const refreshInterval = 15 * 60_000;
const latestSnapshot = createLatestArchiveReader(snapshot, refresh, refreshInterval);
const studioCatalog = JSON.stringify(catalog).replaceAll('<', '\\u003c');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
let refreshing;
let lastAttempt = 0;
const history = new Map();
const pendingDays = new Map();
const pendingTopicReads = new Map();
const topicHistory = new Map();
const localTopics = localTopicArchive(path.join(directory,'data','topic-collections'));
const reviewFile = path.join(directory,'data','daily-review.json');
const discoveryCache = new Map();
let discoveryPool;
const accounts = createAccounts();
const handleBriefing = createBriefingHandler({
  readAccount: accounts.session,
  readEdition: process.platform === 'win32' && !process.env.EVERYCOLL_BRIEFING_DATABASE_URL
    ? async ({ country, topic, date }, preview) => topicPreview(await loadArchiveTopic(country, topicById.get(topic), date, 'video', 'default', preview))
    : undefined,
});
const handleLive = createLiveHandler({
  readArchiveCountry: async (code, day) => (await archiveWithFormats(day, code)).sources.get(code),
  readCasePrevious: async (code, day) => {
    const prior = previousDay(day);
    const [archive, local] = await Promise.all([
      archiveWithFormats(prior, code).catch(() => null), localTopics.read(code, prior).catch(() => null),
    ]);
    return previousViewIndex(code, prior, [archive?.sources.get(code), archive?.regionalSources.get(code), ...(local?.charts ?? [])]);
  },
  readArchiveTopic: loadArchiveTopic,
  readLiveTopic: createLiveTopicReader(getLiveKey,Date.now,fetch,localTopics,code => {
    for (const key of topicHistory.keys()) if (key.startsWith('studio/' + code + '/')) topicHistory.delete(key);
  }, previousViews),
});

async function archiveWithFormats(day, code) {
  const record = await loadArchiveSnapshot(day);
  await record.includeFormats(code, readFormats, scopeArchivedCharts);
  return record;
}

function readTopicArchive(code, day) {
  const key = code + '/' + (day ?? '');
  if (!pendingTopicReads.has(key)) {
    pendingTopicReads.set(key, loadTopicArchive(code,day).finally(() => pendingTopicReads.delete(key)));
  }
  return pendingTopicReads.get(key);
}

async function loadTopicArchive(code, day) {
  const file = path.join(directory, 'data', 'topics-' + code + '.json');
  let saved;
  try {
    const [contents, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
    const local = JSON.parse(contents);
    if (local.code === code && local.topic === 'all' && local.topics && (!day || local.archiveDate === day) && Date.parse(local.validUntil) > Date.now()) {
      saved = local;
      const complete = catalog.videoTopics.every(({ id }) => local.topics[id]?.status === 'succeeded');
      if (Date.now() - info.mtimeMs < (complete ? refreshInterval : 15_000)) return local;
    }
  } catch { /* The first load reads the stored collection directly. */ }
  const args = ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(directory,'refresh.ps1'),
    '-Country',code,'-Topic','all'];
  if (day) args.push('-ArchiveDate', day);
  try {
    const child = spawn('powershell.exe',args,{cwd:directory,windowsHide:true,timeout:120_000,stdio:['ignore','pipe','ignore']});
    const [data,[exitCode]] = await Promise.all([readJsonStream(child.stdout),once(child,'close')]);
    if (exitCode !== 0) throw new Error('Topic refresh failed');
    if (data.code !== code || data.topic !== 'all' || (day && data.archiveDate && data.archiveDate !== day)) throw new Error();
    return data;
  } catch (error) {
    if (saved && Date.parse(saved.validUntil) > Date.now()) return saved;
    throw error;
  }
}

function previousDay(day) {
  return new Date(Date.parse(day+'T00:00:00Z')-86400000).toISOString().slice(0,10);
}

async function previousViews(code, day) {
  const priorDay = previousDay(day);
  const [local, topics, national] = await Promise.all([
    localTopics.read(code,priorDay), readTopicArchive(code,priorDay).catch(() => null),
    loadArchiveSnapshot(priorDay).catch(() => null),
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

async function loadArchiveTopic(code, topic, day, format = null, order = 'default', includeLocal = true) {
  const key = [includeLocal ? 'studio' : 'briefing', code, day].join('/');
  const cachedTopic = topicHistory.get(key);
  if (cachedTopic && Date.now() < cachedTopic.expires) return (await cachedTopic.value)(topic.id, format, order);
  const entry = { expires: Infinity };
  entry.value = (async () => {
    try {
      const days = includeLocal ? await localTopics.dates(code) : [];
      const selectedDay = day || days[0];
      const local = days.includes(selectedDay) ? await localTopics.read(code,selectedDay) : null;
      const data = await readTopicArchive(code, day).catch(error => {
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
      const complete = catalog.videoTopics.every(({ id }) => data.topics?.[id]?.status === 'succeeded');
      let regional;
      if (data.archiveDate) {
        try { regional = await archiveWithFormats(data.archiveDate, code); }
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

function refresh() {
  if (refreshing) return refreshing;
  if (Date.now() - lastAttempt < 60_000 || process.platform !== 'win32') return;
  lastAttempt = Date.now();
  refreshing = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(directory, 'refresh.ps1')], { cwd: directory, windowsHide: true, timeout: 90_000 })
    .catch(() => console.error('Could not update the ranking snapshot.'))
    .finally(() => { refreshing = undefined; });
  return refreshing;
}

function send(req, res, status, type, content, headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin', ...headers });
  res.end(req.method === 'HEAD' ? undefined : content);
}

async function loadArchiveSnapshot(day) {
  const latest = await latestSnapshot(day);
  if (!day || day === latest.archiveDate) return latest;
  if (!latest.availableDates.includes(day)) throw Object.assign(new Error(), {
    code: 'archive_not_found', availableDates: latest.availableDates,
  });
  const saved = history.get(day);
  if (saved?.expires > Date.now() && Date.now() - saved.loadedAt < refreshInterval) return saved;
  if (pendingDays.has(day)) return pendingDays.get(day);
  const pending = (async () => {
    let data;
    try {
      const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(directory, 'refresh.ps1'), '-ArchiveDate', day],
      { cwd: directory, windowsHide: true, timeout: 90_000, maxBuffer: 64 * 1024 * 1024 });
      data = JSON.parse(stdout);
    } catch { throw Object.assign(new Error(), { code: 'rankings_unavailable', availableDates: latest.availableDates }); }
    if (data.archiveDate !== day || !(Date.parse(data.validUntil) > Date.now())) {
      throw Object.assign(new Error(), { code: 'archive_not_found', availableDates: data.availableDates });
    }
    const record = { ...prepareArchiveSnapshot(data), loadedAt: Date.now() };
    history.delete(day);
    if (history.size >= 2) history.delete(history.keys().next().value);
    history.set(day, record);
    return record;
  })().finally(() => pendingDays.delete(day));
  pendingDays.set(day, pending);
  return pending;
}

async function dailyReview(day) {
  const cached = await readFile(reviewFile,'utf8').then(JSON.parse).catch(() => null);
  const yesterday = seoulDay(new Date(Date.now()-86400000).toISOString());
  const current = cached?.countries?.every(c => Object.hasOwn(c,'reviewedTopics'));
  if (current && cached.day === (day ?? yesterday)) return cached;
  try {
    const args = ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(directory,'refresh.ps1'),'-DailyReview'];
    if (day) args.push('-ArchiveDate',day);
    const {stdout} = await exec('powershell.exe',args,{cwd:directory,windowsHide:true,timeout:20_000});
    return JSON.parse(stdout);
  } catch {
    if (current && cached?.day && !day) return cached;
    throw Object.assign(new Error(),{code:'rankings_unavailable'});
  }
}

async function discoveryReport(day) {
  const date = day ?? seoulDay(new Date().toISOString());
  const cached = discoveryCache.get(date);
  if (cached && cached.until > Date.now()) return cached.promise;
  const promise = (async () => {
    if (process.env.EVERYCOLL_BRIEFING_DATABASE_URL) {
      discoveryPool ??= new pg.Pool({connectionString:process.env.EVERYCOLL_BRIEFING_DATABASE_URL,max:2,statement_timeout:15000});
      return (await discoveryPool.query('select everycoll.discovery_dashboard($1::date) as report',[date])).rows[0].report;
    }
    const {stdout} = await exec('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
      path.join(directory,'refresh.ps1'),'-Discovery','-ArchiveDate',date],{windowsHide:true,timeout:20000,encoding:'utf8'});
    return JSON.parse(stdout);
  })();
  if (discoveryCache.size>=8) discoveryCache.delete(discoveryCache.keys().next().value);
  discoveryCache.set(date,{until:Date.now()+120000,promise});
  try { return await promise; }
  catch {
    discoveryCache.delete(date);
    throw Object.assign(new Error(),{code:'rankings_unavailable'});
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/account/')) return await accounts.handle(req,res,url);
    if (['/api/briefing/subscription','/api/briefing/options','/api/briefing/edition','/api/briefing/issues'].includes(url.pathname))
      return await handleBriefing(req,res,url);
    if (['/api/live', '/api/live/credentials', '/api/filtered', '/api/channel-cases', '/api/candidate-videos', '/api/keyword-score', '/api/topic-chart'].includes(url.pathname)) return await handleLive(req, res, url);
    if (!['GET', 'HEAD'].includes(req.method)) return send(req, res, 405, 'text/plain', '', { Allow: 'GET, HEAD' });
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === '/api/discovery') {
      const report = await discoveryReport(parseArchiveDate(url.searchParams));
      return send(req,res,report ? 200 : 404,'application/json; charset=utf-8',JSON.stringify(report ?? {error:'archive_not_found'}),
        {'Cache-Control':'private, no-cache'});
    }
    if (pathname === '/api/collection-review') {
      const report = await dailyReview(parseArchiveDate(url.searchParams));
      return send(req,res,200,'application/json; charset=utf-8',JSON.stringify(report),{'Cache-Control':'no-store'});
    }
    if (pathname === '/api/rankings/dates') {
      const { archiveDate, availableDates } = await latestSnapshot();
      return send(req, res, 200, 'application/json; charset=utf-8', JSON.stringify({ archiveDate, availableDates }),
        { 'Cache-Control': 'private, no-cache' });
    }
    if (pathname === '/api/rankings') {
      res.setHeader('Cache-Control', 'private, no-cache');
      const code = parseArchiveCountry(url.searchParams);
      const record = await archiveWithFormats(parseArchiveDate(url.searchParams), code);
      const { content, tag } = record.response(code);
      if (req.headers['if-none-match'] === tag) { res.writeHead(304, { ETag: tag }); return res.end(); }
      return send(req, res, 200, 'application/json; charset=utf-8', content,
        { 'Cache-Control': 'private, no-cache', ETag: tag });
    }
    const chartKeys = ['country','view','topic','date','mode','list','format','category','subscribers','days','minViews','publishedOn'];
    const page = pathname === '/' ? (chartKeys.some(key => url.searchParams.has(key)) ? '/index.html' : '/briefing.html')
      : pathname === '/studio' ? '/index.html' : pathname;
    const file = path.resolve(publicDir, '.' + page);
    const type = types[path.extname(file)];
    if (!file.startsWith(publicDir + path.sep) || !type) return send(req, res, 404, 'text/plain', 'Not found');
    const content = file === path.join(publicDir, 'index.html')
      ? (await readFile(file, 'utf8')).replace('<!-- studio-catalog -->',
        () => '<script id="studioCatalog" type="application/json">' + studioCatalog + '</script>')
      : await readFile(file);
    return send(req, res, 200, type, content, { 'Cache-Control': 'no-cache' });
  } catch (error) {
    if (['rankings_unavailable', 'rankings_expired', 'archive_not_found', 'invalid_date', 'invalid_country'].includes(error.code)) {
      const status = error.code === 'archive_not_found' ? 404 : ['invalid_date', 'invalid_country'].includes(error.code) ? 400 : 503;
      return send(req, res, status, 'application/json; charset=utf-8',
        JSON.stringify({ ...catalog, availableDates: error.availableDates, error: error.code }), { 'Cache-Control': 'no-store' });
    }
    const status = error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 404 : error instanceof URIError ? 400 : 500;
    return send(req, res, status, 'text/plain', http.STATUS_CODES[status]);
  }
});
server.on('error', error => { console.error('Dashboard server:', error.code); process.exitCode = 1; });
server.listen(3008, '127.0.0.1', () => console.log('Everycoll dashboard: http://localhost:3008'));
