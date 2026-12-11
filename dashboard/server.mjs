import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { json as readJsonStream } from 'node:stream/consumers';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { promisify } from 'node:util';
import { dashboardDatabase } from './postgres.mjs';
import { createHostedArchive } from './hosted-archive.mjs';
import { createManagementQuery } from './management-query.mjs';
import { createSnapshotPageReader } from './ranking-pages.mjs';
import { createCollectionCountries } from './collection-countries.mjs';
import { createDashboard } from './application.mjs';
import { catalog } from './chart.mjs';
import { createArchiveFormatReader } from './archive-formats.mjs';
import { createArchiveCountryScoper } from './channel-countries.mjs';
import { createLatestArchiveReader, otherCountryRanks, prepareArchiveSnapshot } from './archive-snapshot.mjs';
import { localTopicArchive } from './local-topic-archive.mjs';
import { seoulDay } from './archive-date.mjs';

const exec = promisify(execFile);
const directory = path.dirname(fileURLToPath(import.meta.url));

export function createLocalArchive(countries = createCollectionCountries()) {
  const snapshot = path.join(directory, 'data', 'rankings.json');
  const refreshInterval = 15 * 60_000;
  const latestSnapshot = createLatestArchiveReader(snapshot, refresh, refreshInterval);
  let refreshing;
  let lastAttempt = 0;
  const history = new Map();
  const pendingDays = new Map();
  const reviewFile = path.join(directory,'data','daily-review.json');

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

  async function discovery(date) {
    if (process.env.EVERYCOLL_BRIEFING_DATABASE_URL) {
      const db = dashboardDatabase(process.env.EVERYCOLL_BRIEFING_DATABASE_URL);
      return (await db.query('select everycoll.discovery_dashboard($1::date) as report',[date])).rows[0].report;
    }
    const {stdout} = await exec('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',
      path.join(directory,'refresh.ps1'),'-Discovery','-ArchiveDate',date],{windowsHide:true,timeout:20000,encoding:'utf8'});
    return JSON.parse(stdout);
  }

  if (process.env.EVERYCOLL_DASHBOARD_DATABASE_URL) return createHostedArchive(undefined, Date.now, countries.paused);
  const disk = {index:latestSnapshot, rankings:loadArchiveSnapshot, topics:loadTopicArchive, review:dailyReview, discovery};
  const token = process.env.SUPABASE_ACCESS_TOKEN || process.env.SUPABASE_ACCESS_KEY;
  if (!token) return disk;
  // Local snapshot exports include unpublished observations. Keep that scope
  // on the loopback server, and retain the file reader for disconnected use.
  const db = createHostedArchive(createManagementQuery(token), Date.now, countries.paused, {publicOnly:false});
  function withDisk(read, fallback) {
    return async (...args) => {
      try { return await read(...args); }
      catch (error) {
        if (error.code !== 'rankings_unavailable') throw error;
        return fallback(...args);
      }
    };
  }
  return {...disk,
    index:withDisk(db.index, disk.index), rankings:withDisk(db.rankings, disk.rankings),
    topics:withDisk(db.topics, disk.topics), regional:withDisk(db.regional, disk.rankings),
    rankingPage:withDisk(db.rankingPage, createSnapshotPageReader(disk.rankings)),
    relatedRanks:withDisk(db.relatedRanks, async (day, code, id) =>
      otherCountryRanks({code,videos:[{videoId:id}]}, (await disk.rankings(day)).sources)[id] ?? []),
    supportsTopicFilter:db.supportsTopicFilter,
  };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.loadEnvFile(new URL('../.env.local', import.meta.url));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const countries = createCollectionCountries();
  const server = http.createServer(createDashboard({
    countries, archive: createLocalArchive(countries), localTopics: localTopicArchive(path.join(directory,'data','topic-collections')),
    readFormats: createArchiveFormatReader({cacheFile:path.join(directory,'data','video-formats.json'),includeTopics:true}),
    scopeArchivedCharts: createArchiveCountryScoper(new URL('./data/channel-countries.json',import.meta.url)),
    readArchiveBriefing: process.platform === 'win32' && !process.env.EVERYCOLL_BRIEFING_DATABASE_URL,
  }));
  server.on('error', error => { console.error('Dashboard server:', error.code); process.exitCode = 1; });
  server.listen(3008, '127.0.0.1', () => console.log('Everycoll dashboard: http://localhost:3008'));
}
