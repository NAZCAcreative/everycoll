import { createHash } from 'node:crypto';
import { catalog, rankCountryChart } from './chart.mjs';
import { classifyVideo } from './categories.mjs';
import { extractKeywords, summarizeCategoryKeywords } from './keywords.mjs';
import { parseChartFilters, selectChartVideos } from './chart-filters.mjs';
import { getChannelStats } from './channel-stats.mjs';

const fold = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase();
const invalid = () => Object.assign(new Error('Invalid page'), {code:'invalid_page'});

export function parseRankingPage(params) {
  for (const key of ['page','pageSize','q','edition']) if (params.getAll(key).length > 1) throw invalid();
  const number = params.get('page') ?? '1', size = params.get('pageSize') ?? '20';
  if (!/^[1-9]\d{0,8}$/.test(number) || !['20','50','100'].includes(size)) throw invalid();
  return {page:Number(number), size:Number(size), term:fold((params.get('q') ?? '').trim()),
    edition:params.get('edition'), filters:parseChartFilters(params)};
}

function originCounts(videos) {
  const counts = {country:0,category:0,channel:0};
  for (const {chartOrigin} of videos) {
    const type = chartOrigin?.type;
    if (type === 'channelFeed' || type === 'channelSearch') counts.channel++;
    else if (type === 'category' || chartOrigin?.sourceType === 'category') counts.category++;
    else if (!type || type === 'country' || type === 'regional') counts.country++;
  }
  return counts;
}

export function createSnapshotPageReader(readSnapshot) {
  const pages = new WeakMap();
  return async (day, code, options, readFormats, scopeCountries) => {
    const record = await readSnapshot(day, code);
    await record.includeFormats(code, readFormats, scopeCountries);
    const source = record.sources.get(code) ?? {...catalog.countries.find(market => market.code === code),
      archiveDate:record.archiveDate, status:'missing', observedAt:null, videos:[]};
    if (!pages.has(source)) pages.set(source, createRankingPages(source));
    return {archiveDate:record.archiveDate, availableDates:record.availableDates, country:await pages.get(source)(options)};
  };
}

export function createRankingPages(source, {details, readStats = getChannelStats} = {}) {
  const {videos:ordered,storedKeywords, ...country} = rankCountryChart(source);
  const videos = ordered.map(v => ({...v, category:classifyVideo(v)}));
  const categoryOriginCount = videos.filter(v => v.chartOrigin?.type === 'category').length;
  const population = catalog.countries.find(market => market.code === country.code)?.population ?? null;
  const edition = createHash('sha256').update(JSON.stringify([source.code,source.archiveDate,source.observedAt,
    source.expandedChart?.updatedAt, videos.map(v => [v.videoId,v.rank,v.format.id])])).digest('base64url');
  const byFormat = new Map();
  function formatList(format) {
    if (!byFormat.has(format)) {
      const list = format ? videos.filter(v => v.format.id === format) : videos;
      const categories = {};
      for (const v of list) categories[v.category.id] = (categories[v.category.id] ?? 0) + 1;
      byFormat.set(format,{list,categories,origins:originCounts(list)});
    }
    return byFormat.get(format);
  }
  const keywords = new Map();
  function terms(v) {
    if (!keywords.has(v.rank)) keywords.set(v.rank, extractKeywords(v));
    return keywords.get(v.rank);
  }
  return async function page({page, size, term, filters, edition:expected}) {
    if (expected && expected !== edition) throw Object.assign(new Error('Edition changed'), {code:'chart_changed'});
    const group = formatList(filters.format);
    const filtered = !!(filters.minViews || filters.days || filters.category || filters.subscribers);
    let selected = group.list, timing = {};
    if (filtered || filters.withSubscribers) {
      const result = await selectChartVideos({...country,videos:selected}, filters, readStats, v => v);
      selected = filtered ? result.selected.map((v,i) => ({...v,filteredRank:i+1})) : result.selected;
      timing = {subscriberStatsNewestAt:result.subscriberStatsNewestAt,subscriberStatsOldestAt:result.subscriberStatsOldestAt};
    }
    const matches = term ? selected.filter(v => fold(v.title).includes(term) || fold(v.channel).includes(term) ||
      terms(v).some(k => fold(k.text).includes(term))) : selected;
    const number = Math.min(page, Math.max(1,Math.ceil(matches.length / size)));
    const visible = matches.slice((number-1)*size,number*size), top = selected.slice(0,3);
    const wanted = [...new Map([...visible,...top].map(v=>[v.rank,v])).values()];
    const records = details ? await details(wanted.map(v=>v.rank)) : wanted;
    const rows = new Map(records.map(v => [v.rank,v]));
    const result = new Map(wanted.map(v => {
      const original = rows.get(v.rank);
      if (!original || original.videoId !== v.videoId) throw Object.assign(new Error('Edition changed'),{code:'archive_page_changed'});
      const {tags,topicDetails,...fields} = original;
      const formatDetails = v.formatCheckedAt ? {duration:v.duration,embedWidth:v.embedWidth,embedHeight:v.embedHeight,
        formatCheckedAt:v.formatCheckedAt} : {};
      return [v.rank,{...fields,...formatDetails,...(v.topicCheckedAt && {topicCheckedAt:v.topicCheckedAt}),
        format:v.format,overallRank:v.overallRank,formatRank:v.formatRank,category:v.category,
        keywords:terms(v), ...(v.filteredRank && {filteredRank:v.filteredRank}), ...(v.subscriberStats && {subscriberStats:v.subscriberStats})}];
    }));
    return {...country,population,...timing, videos:visible.map(v => result.get(v.rank)), spotlight:top.map(v => result.get(v.rank)),
      categoryKeywords:filters.category && !term ? summarizeCategoryKeywords(selected.map(v=>({...v,keywords:terms(v)}))) : {},
      pageInfo:{page:number,pageSize:size,total:matches.length,selectedCount:selected.length,edition,
        categoryCounts:group.categories, categoryOriginCount, origins:filtered ? originCounts(selected) : group.origins}};
  };
}
