import test from 'node:test';
import assert from 'node:assert/strict';
import { seedChart, advanceChart, archivedCountryUploads } from '../worker/kr-video-chart.mjs';
import { prepareArchiveSnapshot } from '../dashboard/archive-snapshot.mjs';

const day = '2026-11-30', at = day + 'T01:00:00Z';
const owner = 'UC' + 'x'.repeat(22), foreign = 'UC' + 'z'.repeat(22), playlist = 'UU' + 'x'.repeat(22);
const id = n => String(n).padStart(11, '0');
function raw(n, channel = owner) {
  return { id: id(n), snippet: { title: 'Recorded video ' + n, channelId: channel, publishedAt: day + 'T00:10:00Z', categoryId:'20' },
    status: { privacyStatus: 'public' }, statistics: { viewCount: String(n * 10) },
    contentDetails: { duration: 'PT1M' }, player: { embedWidth: 360, embedHeight: 640 } };
}
function page(kind, topic, key, items, genre) {
  return { kind, topic, genre, page_key: key, items, fetched_at: at };
}
const positions = page('positions', '', '', [{ id: id(1), rank: 9, origin: { type:'country',rank:7 } }]);
const base = page('base', 'chart:categories1000', 'chart', [raw(1)]);

test('the country edition reuses dated public uploads even when they were outside the topic, and retains the playlist rank',()=>{
  const field=(key,items)=>page('local','travel',key,items);
  const profile=(id,country)=>({id,snippet:{country},contentDetails:{relatedPlaylists:{uploads:playlist}}});
  const member=(n,id)=>({snippet:{videoOwnerChannelId:id},status:{privacyStatus:'public'},contentDetails:{videoId:raw(n).id,videoPublishedAt:at}});
  const data=[
    field('local:travel-channels:abc',[profile(owner,'KR'),profile(foreign,'US')]),
    field('local:travel-uploads:'+owner+':2',[member(2,owner),member(3,foreign)]),
    field('local:travel-uploads:'+owner+':1',[member(1,owner)]),
    field('local:travel-uploads:'+foreign+':1',[member(4,foreign)]),
    field('local:travel-videos:abc',[raw(2),raw(3),raw(4,foreign),raw(5)]),
    {...field('local:travel-videos:old',[raw(1)]),fetched_at:'2026-11-29T01:00:00Z'},
  ];
  const selected=archivedCountryUploads(data,day);
  assert.deepEqual(selected.map(v=>[v.videoId,v.channelCountry,v.chartOrigin.rank,v.observedAt]),[[id(2),'KR',2,at]]);
  const us=archivedCountryUploads(data,day,'US');
  assert.deepEqual(us.map(v=>[v.videoId,v.channelCountry,v.chartOrigin.rank,v.observedAt]),[[id(4),'US',1,at]]);
});

test('daily seeds require the source genre and date, retain raw positions and deduplicate co-occurring charts', () => {
  const next = raw(2), restricted = raw(3), privateRow = raw(4);
  restricted.contentDetails.regionRestriction = { allowed: ['US'] };
  privateRow.status.privacyStatus = 'private';
  const profiles = [owner, foreign].map((id, i) => ({ id, snippet: { country: i ? 'JP' : 'KR' },
    contentDetails: { relatedPlaylists: { uploads: playlist } } }));
  const result = seedChart([positions, base, page('genre','gaming','chart:1',[raw(1),next,restricted,privateRow],'20'),
    page('genre','gaming','chart:2',[raw(5)],'19'), {...page('genre','gaming','chart:3',[raw(6)],'20'),fetched_at:'2026-11-29T14:58:00Z'},
    page('local','gaming','local:channels',profiles)],day);
  assert.deepEqual(result.videos.map(v=>[v.videoId,v.rank,v.chartOrigin.rank]),[[id(1),9,7],[id(2),1001,2]]);
  assert.deepEqual(result.cursor.feeds,[{id:owner,playlist,offset:0}]);
  assert.deepEqual(result.cursor.channels,[]);
});

test('a playlist and a video detail must independently confirm the uploader, date, visibility and market', async () => {
  const cursor = {day,nextRank:1001,channels:[],feeds:[{id:owner,playlist,offset:50}],pending:[]};
  const row = n => ({ snippet:{videoOwnerChannelId:owner,publishedAt:at},
    contentDetails:{videoId:id(n),videoPublishedAt:at},status:{privacyStatus:'public'} });
  const wrong = row(7);
  wrong.snippet.videoOwnerChannelId = foreign;
  const old = row(8);
  old.contentDetails.videoPublishedAt='2026-11-02T00:59:59Z';
  const known=new Set([id(9)]), reservations=[];
  const reserve=async n=>reservations.push(n);
  const duplicates = [row(1),row(1),row(2),row(3),row(4),row(5),row(6),wrong,old,row(9)];
  const first = await advanceChart(cursor,known,async(resource,params)=>{
    assert.equal(resource,'playlistItems');
    assert.equal(params.playlistId,playlist);
    return {at,nextPageToken:'next',items:duplicates};
  },reserve);
  assert.equal(cursor.feeds[0].offset,50);
  assert.equal(first.cursor.feeds[0].offset,60);
  assert.equal(first.cursor.feeds[0].token,'next');
  assert.deepEqual(first.cursor.pending.map(v=>v.id),[1,2,3,4,5,6].map(id));
  const second = await advanceChart(first.cursor,known,async(resource,params)=>{
    assert.equal(resource,'videos');
    assert.equal(params.id,first.cursor.pending.map(v=>v.id).join(','));
    const videos=[raw(1),raw(2,foreign),raw(3),raw(4),raw(5),raw(6)];
    videos[2].status.privacyStatus='private';
    videos[3].contentDetails.regionRestriction={blocked:['KR']};
    videos[4].snippet.publishedAt='2026-11-01T00:00:00Z';
    delete videos[5].statistics.viewCount;
    return {at,items:videos.reverse()};
  },reserve);
  assert.deepEqual(second.videos.map(v=>[v.videoId,v.rank,v.chartOrigin.rank,v.chartOrigin.channelCountry]),[[id(1),1001,51,'KR']]);
  const third=await advanceChart(second.cursor,known,async(resource,params)=>{
    assert.equal(params.pageToken,'next');
    return {at,items:[],nextPageToken:'next'};
  },reserve);
  assert.deepEqual(third.cursor.feeds,[]);
  assert.deepEqual(reservations,[1,1,1]);
});

test('profile discovery verifies the requested IDs and a failed lookup leaves the cursor resumable', async()=>{
  const cursor={day,nextRank:1001,channels:[owner,foreign],feeds:[],pending:[]};
  const external='UC'+'q'.repeat(22);
  const result=await advanceChart(cursor,new Set(),async(resource,params)=>{
    assert.equal(resource,'channels');
    assert.equal(params.id,owner+','+foreign);
    return {at,items:[owner,foreign,external].map((id,i)=>({id,snippet:{country:i===1?'JP':'KR'},contentDetails:{relatedPlaylists:{uploads:playlist}}}))};
  },async()=>{});
  assert.deepEqual(result.cursor.feeds.map(f=>f.id),[owner]);
  assert.deepEqual(cursor.channels,[owner,foreign]);
  const reserve=async()=>{};
  await assert.rejects(advanceChart(result.cursor,new Set(),async()=>{throw Object.assign(new Error(),{code:'source_quota'});},reserve),{code:'source_quota'});
  await assert.rejects(advanceChart(result.cursor,new Set(),async()=>({at:'2026-11-30T15:00:00Z',items:[]}),reserve),{code:'observation_day_ended'});
  assert.equal(result.cursor.feeds[0].offset,0);
});

test('the US edition resumes with US registration and playback checks at every stage', async () => {
  const usOnly = raw(1);
  usOnly.contentDetails.regionRestriction = {allowed:['US']};
  const usBlocked = raw(2);
  usBlocked.contentDetails.regionRestriction = {blocked:['US']};
  const seed = seedChart([positions, page('base','chart:categories1000','chart',[usOnly]),
    page('genre','gaming','chart',[usBlocked,raw(3,foreign)],'20')], day, 'US');
  assert.equal(seed.cursor.country, 'US');
  assert.deepEqual(seed.videos.map(v=>[v.videoId,v.chartOrigin.country]), [[id(1),'US'],[id(3),'US']]);
  const known = new Set(seed.videos.map(v=>v.videoId));
  const reserve = async () => {};
  const channels = await advanceChart(seed.cursor,known,async () => ({at,items:[
    {id:owner,snippet:{country:'US'},contentDetails:{relatedPlaylists:{uploads:playlist}}},
    {id:foreign,snippet:{country:'KR'},contentDetails:{relatedPlaylists:{uploads:'UU'+'z'.repeat(22)}}}
  ]}),reserve);
  assert.deepEqual(channels.cursor.feeds.map(f=>f.id), [owner]);
  const uploads = await advanceChart(channels.cursor,known,async () => ({at,items:[4,5].map(n=>({
    snippet:{videoOwnerChannelId:owner},contentDetails:{videoId:id(n),videoPublishedAt:at},status:{privacyStatus:'public'}
  }))}),reserve);
  const allowed = raw(4), blocked = raw(5);
  allowed.contentDetails.regionRestriction = {blocked:['KR']};
  blocked.contentDetails.regionRestriction = {allowed:['KR']};
  const details = await advanceChart(uploads.cursor,known,async () => ({at,items:[allowed,blocked]}),reserve);
  assert.deepEqual(details.videos.map(v=>[v.videoId,v.chartOrigin.country,v.chartOrigin.channelCountry]),[[id(4),'US','US']]);
});

test('partial Korean editions rank together and by format, while topic sources and other countries keep the national batch', async()=>{
  const regular={rank:1,videoId:id(1),title:'Video',channelId:owner,channelCountry:'KR',duration:'PT8M',views:10,observedAt:at};
  const short={...regular,rank:1001,videoId:id(2),title:'Short',duration:'PT20S',embedWidth:360,embedHeight:640,publishedAt:at,views:20};
  const snapshot=prepareArchiveSnapshot({archiveDate:day,countries:[
    {code:'KR',status:'succeeded',observedAt:at,videos:[regular],expandedChart:{target:10000,outcome:'source_quota',observedAt:at,videos:[regular,short]}},
    {code:'JP',status:'succeeded',observedAt:at,videos:[{...regular,channelCountry:'JP',channelId:foreign,videoId:id(3)}]},
  ]});
  await snapshot.includeFormats(null,async rows=>rows);
  const kr=JSON.parse(snapshot.response('KR').content).country;
  assert.equal(kr.videoTarget,10000);
  assert.deepEqual(kr.formatCounts,{all:2,video:1,shorts:1,unknown:0});
  assert.deepEqual(kr.videos.map(v=>[v.videoId,v.overallRank,v.formatRank]),[[id(2),1,1],[id(1),2,1]]);
  assert.deepEqual(snapshot.regionalSources.get('KR').videos,[regular]);
  assert.equal(snapshot.sources.get('JP').videos.length,1);
});
