import { categories } from './categories.mjs';
import { enrichForKeywords, enrichVideo, keywordView, presentEnrichedCountry, rankCountryChart } from './chart.mjs';
import { collectKeywords, presentStoredKeyword } from './collected-keywords.mjs';
import { matchChartKeywords } from './recommendations.mjs';
import { parseVideoFormat } from '../worker/youtube-format.mjs';

const bands = new Map([
  ['lt10k', [0, 10_000]],
  ['10k-100k', [10_000, 100_000]],
  ['100k-1m', [100_000, 1_000_000]],
  ['gte1m', [1_000_000, Infinity]],
]);
const choices = {
  subscribers: new Set([...bands.keys(), 'unknown']),
  minViews: new Set(['100000', '1000000', '10000000']),
  days: new Set(['7', '30', '90']),
  category: new Set(categories.map(category => category.id)),
  withSubscribers: new Set(['1']),
};

export function parseChartFilters(searchParams) {
  const values = {};
  for (const [name, options] of Object.entries(choices)) {
    const supplied = searchParams.getAll(name);
    if (supplied.length > 1 || (supplied.length === 1 && !options.has(supplied[0]))) {
      throw Object.assign(new Error('invalid_filters'), { code: 'invalid_filters' });
    }
    values[name] = supplied[0] ?? null;
  }
  return {
    format: parseVideoFormat(searchParams),
    subscribers: values.subscribers,
    minViews: values.minViews && Number(values.minViews),
    days: values.days && Number(values.days),
    category: values.category,
    withSubscribers: values.withSubscribers === '1',
  };
}

function matchesSubscribers(stat, band) {
  if (!band) return true;
  if (band === 'unknown') return stat.status === 'hidden' || stat.status === 'unavailable';
  if (stat.status !== 'public' || !Number.isSafeInteger(stat.count)) return false;
  const [minimum, maximum] = bands.get(band);
  return stat.count >= minimum && stat.count < maximum;
}

export async function selectChartVideos(country, filters, readStats, enrich = enrichVideo) {
  const observed = Date.parse(country.observedAt);
  const candidates = country.videos.filter(video => {
    if (filters.minViews && !(Number(video.views) >= filters.minViews)) return false;
    if (!filters.days) return true;
    const age = observed - Date.parse(video.publishedAt);
    return age >= 0 && age <= filters.days * 86_400_000;
  }).map(enrich).filter(video => (!filters.category || video.category.id === filters.category) &&
    (!filters.format || video.format.id === filters.format));

  let selected = candidates;
  let oldest = null;
  let newest = null;
  if (filters.subscribers || filters.withSubscribers) {
    const ids = [...new Set(candidates.map(video => video.channelId).filter(Boolean))];
    const stats = ids.length ? await readStats(ids) : new Map();
    const times = Array.from(stats.values(), stat => Date.parse(stat.observedAt)).filter(Number.isFinite);
    if (times.length) {
      oldest = new Date(Math.min(...times)).toISOString();
      newest = new Date(Math.max(...times)).toISOString();
    }
    selected = candidates.map(video => ({
      ...video, subscriberStats: stats.get(video.channelId) ?? { status: 'unavailable', count: null, observedAt: null },
    })).filter(video => matchesSubscribers(video.subscriberStats, filters.subscribers));
  }
  return { selected, subscriberStatsOldestAt: oldest, subscriberStatsNewestAt: newest };
}

// With keywords set, the answer is the keyword list: only the videos it cites, and
// words read only from the videos a keyword can come from.
export async function filterChart(source, filters, readStats, { includeCollected = false, keywords = false } = {}) {
  const country = rankCountryChart(source);
  const { selected, ...timing } = await selectChartVideos(country, filters, readStats, keywords ? enrichForKeywords : enrichVideo);
  const matches = matchChartKeywords(selected);
  const result = presentEnrichedCountry(country, selected, matches);
  const filtered = filters.subscribers || filters.minViews || filters.days || filters.category;
  if (filtered) result.videos.forEach((video, index) => { video.filteredRank = index + 1; });
  if (includeCollected) {
    result.collectedKeywords = !filtered && !filters.format && Array.isArray(country.storedKeywords)
      ? country.storedKeywords.map(presentStoredKeyword)
      : collectKeywords(selected, matches.collectionSeeds());
  }
  const chart = { ...result, unfilteredVideoCount: country.videos.length, ...timing };
  return keywords ? keywordView(chart) : chart;
}
