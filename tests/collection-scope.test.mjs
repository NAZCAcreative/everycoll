import test from 'node:test';
import assert from 'node:assert/strict';
import { generalEdition } from '../worker/topic-sample.mjs';
import { createTopicMarket } from '../dashboard/chart.mjs';
import { archiveTopicMarket, topicPreview } from '../dashboard/archive-topics.mjs';
import { channelTopicSource, localChannelVideos } from '../worker/channel-topics.mjs';
import { topicBatch, topicById } from '../worker/youtube-topics.mjs';
import { travelContentEvidence } from '../worker/travel-relevance.mjs';

const observedAt='2026-11-30T00:00:00Z';
const country='KR', official='UCcECqjOZsxf1teQXCBeUycw';
const vid=n=>String(n).padStart(11,'0'), channel=n=>'UC'+String(n).padStart(22,'0');
const chart={code:country,topic:'gaming',status:'succeeded',observedAt};
const rows=Array.from({length:24},(_,n)=>({videoId:vid(n),channelId:channel(n%10),views:String(1000-n),duration:'PT5M',
  title:'Travel diary',publishedAt:'2026-11-20T00:00:00Z',observedAt,chartOrigin:{type:'channelFeed',country,channelCountry:country,basis:'Tourism and genre'}}));

test('a general edition checks the actual top twenty and withholds rankings and keyword evidence when incomplete',()=>{
  const read=(videos,other={})=>createTopicMarket([{...chart,videos,...other}])('gaming','video');
  const result=read(rows);
  assert.equal(result.sample.state,'qualified');
  assert.deepEqual(result.videos.map(v=>v.videoId),rows.slice(0,20).map(v=>v.videoId));
  for(const videos of [rows.slice(0,19),rows.map((v,n)=>n<6?{...v,channelId:official}:v),
    rows.map((v,n)=>n? v:{...v,chartOrigin:{...v.chartOrigin,country:'US'}}),
    rows.map((v,n)=>n? v:{...v,observedAt:'2026-11-28T00:00:00Z'})]){
    const rejected=read(videos);
    assert.equal(rejected.sample.state,'insufficient'); assert.deepEqual(rejected.videos,[]); assert.deepEqual(rejected.keywords,[]);
  }
  assert.equal(generalEdition(chart,[{...rows[0],views:null},...rows.slice(1)]).sample.state,'insufficient');
  const partial=read(rows,{channelSearchUnavailable:true});
  assert.equal(partial.sample.state,'partial');assert.equal(partial.counts.gaming,undefined);
});

test('travel selects the highest-view verified general video per local channel, including provisional samples',()=>{
  const candidates=rows.map((v,n)=>({...v,channelId:n<3?official:channel(n)}));
  const market=code=>createTopicMarket([{...chart,topic:'travel',code,videos:[...candidates,
    {...rows[0],videoId:vid(88),views:'5000',duration:'PT10S',embedWidth:360,embedHeight:640},
    {...rows[0],videoId:vid(89),views:'5001',chartOrigin:{type:'category',country,basis:'regional chart'}}],
    channelSearchUnavailable:true}])('travel','video');
  const result=market('KR');
  assert.equal(result.sample.state,'partial');assert.equal(result.videos.length,20);
  assert.equal(result.videos[0].operatorLabel,'여행사 공식 채널');assert.equal(result.videos[0].videoId,vid(0));
  assert.equal(new Set(result.videos.map(v=>v.channelId)).size,20);assert.deepEqual(result.keywords,[]);
  assert.equal(result.verifiedVideos.length,24);
  assert.equal(result.verifiedVideos.filter(v=>v.channelId===official && v.operatorLabel).length,3);
  assert.equal(result.verifiedCounts.travel,24);
  assert.deepEqual(market('US').verifiedVideos,[]);
  assert.deepEqual(market('US').videos,[]);assert.equal(market('US').sample.state,'outside_focus');
});

test('a sparse collection exposes every distinct verified video and its preview on its actual observation day',async()=>{
  const videos=[...rows.slice(0,3).reverse(),rows[1],{...rows[3],observedAt:'2026-11-29T00:00:00Z'},
    {...rows[4],chartOrigin:{...rows[4].chartOrigin,country:'JP'}},{...rows[5],views:null}];
  const previous=new Map([[vid(2),{observedAt:'2026-11-29T00:00:00Z',views:'1'}]]);
  const get=createTopicMarket([{...chart,videos},{...chart,topic:'music',videos:rows},
    {...chart,topic:'sports',status:'failed',videos:rows}],async()=>previous);
  const result=get('gaming','video');
  assert.equal(result.sample.state,'insufficient');assert.deepEqual(result.videos,[]);assert.deepEqual(result.keywords,[]);
  assert.deepEqual(result.verifiedCounts,{gaming:3,music:24});
  assert.deepEqual(result.verifiedVideos.map(v=>[v.rank,v.videoId]),[[1,vid(0)],[2,vid(1)],[3,vid(2)]]);
  assert.deepEqual(get('sports','video').verifiedVideos,[]);
  assert.equal(get('gaming','shorts').verifiedVideos,undefined);
  const preview=topicPreview(result);
  assert.equal(preview.verifiedCount,3);assert.deepEqual(preview.videos,[]);
  assert.deepEqual(preview.verifiedPreview.map(v=>v.videoId),[vid(0),vid(1),vid(2)]);
  const growth=await get('gaming','video','growth');
  assert.deepEqual(growth.videos,[]);assert.equal(growth.verifiedCounts.gaming,1);
  assert.deepEqual(growth.verifiedVideos.map(v=>v.videoId),[vid(2)]);
});

test('archived national observations with local playback restrictions cannot supply a topic video',async()=>{
  const archiveDate='2026-11-30', validUntil='2026-12-06T00:00:00Z';
  const games=rows.slice(0,2).map((v,i)=>({...v,categoryId:'20',marketPlayable:i===0,
    topicDetails:{topicCategories:['https://en.wikipedia.org/wiki/Action_game']},chartOrigin:{type:'country',rank:i+1}}));
  const national={archiveDate,expires:Date.parse(validUntil),sources:new Map([[country,{...chart,videos:games}]])};
  const read=await archiveTopicMarket({code:country,archiveDate,validUntil,topics:{gaming:{status:'succeeded',observedAt,videos:[]}}},
    national,async vids=>vids);
  const result=read('gaming','video');
  assert.deepEqual(result.verifiedVideos.map(v=>v.videoId),[games[0].videoId]);
  assert.deepEqual(topicPreview(result).verifiedPreview.map(v=>v.videoId),[games[0].videoId]);
  assert.equal(national.sources.get(country).videos.length,2);
});

test('travel reads the full upload window in pages and batches video metadata within the API limit',async()=>{
  const owner=official, requests=[], items=new Map();
  const upload=n=>({snippet:{title:'서울 여행',videoOwnerChannelId:owner,publishedAt:observedAt},status:{privacyStatus:'public'},
    contentDetails:{videoId:vid(n),videoPublishedAt:observedAt}});
  const fetchPage=async(name,endpoint,params,pages)=>{
    requests.push({name,endpoint,params});
    let result={items:[]};
    if(endpoint==='channels' && params.id.split(',').includes(owner)) result.items=[{id:owner,snippet:{country},contentDetails:{relatedPlaylists:{uploads:'uploads'}}}];
    if(endpoint==='playlistItems') {
      if (!params.pageToken) result={items:Array.from({length:50},(_,n)=>upload(n)),nextPageToken:'second'};
      else result.items=[upload(50),{...upload(51),contentDetails:{videoId:vid(51),videoPublishedAt:'2026-07-01T00:00:00Z'}}];
    }
    if(endpoint==='videos'&&params.id) {
      const ids=params.id.split(',');assert.ok(ids.length<=50);
      result.items=ids.map(id=>({id,status:{privacyStatus:'public'},snippet:{title:'서울 여행',channelId:owner,publishedAt:observedAt,categoryId:'19'},
        contentDetails:{duration:'PT8M'},statistics:{viewCount:'100'},topicDetails:{topicCategories:['https://en.wikipedia.org/wiki/Tourism']}}));
    }
    pages.push({response_key:name,fetched_at:observedAt,payload:result});items.set(name,result);return result;
  };
  const batch=topicBatch(),topic=topicById.get('travel');
  const {pages,errorCode}=await channelTopicSource(country,topic,batch,fetchPage,[],[]);
  assert.equal(errorCode,null);assert.equal(requests.filter(r=>r.endpoint==='playlistItems').length,2);
  assert.equal(requests.filter(r=>r.name.startsWith('local:travel-videos:')).length,2);
  assert.ok(requests.filter(r=>r.name.startsWith('local:travel-videos:')).every(r=>r.params.fields.includes('description')));
  const verified=localChannelVideos(country,topic,pages);
  assert.equal(verified.length,51);assert.equal(verified.find(v=>v.video.id===vid(50)).origin.rank,51);
  const count=requests.length;
  await channelTopicSource(country,topic,batch,fetchPage,[],[]);
  assert.equal(requests.length,count);
});

test('travel requires evidence in the individual video before selecting a representative or computing growth', async()=>{
  const examples=[
    {title:'78만 여행 유튜버의 영상 제작비를 전부 공개합니다',description:'직접 다녀왔던 여행 영상의 촬영 비용'},
    {title:'실시간 겨울왕국의 시작! 폭설에 한복 촬영 현장'},
    {title:'奈良公園の可愛い子鹿',tags:['観光','travel'],description:'#travel #旅行\nSubscribe to our travel channel'},
    {title:'【海外の反応】外国人観光客が新幹線にビックリ！'},
    {title:'Keluarga artis liburan di Bandung, senyum jadi sorotan'},
    {title:'하노이 여행중 여기 안가면 손해 #셔츠룸'},
  ];
  for(const item of examples) assert.equal(travelContentEvidence(item),null);
  assert.equal(travelContentEvidence({title:'중앙아시아에서 보낸 48시간',tags:['중앙아시아 여행']}).source,'titleAndTag');
  assert.equal(travelContentEvidence({title:'山に囲まれたレトロ町',description:'今回の旅は岡山です。'}).source,'description');
  assert.equal(travelContentEvidence({title:'大阪城秋まつりの記録'}).source,'title');
  const duplicate={...rows[0],title:examples[0].title,views:'99999',videoId:vid(90)};
  const videos=[duplicate,...rows.slice(0,20).map((v,i)=>({...v,channelId:channel(i)}))];
  const market=createTopicMarket([{...chart,topic:'travel',archiveDate:'2026-11-30',videos}],
    async()=>new Map(videos.map(v=>[v.videoId,{views:'1',observedAt:'2026-11-29T00:00:00Z'}])));
  const normal=market('travel','video'), growth=await market('travel','video','growth');
  for(const edition of [normal,growth]){
    assert.equal(edition.sample.state,'qualified');assert.equal(edition.sample.contentHeldVideos,1);
    assert.equal(edition.videos.length,20);assert.equal(edition.videos[0].videoId,rows[0].videoId);
    assert.ok(edition.videos.every(v=>v.chartOrigin.travelContent && v.videoId!==duplicate.videoId));
  }
  assert.equal(growth.comparedVideos,20);
  assert.equal(market('travel').videos[0].videoId,duplicate.videoId);
});
