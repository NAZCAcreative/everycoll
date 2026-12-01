import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { topicById, topicJob } from '../worker/youtube-topics.mjs';
import { runCollection } from '../worker/run.mjs';
import { checkDatabase, claim, saveSnapshot } from '../worker/database.mjs';
import { scoreKeyword } from '../dashboard/keyword-score.mjs';
import { seoulDay } from '../dashboard/archive-date.mjs';

test('daily collector saves dated evidence, shares searches, and queues only complete personal issues',async () => {
  const db=new PGlite();
  try {
    const migrations=new URL('../supabase/migrations/',import.meta.url);
    await db.exec('create role anon; create role authenticated;');
    for (const file of (await readdir(migrations)).filter(file=>file.endsWith('.sql')).sort())
      await db.exec(await readFile(new URL(file,migrations),'utf8'));
    await db.exec(await readFile(new URL('../deploy/hostinger/collector-role.sql',import.meta.url),'utf8'));
    const scalar=async (sql,args=[]) => (await db.query(sql,args)).rows[0].v;
    const subscription=(op,who,settings={})=>scalar('select everycoll.automatic_briefing($1,$2,$3::jsonb) as v',
      [op,who.repeat(64),JSON.stringify(settings)]);
    const preview=(date=null,topic='gaming')=>scalar('select everycoll.briefing_preview($1,$2,$3::date) as v',['KR',topic,date]);
    const interests={country:'KR',topics:['gaming','music'],consent:true,trackedTerms:['Ocean Study','ocean study']};
    await subscription('create','a',{...interests,email:'a@example.test'});
    await subscription('create','b',{...interests,topics:['gaming'],trackedTerms:['ocean study'],email:'b@example.test'});
    await subscription('create','c',{...interests,trackedTerms:['Extra'],email:'a@example.test'});
    assert.deepEqual(await subscription('read','c'),{});
    assert.deepEqual((await subscription('read','a')).trackedTerms,['Ocean Study']);
    assert.equal(await scalar("select has_table_privilege('everycoll_worker','everycoll.briefing_signups','SELECT') as v"),false);
    assert.equal(await scalar("select has_function_privilege('anon','everycoll.subscriber_issues(text,date)','execute') as v"),false);

    const now=new Date(Date.now()+86_400_000), observedAt=now.toISOString();
    const day=seoulDay(observedAt), publishedAt=new Date(now-2*86_400_000).toISOString();
    const input=[[100000,2000,1000],[0,0,0],[200000,null,5],[null,100,12]];
    const videos=input.map(([views,likes,comments],i)=>({rank:i+1,videoId:'chartVideo0'+i,
      title:'Lunar Horizon '+i,channel:'channel'+i,publishedAt,views,likes,comments}));
    const items=videos.map(v=>{
      const itemKey='video:'+v.videoId;
      const metrics=[['viewCount',v.views,'views'],['likeCount',v.likes,'likes'],['commentCount',v.comments,'comments']]
        .filter(([,n])=>n!=null).map(([name,value,unit])=>({item_key:itemKey,metric_name:'statistics.'+name,
          value,unit,metric_scope:'object_total',period:'lifetime'}));
      return {item_key:itemKey,kind:'video',external_id:v.videoId,author_external_id:v.channel,title:v.title,
        source_published_at:publishedAt,position:v.rank,position_basis:'response_order',attributes:{tags:['Lunar Horizon']},metrics};
    });
    const jobs=['gaming','music'].map(id=>topicJob('KR',topicById.get(id)));
    const config={jobs,time:'09:00',retentionDays:7,displaySources:[]};
    const logs=[];
    let failMusic=true,failSearch=true,searchCalls=0;
    const collect=async job=>{
      if (job.key==='music' && failMusic) throw Object.assign(new Error(),{code:'source_quota'});
      return {items,responses:[],links:[],explanations:[],observedAt};
    };
    const readSearch=async ({country,term})=>{
      searchCalls++;
      assert.equal(country,'KR'); assert.equal(term.toLowerCase(),'ocean study');
      if (failSearch) throw Object.assign(new Error(),{code:'source_quota'});
      return {observedAt,searchCount:4,publishedFrom:null,publishedThrough:observedAt,
        videos:videos.map(v=>({...v,views:1000000,likes:10000,comments:200}))};
    };
    async function run() {
      await db.exec('set role everycoll_worker');
      try {
        await checkDatabase(db,true,true);
        return await runCollection(db,config,{YOUTUBE_API_KEY:'test'},{now,collect,readSearch,report:e=>logs.push(e)});
      } finally { await db.exec('reset role'); }
    }
    assert.deepEqual(await run(),{succeeded:1,failed:2,skipped:0,unsupported:0});
    assert.equal((await subscription('issues','a')).issue,null);
    assert.equal((await preview(day,'music')).status,'failed');
    const card=await preview(day);
    assert.equal(card.videoCount,4); assert.equal(card.keywordCount>0,true);
    assert.ok(card.keywords.length<=3 && card.videos.every(v=>card.keywords.some(w=>w.bestRank===v.rank)));
    assert.equal((await preview('2000-01-01')).status,'missing');
    assert.equal((await preview('2000-01-01')).keywords.length,0);
    assert.deepEqual(card.availableDates,[day]);
    assert.equal(card.categoryEvidenceVersion,2);
    const performance=await scalar("select performance as v from everycoll.youtube_keywords where term='Lunar Horizon'");
    assert.deepEqual([performance.sampleSize,performance.dailyCount,performance.engagementCount],[3,3,1]);
    assert.equal(performance.score,scoreKeyword('Lunar Horizon',videos,observedAt).score);
    failSearch=false;
    assert.deepEqual(await run(),{succeeded:1,failed:1,skipped:1,unsupported:0});
    assert.equal((await subscription('issues','a')).issue,null);
    const firstIssue=(await subscription('issues','b')).issue;
    assert.equal(firstIssue.searches[0].term,'ocean study');
    assert.equal(firstIssue.searches[0].sampleSize,4);
    assert.equal(firstIssue.searches[0].evidence.length,3);
    assert.notEqual(firstIssue.searches[0].score,performance.score);
    failMusic=false;
    assert.deepEqual(await run(),{succeeded:1,failed:0,skipped:2,unsupported:0});
    assert.equal(searchCalls,2);
    assert.deepEqual(await run(),{succeeded:0,failed:0,skipped:3,unsupported:0});
    assert.equal(searchCalls,2);
    const {issue,availableDates}=await subscription('issues','a',{date:day});
    assert.equal(issue.topics.length,2); assert.equal(issue.searches.length,1); assert.deepEqual(availableDates,[day]);
    assert.equal(logs.at(-1).preparedIssues,2);
    assert.equal(logs.at(-1).editions,2);
    assert.ok(!JSON.stringify(logs).toLowerCase().includes('ocean study'));
    assert.deepEqual(await subscription('issues','c'),{issue:null,availableDates:[]});
    await subscription('update','a',{...interests,country:'US',topics:['travel'],trackedTerms:[]});
    assert.equal((await subscription('issues','a',{date:day})).issue.country,'KR');
    assert.equal(await scalar("select delivery_status as v from everycoll.briefing_outbox where subscriber=repeat('a',64)"),'superseded');
    await subscription('cancel','a');
    assert.deepEqual(await subscription('issues','a'),{issue:null,availableDates:[]});
    assert.equal((await subscription('issues','b',{date:'2000-01-01'})).issue,null);
    await db.exec('delete from everycoll.collection_runs');
    assert.deepEqual(await subscription('issues','b'),{issue:null,availableDates:[]});
    assert.equal((await preview(day)).status,'missing');
    const national={...jobs[0],source:'most_popular',key:'chart:categories1000'};
    await db.exec('set role everycoll_worker');
    const nationalId=await claim(db,national,now,7);
    const page=(response_key,ids,more)=>({response_key,endpoint:'/youtube/v3/videos',http_status:200,
      fetched_at:observedAt,payload:{items:ids.map(id=>({id})),...(more && {nextPageToken:'next'})}});
    await saveSnapshot(db,nationalId,{items,links:[],explanations:[],observedAt,responses:[
      page('chart',['a','b'],true),page('chart:2',['b','c']),page('category:20',['a','d'])]},7,false);
    await db.exec('reset role');
    assert.deepEqual(await scalar("select parameters->'chartCoverage' as v from everycoll.collection_runs where id=$1",[nationalId]),
      {pages:2,returned:4,distinctVideos:3,lastPageHasNext:false});
  } finally {await db.close();}
});
