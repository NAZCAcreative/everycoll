import assert from 'node:assert/strict';
import { mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { archiveTopicMarket } from '../dashboard/archive-topics.mjs';
import { localTopicArchive } from '../dashboard/local-topic-archive.mjs';
import { channelTopicSource, localChannelVideos, referenceChecks } from '../worker/channel-topics.mjs';
import { SourceError } from '../worker/http.mjs';
import { topicBatch, topicById } from '../worker/youtube-topics.mjs';

const observed = '2026-11-30T01:00:00Z';
const id = n => String(n).padStart(11, '0');
const kr = 'UC' + 'a'.repeat(22), us = 'UC' + 'b'.repeat(22);
const page = (response_key, items) => ({ response_key, fetched_at: observed, payload: { items } });
const profile = (channel, country) => ({ id: channel, snippet: { country }, contentDetails: { relatedPlaylists: { uploads: 'uploads-' + channel } } });
const video = (n, channel, title = '서울 만두 레시피') => ({ id: id(n), status: { privacyStatus: 'public' },
  snippet: { title, channelId: channel, categoryId: '26', publishedAt: '2026-11-23T01:00:00Z' },
  contentDetails: { duration: 'PT10M' }, topicDetails: { topicCategories: ['https://en.wikipedia.org/wiki/Food'] } });
const upload = (n, title, owner = kr) => ({ snippet: { title, videoOwnerChannelId: owner },
  contentDetails: { videoId: id(n), videoPublishedAt: '2026-11-23T01:00:00Z' }, status: { privacyStatus: 'public' } });

test('a topical search checks the video, registered channel country, access and observation window before either ranking', async () => {
  const topic = topicById.get('food');
  const items = [video(1, us), video(2, kr), video(3, kr, '강아지 생일 #맛집'), video(4,kr), video(5,kr), video(6,kr), video(7,kr)];
  items[3].contentDetails.regionRestriction = { blocked: ['KR'] };
  items[4].snippet.publishedAt = '2025-11-03T00:00:00Z';
  items[5].status.privacyStatus = 'private';
  items[6].snippet.publishedAt = '2026-12-01T00:00:00Z';
  const pages = [page('local:search', [1,2,3,4,5,6,7,2].map(n => ({ id: { videoId: id(n) } }))),
    page('local:videos', items.reverse()), page('local:channels', [profile(kr,'KR'),profile(us,'US')])];
  const result = localChannelVideos('KR',topic,pages);
  assert.deepEqual(result.map(r => [r.video.id,r.origin.rank,r.origin.type,r.origin.channelCountry]), [[id(2),2,'channelSearch','KR']]);
  const market = await archiveTopicMarket({code:'KR',archiveDate:'2026-11-30',topics:{food:{status:'succeeded',observedAt:observed,
    channelPages:pages,videos:[]}}}, undefined, async rows => rows);
  const chart = market('food');
  assert.deepEqual(market('food','video').videos,[]);
  assert.deepEqual(chart.videos.map(v => [v.videoId,v.rank,v.chartOrigin.rank]), [[id(2),1,2]]);
  assert.ok(chart.keywords.length && chart.keywords.every(k => k.bestRank === 1));
  const old = await archiveTopicMarket({code:'KR',archiveDate:'2026-11-29',topics:{food:{status:'succeeded',
    channelPages:pages,videos:[]}}}, undefined, async rows => rows);
  assert.deepEqual(old('food','video').videos, []);
});

test('channel upload evidence excludes the candidate, duplicate headlines, hashtags, other owners and private uploads', () => {
  const topic = topicById.get('beauty');
  const item = video(1,kr,'겨울 메이크업');
  item.topicDetails = {};
  const rows = [upload(1,item.snippet.title),upload(2,'데일리 메이크업'),upload(2,'데일리 메이크업'),upload(21,'데일리 메이크업'),
    upload(3,'겨울 스킨케어'),upload(4,'브이로그 #메이크업'),upload(5,'립스틱 메이크업',us),upload(6,'메이크업 튜토리얼')];
  rows.at(-1).status.privacyStatus = 'private';
  const pages = [page('local:search',[{id:{videoId:id(1)}}]),page('local:videos',[item]),page('local:channels',[profile(kr,'KR')]),
    page('local:uploads:'+kr,rows)];
  assert.deepEqual(localChannelVideos('KR',topic,pages), []);
  rows.push(upload(7,'여름 메이크업'));
  const [match] = localChannelVideos('KR',topic,pages);
  assert.equal(match.origin.categorySource,'channelUploads');
  assert.match(match.origin.basis,/4편 중 3편/);
  assert.deepEqual(match.origin.supportingVideos.map(v => v.videoId),[id(2),id(3)]);
  assert.deepEqual(localChannelVideos('US',topic,pages),[]);
});

test('search quota still permits fresh uploads from a verified regional channel with their real playlist position', async () => {
  const topic = topicById.get('food'), batch = topicBatch(), calls = [];
  const seed = video(12,kr), recent = video(13,kr), foreign = video(14,us);
  const region = [{video:seed,videoId:seed.id,title:seed.snippet.title,topicDetails:seed.topicDetails}];
  async function fetchPage(name, endpoint, params, pages) {
    calls.push(endpoint);
    if (endpoint === 'search') throw new SourceError('source_quota');
    const items = endpoint === 'channels' ? [profile(kr,'KR')] : endpoint === 'playlistItems' ?
      [upload(14,'Other',us),upload(13,recent.snippet.title)] : [foreign,recent];
    pages.push(page(name,items));
    return {items};
  }
  const result = await channelTopicSource('KR',topic,batch,fetchPage,region,[]);
  assert.equal(result.errorCode,'source_quota');
  assert.deepEqual(calls,['search','channels','playlistItems','videos']);
  const rows = localChannelVideos('KR',topic,result.pages);
  assert.deepEqual(rows.map(r=>[r.video.id,r.origin.type,r.origin.rank]),[[id(13),'channelFeed',2]]);
  await channelTopicSource('KR',topic,batch,fetchPage,region,[]);
  assert.equal(calls.length,4);
});

test('local topic archives keep each actual Seoul day and country separate and expire after seven days', async () => {
  const directory = await mkdtemp(path.join(tmpdir(),'everycoll-topic-test-'));
  let at = Date.parse(observed);
  const store = localTopicArchive(directory,() => at);
  const charts = [{code:'KR',topic:'food',status:'succeeded',observedAt:observed,videos:[{videoId:id(1)}]}];
  try {
    assert.equal(await store.save('US',charts,new Map()),false);
    assert.equal(await store.save('KR',charts,new Map()),true);
    assert.equal(await store.save('KR',charts,new Map()),false);
    assert.deepEqual(await store.dates('KR'),['2026-11-30']);
    assert.equal(await store.read('US','2026-11-30'),null);
    assert.equal(await store.read('KR','2026-11-29'),null);
    assert.equal((await store.read('KR','2026-11-30')).charts[0].topic,'food');
    at += 7 * 86_400_000;
    assert.equal(await store.read('KR','2026-11-30'),null);
    assert.deepEqual(await store.dates('KR'),[]);
  } finally {
    at += 8 * 86_400_000;
    await store.dates('KR');
    await rmdir(directory);
  }
});

test('travel finds a cross-genre creator through public uploads even after search quota exhaustion', async () => {
  const topic = topicById.get('travel'), batch = topicBatch(), fetched = [];
  const creators = ['UCNhofiqfw5nl-NeDJkXtPvw','UClRNDVO8093rmRTtLe4GEPw','UC9gxOp_-R78phMHmv2bW_sg'];
  const candidate = video(1,creators[2],'국경을 넘는 심야 열차');
  candidate.snippet.categoryId = '22';
  candidate.topicDetails.topicCategories = ['https://en.wikipedia.org/wiki/Tourism'];
  const unrelated = {...candidate,id:id(2),snippet:{...candidate.snippet,title:'집에서의 점심 #여행'},topicDetails:{}};
  const old = upload(3,'오래 전 여행',creators[0]);
  old.contentDetails.videoPublishedAt = '2026-08-01T00:00:00Z';
  async function read(name,endpoint,params,pages) {
    fetched.push(name);
    if (endpoint === 'search') throw new SourceError('source_quota');
    const items = endpoint === 'channels' ? creators.map((c,i)=>profile(c,i===1?'US':'KR')) :
      endpoint === 'playlistItems' ? (params.playlistId.endsWith(creators[0]) ? [old] :
        [upload(2,unrelated.snippet.title,creators[2]),upload(1,candidate.snippet.title,creators[2])]) :
      [candidate,unrelated];
    pages.push(page(name,items));
    return {items};
  }
  const result = await channelTopicSource('KR',topic,batch,read,[],[]);
  const rows = localChannelVideos('KR',topic,result.pages);
  assert.equal(result.errorCode,'source_quota');
  assert.equal(fetched.filter(n=>n.endsWith('search')).length,1);
  assert.deepEqual(rows.map(r=>[r.video.id,r.origin.discovery,r.origin.rank]),[[id(1),'reference',2]]);
  assert.deepEqual(referenceChecks('KR',topic,result.pages,new Set([creators[2]])).map(c=>c.status),
    ['no_recent_upload','country_unverified','included']);
  assert.deepEqual(localChannelVideos('US',topic,result.pages),[]);
});

test('travel uses an unrestricted view-count search and verifies uploads from unlisted local creators', async () => {
  const calls = [], topic = topicById.get('travel');
  const popular = video(1,kr,'국경을 넘는 여행기'), feed = video(2,kr,'야간 열차로 떠나는 여행');
  for (const v of [popular,feed]) v.topicDetails.topicCategories = ['https://en.wikipedia.org/wiki/Tourism'];
  const read = async (name,endpoint,p,pages) => {
    calls.push([name,p]);
    const items = name==='local:popular-search' ? [{id:{videoId:id(1)}}] : name==='local:popular-videos' ? [popular] :
      (name==='local:popular-channels'||name.startsWith('local:travel-channels:')) ? [profile(kr,'KR')] : endpoint==='playlistItems' ? [upload(2,feed.snippet.title)] :
      name.startsWith('local:travel-videos:') ? [feed] : [];
    pages.push(page(name,items)); return {items};
  };
  const {pages} = await channelTopicSource('KR',topic,topicBatch(),read,[],[]);
  const query = calls.find(([name])=>name==='local:popular-search')[1];
  assert.equal(query.order,'viewCount');
  assert.equal(query.videoCategoryId,undefined);
  assert.equal(query.regionCode,'KR');
  assert.ok(query.publishedAfter && query.publishedBefore);
  assert.deepEqual(localChannelVideos('KR',topic,pages).map(r=>[r.video.id,r.origin.discovery]),[[id(1),'viewCount'],[id(2),'discovered']]);
});

test('a tourism subject can corroborate an uploader travel tag on a vlog with an implicit title', () => {
  const topic = topicById.get('travel'), first = video(19,kr,'중앙아시아에서 보낸 48시간');
  first.snippet.categoryId = '22'; first.snippet.tags = ['중앙아시아 여행'];
  first.topicDetails.topicCategories = ['https://en.wikipedia.org/wiki/Tourism'];
  const other = {...first,id:id(20),topicDetails:{}};
  const pages = [page('local:popular-search',[first,other].map(v=>({id:{videoId:v.id}}))),
    page('local:popular-videos',[first,other]),page('local:popular-channels',[profile(kr,'KR')])];
  assert.deepEqual(localChannelVideos('KR',topic,pages).map(r=>[r.video.id,r.origin.categorySource]),[[id(19),'topicAndTag']]);
});
