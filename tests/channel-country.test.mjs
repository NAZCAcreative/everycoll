import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistrationReader, readRegistrationBatch, scopeCountryCharts } from '../worker/channel-country.mjs';
import { readVideoCharts, categoryChartScope } from '../worker/youtube-chart.mjs';

const owner = n=>'UC'+String(n).padStart(22,'0');
const at = new Date().toISOString();

test('one profile lookup per owner across markets, regional labels and titles never establish registration',async()=>{
  const requests=[];
  const lookup=createRegistrationReader(ids=>readRegistrationBatch(ids,'test',async (url,headers)=>{
    assert.equal(headers['X-Goog-Api-Key'],'test');
    requests.push(url.searchParams.get('id').split(','));
    return {fetched_at:at,payload:{items:ids.filter(id=>id!==owner(4)).map(id=>({id,
      snippet:{country:id===owner(1)?'KR':id===owner(2)?'US':undefined}}))}};
  }));
  const videos=Array.from({length:55},(_,i)=>({rank:i+1,channelId:owner(i+1),videoId:'v'+i,
    title:i===0?'English title':'한국어 제목',chartOrigin:{type:'category',country:'KR'}}));
  const sources=['KR','US'].map(code=>({code,videos,storedKeywords:[{term:'unscoped'}]}));
  const [first,second]=await Promise.all([scopeCountryCharts(sources,lookup),scopeCountryCharts(sources,lookup)]);
  assert.deepEqual(first,second);
  assert.deepEqual(first.map(c=>c.videos.map(v=>[v.channelCountry,v.channelId])),[[['KR',owner(1)]],[['US',owner(2)]]]);
  assert.ok(first.every(c=>c.storedKeywords===null));
  assert.deepEqual(requests.map(ids=>ids.length),[50,5]);
  assert.deepEqual(await scopeCountryCharts(sources,lookup),first);
  assert.equal(requests.length,2);
});

test('a failed country lookup retries without publishing a foreign or unchecked candidate',async()=>{
  let failed=true;
  const lookup=createRegistrationReader(async ids=>{
    if(failed){failed=false;throw new Error('quota');}
    return ids.map(id=>[id,{country:'KR',checkedAt:at}]);
  });
  const sources=[{code:'KR',videos:[{rank:3,channelId:owner(1),chartOrigin:{type:'country',country:'KR'}}]}];
  await assert.rejects(scopeCountryCharts(sources,lookup),/quota/);
  assert.equal((await scopeCountryCharts(sources,lookup))[0].videos[0].rank,3);
});

test('regional collection continues past foreign and undisclosed channels before applying its target',async()=>{
  const calls=[];
  const result=await readVideoCharts({key:categoryChartScope,country:'KR',limit:2,params:{}},async(name,endpoint)=>{
    calls.push(name);
    if(endpoint==='videoCategories')return {items:[{id:'10',snippet:{title:'Music'}}]};
    const sequence=name==='chart'?[1,2,3]:[2,4];
    return {items:sequence.map(n=>({id:'video'+n,snippet:{channelId:owner(n)}}))};
  },async ids=>new Map(ids.map(id=>[id,{country:id===owner(1)?'US':id===owner(3)?null:'KR'}])));
  assert.deepEqual(calls,['chart','categories','category:10']);
  assert.deepEqual(result.map(r=>[r.video.id,r.position,r.origin.rank]),[['video2',1,2],['video4',2,2]]);
});
