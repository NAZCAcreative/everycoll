import assert from 'node:assert/strict';
import test from 'node:test';
import { configuration } from '../worker/config.mjs';
import { fetchSnapshot } from '../worker/sources.mjs';
import { topicBatch, topicById, topicJob, videoTopics } from '../worker/youtube-topics.mjs';
import { createLiveTopicReader } from '../dashboard/live.mjs';
import { presentTopicChart } from '../dashboard/chart.mjs';
import { archiveTopicMarket, presentArchiveTopic, topicPreview } from '../dashboard/archive-topics.mjs';
import { youtubeKeywordRows } from '../worker/youtube-keywords.mjs';
import { topicEvidence } from '../worker/regional-topics.mjs';

const end = '2026-11-29T00:00:00.000Z';
const reply = (items, nextPageToken) => ({ fetched_at: end, http_status: 200, payload: { items, nextPageToken } });
const topics = (...pages) => ({ topicCategories: pages.map(page => 'https://en.wikipedia.org/wiki/' + page) });
const video = (id, views = 20, restriction) => ({ id, snippet: { title: id, categoryId: '10', publishedAt: '2026-11-23T00:00:00Z' },
  statistics: { viewCount: String(views) }, status: { privacyStatus: 'public' }, contentDetails: { regionRestriction: restriction } });

test('the full collector creates independent twenty-video publication jobs for all twenty subjects and all ten countries', () => {
  const { jobs } = configuration({ EVERYCOLL_PLATFORMS: 'youtube' });
  assert.equal(jobs.filter(j => j.source === 'most_popular').length, 10);
  const topics = jobs.filter(j => j.source === 'category_top');
  assert.equal(topics.length, 200);
  assert.equal(new Set(topics.map(j => j.country + '/' + j.key)).size, 200);
  assert.equal(new Set(videoTopics.map(t => t.label)).size, 20);
  assert.ok(topics.every(j => j.limit === 20));
  assert.equal(topics.filter(j=>j.params.localChannelSearch).length,40);
  assert.deepEqual([...new Set(topics.filter(j=>j.params.localChannelSearch).map(j=>j.country))].sort(), ['ID','IN','JP','KR','TH']);
  assert.deepEqual(['gaming','music','travel','education'].map(id => topicById.get(id).genre), ['20','10','19','27']);
});

test('official order and ranks survive pagination; additional videos have country chart evidence, visibility and the right genre', async () => {
  const batch = topicBatch(), calls = [];
  const request = async url => {
    const p = url.searchParams;
    if (p.has('videoCategoryId')) {
      calls.push('chart-' + p.get('regionCode'));
      assert.match(p.get('fields'), /snippet\([^)]*tags/);
      assert.equal(p.get('videoCategoryId'), '10');
      if (!p.has('pageToken')) return reply([video('native'), video('native'), ...Array.from({ length: 48 }, (_, i) => video('a' + i))], 'more');
      return reply(Array.from({ length: 49 }, (_, i) => video('n' + i)));
    }
    if (url.pathname.endsWith('/videoCategories')) return reply([]);
    assert.ok(p.has('chart'));
    const code = p.get('regionCode');
    calls.push('national-' + code);
    return reply([video('native'), { ...video('private'), status: { privacyStatus: 'private' } },
      { ...video('sports'), snippet: { title: 'sports', categoryId: '17' } },
      ...[video(code + '-local', 1), video('blocked', 90, { allowed: ['US'] }), video('shared', 9_000_000)]
        .map(v => ({ ...v, topicDetails: topics('Music') }))]);
  };
  const env = { YOUTUBE_API_KEY: 'test-key' };
  const [national] = configuration({ EVERYCOLL_PLATFORMS: 'youtube', EVERYCOLL_COUNTRIES: 'KR' }).jobs;
  await fetchSnapshot(national, env, request, batch);
  const get = async country => (await fetchSnapshot(topicJob(country, topicById.get('music')), env, request, batch,{fullTopicPool:true}))
    .items.filter(v => v.kind === 'video');
  const kr = await get('KR');
  const us = await get('US');
  assert.deepEqual(kr.map(v => v.position), Array.from({ length: 100 }, (_, i) => i + 1));
  assert.deepEqual(kr.slice(-2).map(v => v.external_id), ['KR-local', 'shared']);
  assert.deepEqual(us.slice(-3).map(v => v.external_id), ['US-local', 'blocked', 'shared']);
  assert.equal(new Set(kr.map(v => v.external_id)).size, 100);
  assert.deepEqual(kr[1].attributes.chartOrigin, { type: 'category', categoryId: '10', country: 'KR', label: '음악', rank: 3,
    categorySource: 'chartAndGenre', basis: '공식 분야 차트와 등록 장르 일치' });
  assert.deepEqual(kr.at(-1).attributes.chartOrigin, { type: 'regional', country: 'KR', sourceType: 'country', rank: 6,
    categorySource: 'youtubeTopic', basis: 'YouTube 주제 ‘Music’ · 등록 장르 일치' });
  assert.deepEqual(calls, ['national-KR','chart-KR','chart-KR','chart-US','chart-US','national-US']);
});

test('a cross-genre topic gets both regional pages, keywords and evidence from the requested country in one batch', async () => {
  const titles = { KR: '서울 만두', US: 'Texas Barbecue' };
  const pages = [];
  const get = createLiveTopicReader(() => 'test-key', () => Date.parse(end), async url => {
    const p = url.searchParams;
    if (url.pathname.endsWith('/channels') && p.get('part')==='snippet') return Response.json({
      items:p.get('id').split(',').map(id=>({id,snippet:{country:id.slice(2,4)}}))});
    if (['/videoCategories','/search','/channels'].some(path => url.pathname.endsWith(path))) return Response.json({ items: [] });
    assert.equal(p.get('chart'), 'mostPopular');
    if (p.has('videoCategoryId')) return Response.json({items: []});
    const country = p.get('regionCode');
    assert.ok(Object.hasOwn(titles, country));
    const offset = p.has('pageToken') ? 50 : 0;
    pages.push([country, offset]);
    return Response.json({ items: Array.from({ length: 50 }, (_, i) => {
      const item = video(country + String(offset + i).padStart(9, '0'));
      item.snippet.title = titles[country];
      item.snippet.tags = [item.snippet.title];
      item.contentDetails.duration = i % 2 ? 'PT6M' : 'PT1M';
      item.player = { embedWidth: 360, embedHeight: 640 };
      item.snippet.channelId = 'UC' + item.id.padEnd(22,'x');
      item.topicDetails = { topicCategories: ['https://en.wikipedia.org/wiki/Food'] };
      return item;
    }), ...(!offset && { nextPageToken: 'next' }) });
  });
  const charts = await Promise.all(['KR', 'US'].map(country => get(country, topicById.get('food'))));
  for (const chart of charts) {
    assert.deepEqual(pages.filter(([code]) => code === chart.code).map(([, offset]) => offset), [0, 50]);
    assert.equal(chart.videos.length, 100);
    assert.deepEqual(chart.regionalTopicCoverage, { total: 100, withTopics: 100, withSubject: 100 });
    assert.ok(chart.videos.every(v => v.videoId.startsWith(chart.code)));
    const keyword = chart.keywords.find(k => k.term === titles[chart.code]);
    assert.equal(keyword.videoCount, 100);
    assert.ok(keyword.evidence.every(e => chart.videos[e.rank - 1].title === keyword.term));
    const shorts = await get(chart.code, topicById.get('food'), 'shorts');
    assert.equal(shorts.videos.length, 50);
    assert.equal(shorts.keywords.find(k => k.term === titles[chart.code]).videoCount, 50);
    assert.equal(pages.filter(([country]) => country === chart.code).length, 2);
  }
});

test('unavailable charts can return honestly short lists, real provider failures are retryable and live reads coalesce', async () => {
  const calls = [];
  let denied = true;
  const get = createLiveTopicReader(() => 'test-key', () => Date.parse(end), async url => {
    const p = url.searchParams;
    if (url.pathname.endsWith('/search') || url.pathname.endsWith('/channels')) return Response.json({items:[]});
    if (p.has('videoCategoryId')) return Response.json({ error: { errors: [{ reason: 'videoChartNotFound' }] } }, { status: 400 });
    if (p.has('chart')) {
      calls.push(p.get('regionCode'));
      if (denied) { denied = false; return Response.json({ error: { errors: [{ reason:'quotaExceeded' }] } }, { status: 403 }); }
      return Response.json({ items: [] });
    }
    assert.ok(url.pathname.endsWith('/videoCategories'));
    return Response.json({ items: [] });
  });
  const topic = topicById.get('travel');
  await assert.rejects(get('KR',topic), { code: 'source_quota' });
  const [a,b] = await Promise.all([get('KR',topic), get('KR',topic)]);
  assert.equal(a,b);
  assert.equal(a.videoTarget,100);
  assert.deepEqual(a.videos, []);
  assert.deepEqual(a.keywords, []);
  assert.deepEqual(a.keywordCounts, Object.fromEntries(videoTopics.map(({id}) => [id,0])));
  assert.deepEqual(calls, ['KR','KR']);
});

test('old title-only topic snapshots and live title/tag snapshots produce scoped, grounded keyword lists', () => {
  const videos = Array.from({length:100}, (_, i) => ({ rank:i + 1, title:'Coral Reef | Lagoon ' + i,
    channelId:'channel-' + i, videoId:'reef-' + i }));
  const chart = { topic:'travel', status:'succeeded', videos };
  const original = presentTopicChart(chart);
  assert.equal(original.keywords.length,100);
  assert.deepEqual(original.keywordCounts,{travel:100});
  assert.ok(original.keywords.every(k => k.evidence.every(e => e.source === 'title')));
  const updated = videos.map(v => ({ ...v, tags:['Submarine Expedition'] }));
  const fresh = presentTopicChart({ ...chart,videos:updated });
  const tag = fresh.keywords.find(k => k.term === 'Submarine Expedition');
  assert.equal(tag.channelCount,100);
  assert.equal(tag.tagCount,100);
  assert.deepEqual(tag.videoRanks, videos.map(v => v.rank));
  const saved = youtubeKeywordRows(updated,'category_top');
  assert.deepEqual(saved.map(k => [k.term,k.evidence]), fresh.keywords.map(k => [k.term,k.evidence]));
  const sparse = presentTopicChart({ topic:'music',status:'succeeded',videos:[{rank:1,title:'Coral Reef'}] });
  assert.ok(sparse.keywords.length > 0 && sparse.keywords.length < 100);
  assert.ok(!sparse.keywords.some(k => k.term === tag.term));
  const mixed = presentTopicChart({topic:'travel',status:'succeeded',videos:[
    {rank:1,title:'Rio de Janeiro',tags:['Can','de','com','Rio de Janeiro']},
    {rank:2,title:'Can',tags:['de']},
  ]});
  assert.ok(mixed.keywords.some(k => k.term === 'Rio de Janeiro'));
  assert.ok(!mixed.keywords.some(k => ['can','de','com'].includes(k.term.toLowerCase())));
});

test('a failed official category remains distinct from zero and can recover without hiding the other live charts', async () => {
  let at = Date.parse(end), down = true;
  const get = createLiveTopicReader(() => 'key', () => at, async url => {
    if (down && url.searchParams.get('videoCategoryId') === '20') return Response.json({}, {status:503});
    return Response.json({items:[]});
  });
  const first = await get('KR',topicById.get('music'),'shorts');
  assert.equal(first.counts.music,0);
  assert.equal(first.counts.gaming,undefined);
  assert.equal((await get('KR',topicById.get('gaming'),'shorts')).status,'failed');
  at += 16_000;
  down = false;
  assert.equal((await get('KR',topicById.get('gaming'),'shorts')).counts.gaming,0);
});

test('each format has its publication limit, country, source ranks and keyword evidence across the whole topic menu', async () => {
  const game = (videoId, rank, duration) => ({ videoId, title: 'Arena Championship', rank, publishedAt: end, duration,
    embedWidth: 360, embedHeight: 640, categoryId: '20', channelId: videoId, topicDetails: topics('Video_game'),
    chartOrigin: { type: 'category', country: 'KR', categoryId: '20', rank } });
  const first = Array.from({length:100}, (_,i) => ({...game('long'+String(i).padStart(7,'0'), i+1,'PT10M'),views:String(500+i),channelId:'UC'+String(i).padStart(22,'0')}));
  const late = game('late-short', 105, 'PT1M');
  const candidates = [...first, late, { ...late, observedAt: '2026-11-27T23:00:00Z', videoId: 'other-day' },
    { ...late, videoId: 'foreign', chartOrigin: { ...late.chartOrigin, country: 'US' } }];
  const regional = [late, game('local-short', 17, 'PT30S'), { ...game('uncertain', 24), embedWidth: null },
    { ...game('sport', 33, 'PT1M'), categoryId: '17', title: 'Basketball', topicDetails: topics('Basketball'), chartOrigin: { type: 'country', rank: 33 } }];
  const record = { archiveDate: '2026-11-29', sources: new Map([['KR', { code:'KR', observedAt:end, status:'succeeded', videos:regional }]]) };
  const run = { status:'succeeded', observedAt:end, evidenceVersion:2 };
  const market = await archiveTopicMarket({ code:'KR', archiveDate:record.archiveDate, topics:{
    gaming:{ ...run, videos:candidates }, sports:{ ...run, videos:[] }, travel:{ status:'failed', videos:[] } } }, record, async videos => videos);
  assert.deepEqual(market('gaming').videos.map(v => v.videoId), first.map(v => v.videoId));
  const shorts = market('gaming','shorts');
  assert.deepEqual(shorts.videos.map(v => [v.videoId, v.rank, v.chartOrigin.rank]), [['late-short',1,105],['local-short',2,17]]);
  assert.deepEqual(shorts.formatCounts, {all:100,shorts:2,video:20,unknown:1});
  assert.deepEqual(shorts.counts, {gaming:2,sports:1});
  assert.equal(shorts.unfilteredVideoCount,103);
  assert.equal(shorts.keywordCounts.sports,market('sports','shorts').keywords.length);
  assert.ok(shorts.keywords.length && shorts.keywords.every(k => k.videoRanks.every(r => shorts.videos[r-1]?.format.id === 'shorts')));
  assert.deepEqual(market('gaming','unknown').videos.map(v => v.videoId),['uncertain']);
  assert.deepEqual(market('gaming','video').counts,{gaming:20,sports:0});
  assert.equal(market('travel','shorts').status,'failed');
  assert.equal(market('food','shorts').status,'missing');
});

test('the collector retains original pages past its combined edition and live Shorts can use those positions', async () => {
  const job = topicJob('KR',topicById.get('music'));
  const request = async url => {
    const params = url.searchParams;
    if (!params.has('videoCategoryId')) return reply([]);
    const start = Number(params.get('pageToken') || 0);
    return reply(Array.from({length:start === 100 ? 1 : 50}, (_, i) => {
      const item = video('track'+String(i+start).padStart(6,'0'));
      item.snippet.channelId='UC'+String(i+start).padStart(22,'0');
      item.contentDetails.duration = start === 100 ? 'PT30S' : 'PT5M';
      return item;
    }), start < 100 ? String(start+50) : undefined);
  };
  const saved = await fetchSnapshot(job,{YOUTUBE_API_KEY:'fixture'},request);
  assert.equal(saved.items.filter(item => item.kind === 'video').length,20);
  assert.equal(saved.responses.find(p => p.response_key === 'chart:3').payload.items[0].id,'track000100');
  const live = await fetchSnapshot(job,{YOUTUBE_API_KEY:'fixture'},request,topicBatch(),{fullTopicPool:true});
  assert.equal(live.items.filter(item => item.kind === 'video').at(-1).attributes.chartOrigin.rank,101);
});

test('the scheduled edition ranks all confirmed sources before its limit and preserves the original search position', async () => {
  const channel='UC'+'x'.repeat(22), high=video('local000001',1000000), low=video('chart000001',10);
  high.snippet={...high.snippet,categoryId:'22',channelId:channel,title:'한국 여행',publishedAt:end};
  high.topicDetails=topics('Tourism'); high.contentDetails.duration='PT9M';
  low.snippet.categoryId='19';
  const job={...topicJob('KR',topicById.get('travel')),limit:1};
  const read=async url=>{
    const p=url.searchParams;
    if (url.pathname.endsWith('/search')) return reply(p.get('order')==='viewCount'?[{id:{videoId:'missing0001'}},{id:{videoId:high.id}}]:[]);
    if (url.pathname.endsWith('/channels')) return reply(p.get('id')===channel?[{id:channel,snippet:{country:'KR'}}]:[]);
    if (p.has('id')) return reply([high]);
    return reply(p.get('videoCategoryId')==='19'?[low]:[]);
  };
  const snapshot=await fetchSnapshot(job,{YOUTUBE_API_KEY:'fixture'},read);
  const rows=snapshot.items.filter(i=>i.kind==='video');
  assert.deepEqual(rows.map(v=>[v.external_id,v.position,v.position_basis,v.attributes.chartOrigin.rank,v.attributes.statisticsObservedAt]),
    [[high.id,1,'sample_views',2,end]]);
});

test('identical historical supplements are rebuilt from each market and observation day, including its keywords, counts and briefing preview', () => {
  const oldIds = ['worldwide', 'both-markets'];
  const raw = {
    status: 'succeeded', topic: 'food', archiveDate: '2026-11-29', scheduledFor: end, observedAt: end,
    counts: { food: 2, travel: 1 }, keywordCounts: { food: 1, travel: 1 }, legacyEntries: {
      food: oldIds.map(id => [id, 'views']), travel: [['worldwide', 'views']],
    },
    videos: oldIds.map((videoId, i) => ({ videoId, rank: i + 1, title: 'Worldwide Special', chartOrigin: { type: 'views' } })),
    storedKeywords: [{ term: 'Worldwide Special', evidence: [{ rank: 1 }] }],
  };
  const titles = { KR: '서울 레시피', US: 'Alpine Cooking' };
  const markets = new Map(Object.entries(titles).map(([code, title]) => [code, {
    code, status: 'succeeded', observedAt: end, videos: [
      { videoId: code, rank: 7, title, tags: [title], views: 123, categoryId: '22', channelId: code, topicDetails: topics('Food'), chartOrigin: { type: 'country', rank: 7 } },
      { videoId: 'both-markets', rank: 22, title: 'Island Street Food', categoryId: '22', topicDetails: topics('Food'), chartOrigin: { type: 'category', label: '브이로그', rank: 9 } },
      { videoId: 'only-travel', rank: 28, title: 'Hiking trails', categoryId: '19', topicDetails: topics('Tourism') },
      { videoId: 'worldwide', rank: 27, title: 'Worldwide Special #Food', tags: ['food'], categoryId: '26', topicDetails: topics('Music') },
      { videoId: 'unrelated-game', rank: 29, title: 'Cooking in Minecraft', tags: ['street food'], categoryId: '20' },
    ],
  }]));
  const record = { archiveDate: raw.archiveDate, scheduledFor: end, sources: markets };
  for (const [code, title] of Object.entries(titles)) {
    const scoped = presentArchiveTopic({ ...raw, code }, record);
    assert.deepEqual(scoped.videos.map(v => [v.videoId, v.rank, v.chartOrigin.rank]), [[code, 1, 7], ['both-markets', 2, 9]]);
    assert.ok(scoped.videos.every(v => v.chartOrigin.country === code));
    assert.deepEqual(scoped.counts, { food: 2, travel: 1 });
    assert.equal(scoped.keywordCounts.food, scoped.keywords.length);
    const localTerm = scoped.keywords.find(k => k.term === title);
    assert.equal(localTerm.performance.sampleSize, 1);
    assert.equal(localTerm.performance.medianViews, 123);
    assert.ok(!scoped.keywords.some(k => k.term === 'Worldwide Special'));
    const preview = topicPreview(scoped);
    assert.deepEqual(preview.keywords.map(k => k.term), scoped.keywords.slice(0,3).map(k => k.term));
    assert.ok(preview.keywords.every(k => preview.videos.some(v => v.rank === k.bestRank)));
  }
  const delayed = presentArchiveTopic({ ...raw, code: 'KR', scheduledFor: '2026-11-28T00:00:00Z' }, record);
  assert.equal(delayed.regionalObservedAt, markets.get('KR').observedAt);
  assert.equal(delayed.videos.length, 2);
  for (const wrong of [{ ...record, archiveDate: '2026-11-28' },
    { ...record, sources: new Map([['KR', { ...markets.get('KR'), observedAt: '2026-11-28T00:00:00Z' }]]) },
    { ...record, sources: new Map([['US', markets.get('US')]]) }, undefined]) {
    const empty = presentArchiveTopic({ ...raw, code: 'KR' }, wrong);
    assert.deepEqual(empty.videos, []);
    assert.deepEqual(empty.keywords, []);
    assert.equal(empty.counts.food, 0);
  }
  const partial = { ...raw, code: 'KR', topic: 'travel', legacyEntries: { travel: [['official', 'category'], ['worldwide', 'views']] },
    videos: [{ videoId: 'official', title: 'Local guide', categoryId: '19', rank: 1, chartOrigin: { type: 'category', rank: 2 } }, raw.videos[0]] };
  assert.deepEqual(presentArchiveTopic(partial, record).videos.map(v => [v.videoId, v.chartOrigin.type]),
    [['official', 'category'], ['only-travel', 'regional']]);
  assert.deepEqual(presentArchiveTopic(partial).videos.map(v => v.videoId), ['official']);
});

test('topic membership requires video-level evidence and preserves the distinction between a genre, a chart and a search hit', () => {
  const evidence = (id, video, official) => topicEvidence(topicById.get(id), video, official);
  const drama = { title: '20년째 국수 2천원 받는 국숫집 #숏드라마 #맛집', categoryId: '26',
    tags: ['메이크업', '뷰티'], topicDetails: topics('Food', 'Lifestyle_(sociology)') };
  assert.equal(evidence('beauty', drama), null);
  assert.equal(evidence('food', drama), null);
  assert.equal(evidence('food', { title: '강아지 생일 #Food', topicDetails: topics('Food', 'Pet') }), null);
  assert.equal(evidence('food', { title: 'Homebody in New York | Errands, trips & cooking', topicDetails: topics('Food') }), null);
  assert.match(evidence('food', { title: '무조림 레시피', topicDetails: topics('Food') }).basis, /제목 ‘무조림’/u);
  assert.equal(evidence('business', { title: 'Inside Out', categoryId: '10', topicDetails: topics('Music') }), null);
  assert.equal(evidence('food', { title: '#food', topicDetails: { topicCategories: ['https://example.org/wiki/Food',
    'https://en.wikipedia.org/wiki/Other/Food', 'https://en.wikipedia.org/wiki/Food_industry'] } }), null);
  assert.equal(evidence('fitness', { title: 'Strength training', topicDetails: { relevantTopicIds: ['/m/027x7n'] } }).categorySource, 'youtubeTopic');
  assert.equal(evidence('education', { categoryId: '27', topicDetails: topics('Vehicle') }, true), null);
  assert.equal(evidence('technology', { categoryId: '27', topicDetails: topics('Technology') }, true).categorySource, 'youtubeTopic');
  assert.equal(evidence('education', { categoryId: '22', topicDetails: topics('Knowledge') }), null);
  assert.equal(evidence('music', { categoryId: '10' }), null);
  assert.equal(evidence('sports', { categoryId: '20', topicDetails: topics('Sports_video_game') }), null);
  assert.equal(evidence('sports', { categoryId: '22', topicDetails: topics('Basketball') }), null);
  assert.equal(evidence('sports', { categoryId: '22', topicDetails: topics('Basketball') }, true).categorySource, 'youtubeTopic');
  for (const [id, page, headline] of [
    ['food','Food','อาหาร สูตรอาหาร'], ['fashion','Fashion','phối đồ mùa đông'], ['beauty','Cosmetics','冬のメイク'],
    ['fitness','Physical_fitness','शुरुआती कसरत'], ['business','Business','නව ආර්ථික ප්‍රතිපත්ති'], ['hobby','Hobby','уроки вязания'],
  ]) {
    assert.ok(evidence(id, { title: headline, topicDetails: topics(page) })?.basis.includes('제목'), id);
    assert.equal(evidence(id, { title: headline, tags: [headline] }), null);
    assert.equal(evidence(id, { title: 'Daily vlog', tags: [headline], topicDetails: topics(page) }), null);
  }
});

test('a previously full official chart rechecks every row and removes stale keywords from charts and briefs', () => {
  const entries = Array.from({length:100}, (_,i) => ['item' + i, 'category', {
    title: i ? 'Coral Reef' : 'Inside Out', categoryId: i ? '28' : '10', topicDetails: topics(i ? 'Technology' : 'Music') }]);
  const raw = { code: 'KR', topic: 'technology', status:'succeeded', archiveDate:'2026-11-29', observedAt:end, counts:{technology:100},
    keywordCounts: {technology:100}, legacyEntries:{technology:entries},
    videos:entries.map(([videoId,,fields],i) => ({...fields,videoId,rank:i+1,chartOrigin:{type:'category',rank:i+1}})),
    storedKeywords:[{term:'Inside Out',rank:1,bestRank:1,evidence:[{rank:1}]}] };
  const chart = presentArchiveTopic(raw);
  assert.equal(chart.counts.technology,99);
  assert.deepEqual([chart.videos[0].rank,chart.videos[0].chartOrigin.rank],[1,2]);
  assert.ok(chart.videos.every(v => v.chartOrigin.country === 'KR' && v.chartOrigin.categorySource === 'youtubeTopic'));
  assert.ok(chart.keywords.length && chart.keywords.every(k => k.term !== 'Inside Out'));
  assert.ok(topicPreview(chart).videos.every(v => v.categoryBasis && v.videoId !== 'item0'));
  const other = presentArchiveTopic({...raw,topic:'music',videos:[]});
  assert.equal(other.counts.technology,99);
});
