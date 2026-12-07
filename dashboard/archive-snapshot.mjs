import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { catalog, compareCountryOrder, presentCountry, presentKeywordCountry } from './chart.mjs';
import { seoulDay } from './archive-date.mjs';
import { videosFromCountry } from '../worker/channel-country.mjs';
import { scheduleSlot } from '../worker/config.mjs';

const markets = new Map(catalog.countries.map(country => [country.code, country]));

export function parseArchiveCountry(params) {
  const values = params.getAll('country');
  if (!values.length) return null;
  const code = values[0].toUpperCase();
  if (values.length !== 1 || !markets.has(code)) throw Object.assign(new Error(), { code: 'invalid_country' });
  return code;
}

// Preserve cross-country ranks in video details without sending the other countries' video lists.
export function otherCountryRanks(country, sources) {
  const ids = new Set(country.videos.map(video => video.videoId).filter(Boolean));
  const matches = Object.create(null);
  for (const other of sources.values()) {
    if (other.code === country.code) continue;
    const seen = new Set();
    for (const { videoId, rank, chartOrigin } of other.videos) {
      if (!ids.has(videoId) || seen.has(videoId)) continue;
      seen.add(videoId);
      (matches[videoId] ??= []).push({ code: other.code, rank, chartOrigin });
    }
  }
  return matches;
}

export function prepareArchiveSnapshot({ countries, ...metadata }) {
  const archiveDate = metadata.archiveDate ?? countries.map(c => seoulDay(c.observedAt)).filter(Boolean).sort().at(-1) ?? null;
  const availableDates = metadata.availableDates ?? (archiveDate ? [archiveDate] : []);
  const regionalSources = new Map(), observedSources = new Map();
  for (const { expandedChart, ...country } of [...countries].sort(compareCountryOrder)) {
    const source = { ...country, archiveDate };
    regionalSources.set(source.code, source);
    if (['KR','US'].includes(source.code) && source.status === 'succeeded' && expandedChart?.videos?.length &&
        seoulDay(expandedChart.observedAt) === archiveDate) {
      const { videos, ...edition } = expandedChart;
      observedSources.set(source.code, { ...source, videos, expandedChart: edition, videoTarget: edition.target,
        observedAt: edition.observedAt, storedKeywords: null });
    } else observedSources.set(source.code, source);
  }
  const originalRegional = new Map(regionalSources);
  function verified(chart) {
    const videos = videosFromCountry(chart.videos,chart.code);
    return { ...chart, videos, countryBasis:'channelRegistration',
      ...(videos.length !== chart.videos.length && {storedKeywords:null}) };
  }
  const sources = new Map();
  for (const [code,chart] of observedSources) {
    sources.set(code,verified(chart));
    regionalSources.set(code,chart===originalRegional.get(code) ? sources.get(code) : verified(originalRegional.get(code)));
  }
  const header = { ...metadata, ...catalog, archiveDate, availableDates };
  const responses = new Map();
  const formatReads = new Map();

  async function includeFormats(code, readFormats, scope = async charts=>charts.map(verified)) {
    if (!code) return Promise.all([...sources.keys()].map(id => includeFormats(id, readFormats, scope)));
    const source = observedSources.get(code);
    if (!source?.videos.length) return;
    const previous = formatReads.get(code);
    if (previous && previous.until > Date.now()) return previous.load;
    const entry = { until: Infinity };
    const regional = originalRegional.get(code);
    entry.load = scope(regional === source ? [source] : [source,regional]).then(async charts=>{
      const [current,original] = await Promise.all(charts.map(async c=>({...c,videos:await readFormats(c.videos)})));
      sources.set(code, current);
      regionalSources.set(code, original ?? current);
      responses.clear();
      entry.until = Date.now() + 5 * 60_000;
    }).catch(error => { formatReads.delete(code); throw error; });
    formatReads.set(code, entry);
    return entry.load;
  }

  function response(code, keywords = false) {
    const kept = keywords && code ? code + '/keywords' : code;
    if (!responses.has(kept)) {
      let data;
      if (keywords && code) {
        const source = sources.get(code) ?? { ...markets.get(code), archiveDate, status: 'missing', observedAt: null, videos: [] };
        data = { ...header, country: presentKeywordCountry(source), otherRanks: {} };
      } else if (code) {
        const source = sources.get(code) ?? { ...markets.get(code), archiveDate, status: 'missing', observedAt: null, videos: [] };
        data = { ...header, country: presentCountry(source), otherRanks: otherCountryRanks(source, sources) };
      } else {
        data = { ...header, countries: [...sources.values()].map(presentCountry) };
      }
      const content = Buffer.from(JSON.stringify(data));
      const tag = '"' + createHash('sha256').update(content).digest('base64url') + '"';
      responses.set(kept, { content, tag });
    }
    return responses.get(kept);
  }

  return { archiveDate, availableDates, sources, regionalSources, expires: Date.parse(metadata.validUntil), response, includeFormats };
}

export function createLatestArchiveReader(file, refresh, refreshInterval, now = Date.now) {
  let cached, reading;
  async function readLocal() {
    try {
      const info = await stat(file);
      const version = info.size + '-' + info.mtimeMs;
      if (cached?.version !== version) {
        const data = JSON.parse(await readFile(file, 'utf8'));
        cached = { ...prepareArchiveSnapshot(data), version, modifiedAt: info.mtimeMs, hasDates: Array.isArray(data.availableDates) };
      }
      return cached;
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
      throw Object.assign(new Error('Could not read the ranking snapshot', { cause: error }), { code: 'rankings_unavailable' });
    }
  }
  function currentFile() {
    reading ??= readLocal().finally(() => { reading = null; });
    return reading;
  }
  function expired(record) {
    return Number.isFinite(record.expires) && record.expires <= now();
  }
  return async function latest(day) {
    let record = await currentFile();
    if (record && !expired(record)) {
      const time = now();
      const slot = scheduleSlot(new Date(time));
      const dueDay = seoulDay(slot.toISOString());
      const wantsNewDay = (!day || day === dueDay) && (!record.archiveDate || record.archiveDate < dueDay);
      const predatesCollection = wantsNewDay && record.modifiedAt < slot.getTime();
      if (record.hasDates && !predatesCollection && time - record.modifiedAt <= refreshInterval) return record;
      const updating = refresh();
      if ((!day && !wantsNewDay) || (day && (record.archiveDate === day || record.availableDates.includes(day)))) return record;
      // A newer date may only appear in the index being refreshed.
      await updating;
    } else {
      await refresh();
    }
    record = await currentFile();
    if (!record) throw Object.assign(new Error('Missing snapshot'), { code: 'rankings_unavailable' });
    if (expired(record)) throw Object.assign(new Error('Expired snapshot'), { code: 'rankings_expired' });
    return record;
  };
}
