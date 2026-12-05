import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {marketPlan,firstTrend,observation,collectDiscovery} from '../worker/youtube-discovery.mjs';

const id=n=>'v'+String(n).padStart(10,'0'), channel=n=>'UC'+String(n).padStart(22,'0');
function clip(n,time,views) {
  return {id:id(n),snippet:{channelId:channel(n),title:'야간열차 개통식 '+n,publishedAt:time},statistics:{viewCount:String(views)},
    status:{privacyStatus:'public'},contentDetails:{}};
}
test('discovery rotates all ten markets, reads a genuine RSS item, and checks source and market of new videos',async()=>{
  const times=[6,9,12,15,18,21].map(h=>'2026-11-30T'+String(h).padStart(2,'0')+':00:00+09:00');
  assert.equal(new Set(times.flatMap(t=>marketPlan(t).map(p=>p.country))).size,10);
  assert.equal(firstTrend('<rss><channel><title>not a trend</title><item>\n<title>밤 &amp; 낮</title></item></channel></rss>'),'밤 & 낮');
  const origin={market:'KR',route:'trend_search',detail:'야간열차',recheck:false};
  const video=clip(1,times[0],'9007199254740999'), local={id:channel(1),snippet:{country:'KR'}};
  assert.equal(observation(video,origin,local,times[1]).views,'9007199254740999');
  assert.equal(observation(video,{...origin,detail:'다른 사건'},local,times[1]),null);
  assert.equal(observation(video,origin,{...local,snippet:{country:'JP'}},times[1]),null);
  assert.equal(observation(video,{...origin,route:'channel_upload',owner:channel(2)},local,times[1]),null);
  video.contentDetails.regionRestriction={allowed:['JP']};
  assert.equal(observation(video,{...origin,recheck:true},null,times[1]),null);
  assert.deepEqual(await collectDiscovery({rpc:async()=>({busy:true}),transport:()=>assert.fail()}),{status:'already_started'});
});

test('stored discovery evidence deduplicates countries, measures genuine intraday changes, and keeps private evidence out of published cards',async()=>{
  const db=new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    const folder=new URL('../supabase/migrations/',import.meta.url);
    for(const file of (await readdir(folder)).filter(n=>n.endsWith('.sql')).sort()) await db.exec(await readFile(new URL(file,folder),'utf8'));
    const day=new Date(Date.now()-86400000+9*3600000).toISOString().slice(0,10);
    const time=h=>day+'T'+h+':00:00+09:00', before=time('02'), after=time('08'), earlier=new Date(Date.parse(before)-10*3600000).toISOString();
    const get=async d=>(await db.query('select everycoll.discovery_report($1) as r',[d])).rows[0].r;
    async function source(country,at,items,visible=true,key='chart',dataset='live'){
      const {rows}=await db.query(`insert into everycoll.collection_runs(dataset,platform,source,api_version,access_scope,scope_key,country_code,
        reporting_window,scheduled_for,observed_at,status,expires_at,parameters,dashboard_allowed)
        values($1,'youtube','most_popular','v3','public','chart',$2,'snapshot',$3,$3,'succeeded',$3::timestamptz+interval '7 days',$4,$5) returning id`,
      [dataset,country,at,{regionCode:country,chart:'mostPopular'},visible]);
      await db.query(`insert into everycoll.api_responses(run_id,response_key,endpoint,fetched_at,http_status,payload)
        values($1,$2,'/youtube/v3/videos',$3,200,$4)`,[rows[0].id,key,at,{items}]);
    }
    const clips=Array.from({length:20},(_,n)=>clip(n,earlier,100));
    const blocked=clip(50,earlier,500);blocked.contentDetails.regionRestriction={blocked:['KR']};
    const privateClip=clip(51,earlier,500);privateClip.status.privacyStatus='private';
    await source('KR',before,[...clips,blocked,privateClip]); await source('JP',before,[clips[0]]);
    await source('US',before,[clip(71,earlier,10)],true,'local:unverified');
    await source('US',after,[clip(72,earlier,10)],true,'chart','test');
    await source('KR',after,clips.map((_,i)=>clip(i,earlier,i<2?20000:101)),false);
    await source('KR',earlier,[clip(0,earlier,10)]);
    const old=new Date(Date.parse(earlier)+9*3600000).toISOString().slice(0,10);
    for(const d of [day,old,day]) await db.query('select everycoll.import_discovery($1,250)',[d]);
    const report=await get(day);
    assert.deepEqual([report.uniqueVideos,report.firstSeen,report.continuing,report.reobserved,report.risingCount],[20,19,1,20,2]);
    assert.deepEqual(report.rising,[]);
    const write=async(route,at,term)=>db.query(`insert into everycoll.discovery_observations
      (observed_at,video_id,channel_id,title,published_at,views,market,route,detail,displayable,expires_at)
      select $1,video_id,channel_id,title,published_at,views,'KR',$2,$3,true,expires_at from everycoll.discovery_observations
      where observed_at=$1 and route='country_chart' and market='KR' on conflict do nothing`,[at,route,term]);
    await write('trend_search',after,'개통식');
    const visible=await get(day);
    assert.equal(visible.rising.length,2);assert.equal(visible.events[0].creators,2);
    assert.equal(visible.rising[0].increase,'19900');
    // The briefing also reads where the rises are and how far each one multiplied.
    assert.deepEqual([visible.rising[0].before,visible.rising[0].after],['100','20000']);
    assert.ok(visible.rising[0].markets.includes('KR') && /^\d+$/.test(visible.rising[0].hourly));
    assert.equal(visible.risingByMarket.KR,2);
    assert.deepEqual(visible.surges,[]);
    assert.ok(visible.shared.every(video=>video.markets.length>=2));
    const rssAt=day+'T23:59:59+09:00';
    const match=async term=>(await db.query('select everycoll.match_discovery_trends($1,$2,$3) as n',['KR',rssAt,[term]])).rows[0].n;
    assert.equal(await match('야간열차'),20);
    assert.equal(await match('야간열차'),0);
    assert.equal(await match('unrelated'),0);
    const afterRss=await get(day);
    assert.deepEqual([afterRss.uniqueVideos,afterRss.reobserved,afterRss.trendMatches],[20,20,20]);
    const task=async(action,inputs={})=>(await db.query('select public.everycoll_discovery_task($1,$2) as r',[action,inputs])).rows[0].r;
    const lease=await task('start'); assert.ok(lease.token); assert.deepEqual(await task('start'),{busy:true});
    assert.ok(Array.isArray((await task('candidates',{...lease,markets:['KR']})).videos));
    assert.equal(await task('save',{...lease,rows:[]}),0);
    await task('finish',{...lease,result:{status:'succeeded'}});
    await assert.rejects(task('save',{...lease,rows:[]}),/Invalid discovery lease/);
    assert.equal((await db.query("select has_function_privilege('anon','public.everycoll_discovery_task(text,jsonb)','execute') as ok")).rows[0].ok,false);
  } finally {await db.close();}
});
