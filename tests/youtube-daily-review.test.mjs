import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createTopicMarket } from '../dashboard/chart.mjs';
import { previousViewIndex } from '../dashboard/archive-topics.mjs';
import { seoulDay } from '../dashboard/archive-date.mjs';
import { configuration } from '../worker/config.mjs';
import { dailyJobOrder } from '../worker/run.mjs';

test('each subject visits all configured markets and rotates the starting market each day', () => {
  const {jobs} = configuration({EVERYCOLL_PLATFORMS:'youtube',EVERYCOLL_COUNTRIES:'KR,JP,US'});
  const order = time => dailyJobOrder(jobs,new Date(time)).filter(j=>j.source==='category_top');
  const today = order('2026-11-30T00:00:00Z'), tomorrow = order('2026-12-01T00:00:00Z');
  assert.equal(today.length,60);
  for (let start=0;start<today.length;start+=3) {
    const group=today.slice(start,start+3);
    assert.equal(new Set(group.map(j=>j.key)).size,1);
    assert.equal(new Set(group.map(j=>j.country)).size,3);
    assert.notEqual(group[0].country,tomorrow[start].country);
  }
});

test('market ranks before its cutoff and only measures increases between actual observations on adjacent Seoul days', async () => {
  const at = '2026-11-29T16:00:00Z', prior = '2026-11-28T16:00:00Z';
  const id=n=>String(n).padStart(11,'0');
  const videos = Array.from({length:103},(_,i)=>({videoId:id(i),rank:i+1,channelId:'UC'+String(i).padStart(22,'0'),title:'Travel',publishedAt:prior,
    views:i===102?'90071992547409931234':String(i),duration:'PT7M',observedAt:at,chartOrigin:{type:'channelSearch',country:'KR',channelCountry:'KR',basis:'genre and title',rank:i+1}}));
  const chart = {code:'KR',topic:'travel',status:'succeeded',observedAt:at,videos};
  const historical = {code:'KR',status:'succeeded',observedAt:prior,videos:[
    {videoId:id(102),views:'90071992547409931230'}, {videoId:id(99),views:10},
    {videoId:id(75),views:80}, {videoId:id(60),views:null},{videoId:id(50),views:1,observedAt:at},
    {videoId:id(49),views:0,observedAt:'2026-11-29T14:59:59Z'},
  ]};
  const read = (code,day) => {
    assert.deepEqual([code,day],['KR','2026-11-30']);
    return previousViewIndex(code,'2026-11-29',[historical,{...historical,code:'US',videos:[{videoId:id(98),views:1}]}]);
  };
  const market = createTopicMarket([chart],read);
  assert.deepEqual(market('travel').videos.slice(0,2).map(v=>[v.videoId,v.rank,v.chartOrigin.rank]),[[id(102),1,103],[id(101),2,102]]);
  const growth = await market('travel','video','growth');
  assert.equal(growth.comparedVideos,3);
  assert.deepEqual(growth.videos.map(v=>[v.videoId,v.rank,v.growth.increase,v.growth.perDay]),[[id(99),1,'89','89'],[id(102),2,'4','4']]);
  assert.ok(growth.keywords.every(k=>k.videoRanks.every(r=>growth.videos[r-1])));
});

test('daily review counts unique verified videos per observed Seoul day, including missing markets and same-day retries', async () => {
  const db = new PGlite();
  const file = p => readFile(new URL('../'+p,import.meta.url),'utf8');
  try {
    await db.exec('create role anon; create role authenticated;');
    const migrations = await readdir(new URL('../supabase/migrations/',import.meta.url));
    for (const name of migrations.filter(n=>n.endsWith('.sql')).sort()) await db.exec(await file('supabase/migrations/'+name));
    const day = seoulDay(new Date(Date.now()-86400000).toISOString());
    const at = day+'T00:00:01+09:00', today = new Date(Date.parse(at)+86400000).toISOString();
    async function run(country,source,scope,time,status='succeeded') {
      const {rows} = await db.query(`insert into everycoll.collection_runs
        (dataset,platform,source,api_version,access_scope,scope_key,country_code,reporting_window,scheduled_for,observed_at,status,expires_at,parameters)
        values('live','youtube',$1,'v3','public',$2,$3,'snapshot',$4,$5,$6,$4::timestamptz+interval '7 days',$7) returning id`,
      [source,scope,country,time,status==='succeeded'?time:null,status,{regionCode:country,
        ...(source==='most_popular'?{chart:'mostPopular'}:{videoCategoryId:'19',channelSearchUnavailable:true})}]);
      return rows[0].id;
    }
    async function item(run,id,privacy='public',regions,chartOrigin) {
      await db.query(`insert into everycoll.items(run_id,item_key,kind,external_id,author_external_id,attributes)
        values($1,$2,'video',$3,'creator',$4)`,[run,'video:'+id,id,{status:{privacyStatus:privacy},contentDetails:{regionRestriction:regions},chartOrigin}]);
    }
    const national = await run('KR','most_popular','chart',at), travel = await run('KR','category_top','travel',at);
    await item(national,'abcdefghijk'); await item(travel,'abcdefghijk','public',undefined,{type:'category'});
    await item(travel,'12345678901','public',undefined,{type:'channelFeed',country:'KR',channelCountry:'KR',basis:'제목과 채널 주제'});
    await item(travel,'global12345','public',undefined,{type:'views'});
    await db.query("update everycoll.items set position=1,position_basis='sample_views' where run_id=$1 and external_id='12345678901'",[travel]);
    await item(travel,'prvt1234567','private'); await item(travel,'area1234567','public',{allowed:['US']});
    await item(await run('US','most_popular','chart',at),'abcdefghijk');
    await item(await run('KR','most_popular','chart',today),'outside1234');
    await run('JP','most_popular','chart',at,'failed');
    await db.exec('select everycoll.review_youtube_day(); select everycoll.review_youtube_day()');
    const get = async d => JSON.parse((await db.query(await file('dashboard/daily-review.sql'),[d])).rows[0].snapshot);
    const report = await get(null);
    assert.equal(report.day,day); assert.equal(report.countries.length,10);
    assert.deepEqual(report.countries[0],{code:'KR',target:1000,shortfall:998,uniqueVideos:3,verifiedVideos:2,travelVideos:2,travelChannels:1,videoRows:4,
      reviewedTopics:0,qualifiedTopics:null,localTravelVideos:null,localTravelChannels:null,comparableTravelVideos:null,
      uniqueChannels:1,countryChart:true,topicCount:1,incompleteRuns:1});
    assert.equal(report.countries.find(c=>c.code==='US').uniqueVideos,1);
    assert.equal(report.countries.find(c=>c.code==='JP').incompleteRuns,1);
    assert.equal(report.countries.find(c=>c.code==='LK').countryChart,false);
    assert.deepEqual((await get('2000-01-01')).countries,[]);
    const later=new Date(Date.parse(at)+9*3600000).toISOString();
    const prior=new Date(Date.parse(later)-86400000).toISOString();
    const current=await run('KR','category_top','travel',later);
    const yesterday=await run('KR','most_popular','chart',prior);
    const origin={type:'channelFeed',country:'KR',channelCountry:'KR',basis:'Tourism and title'};
    for(const runId of [current,yesterday]){
      await item(runId,'travel00001','public',undefined,origin);
      await db.query(`insert into everycoll.metrics(run_id,item_key,metric_name,value,unit,metric_scope,period)
        values($1,'video:travel00001','statistics.viewCount',100,'views','object_total','lifetime')`,[runId]);
    }
    await db.query("update everycoll.collection_runs set parameters=(parameters-'channelSearchUnavailable')||$2::jsonb where id=$1",
      [current,{topicSample:{version:1,state:'qualified',eligibleVideos:41,eligibleChannels:24}}]);
    await db.exec('select everycoll.review_youtube_day()');
    const kr=(await get(day)).countries[0];
    assert.deepEqual([kr.reviewedTopics,kr.qualifiedTopics,kr.localTravelVideos,kr.localTravelChannels,kr.comparableTravelVideos],[1,1,41,24,1]);
    const cached=await run('KR','category_top','travel',today);
    for (const [runId,time] of [[cached,today],[travel,at]]) {
      await db.query("update everycoll.collection_runs set parameters=parameters||'{\"localChannelSearch\":5}'::jsonb where id=$1",[runId]);
      await db.query(`insert into everycoll.api_responses(run_id,response_key,endpoint,fetched_at,http_status,payload)
        values($1,$2,'/youtube/v3/search',$3,200,$4)`,[runId,runId===travel?'local:popular-search':'local:search',time,
          {items:[{id:{videoId:'abcdefghijk'},snippet:{extra:'private fixture'}},{id:{videoId:'bad'}},{id:{videoId:'12345678901'}}]}]);
    }
    const readSearch=(country,version)=>db.query('select * from everycoll.youtube_topic_search_pages($1::text[],$2)',[[country],version]);
    const {rows:pages}=await readSearch('KR',5);
    assert.equal(pages.length,1);assert.equal(pages[0].page.response_key,'local:search');
    assert.equal(Date.parse(pages[0].page.fetched_at),Date.parse(today));
    assert.deepEqual(pages[0].page.payload.items,[{id:{videoId:'abcdefghijk'}},{},{id:{videoId:'12345678901'}}]);
    assert.equal((await readSearch('US',5)).rows.length,0);assert.equal((await readSearch('KR',4)).rows.length,0);
    assert.equal((await db.query("select has_function_privilege('anon','everycoll.youtube_topic_search_pages(text[],integer)','EXECUTE') as allowed")).rows[0].allowed,false);
  } finally { await db.close(); }
});
