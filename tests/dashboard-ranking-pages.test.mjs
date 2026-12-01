import test from 'node:test';
import assert from 'node:assert/strict';
import { createRankingPages, parseRankingPage } from '../dashboard/ranking-pages.mjs';
import { presentCountry } from '../dashboard/chart.mjs';

const opts = qs => parseRankingPage(new URLSearchParams(qs));
const country = {code:'US',archiveDate:'2026-12-01',observedAt:'2026-12-01T01:00:00Z',status:'succeeded',
  videos:Array.from({length:127},(_,i)=>({
    rank:i+1,videoId:String(i+1).padStart(11,'0'),title:i===102?'Rare archive title':'Travel City '+(i+1),
    tags:['Travel City'],channel:'US channel',categoryId:'19',views:String(20000-Math.floor(i/2)),
    duration:i%2?'PT5M':'PT30S',embedWidth:640,embedHeight:i%2?360:1080,publishedAt:'2026-11-30T08:00:00Z',
    chartOrigin:{type:'country',rank:i+1},
  }))};

test('archive pages hydrate only the visible window and the leading three, retaining original ranks and global counts', async () => {
  let requested;
  const read = createRankingPages(country,{details:async positions=>{
    requested = positions;
    return country.videos.filter(v=>positions.includes(v.rank)).reverse();
  }});
  const full = presentCountry(country);
  const first = await read(opts(''));
  assert.equal(first.videos.length,20);
  assert.equal(first.population,full.population);
  assert.equal(requested.length,20);
  assert.deepEqual(first.videos,full.videos.slice(0,20));
  const second = await read(opts('page=2&format=video'));
  const normal = full.videos.filter(v=>v.format.id==='video');
  assert.deepEqual(second.videos,normal.slice(20,40));
  assert.deepEqual(second.spotlight,normal.slice(0,3));
  assert.equal(requested.length,23);
  assert.equal(second.pageInfo.total,normal.length);
  assert.equal(second.formatCounts.all,127);
  assert.equal(Object.values(second.pageInfo.categoryCounts).reduce((a,b)=>a+b,0),normal.length);
  const last = await read(opts('page=99&pageSize=50'));
  assert.equal(last.pageInfo.page,3);
  assert.deepEqual(last.videos,full.videos.slice(100));
  const search = await read(opts('q=RARE%20ARCHIVE'));
  assert.deepEqual(search.videos.map(v=>v.rank),[103]);
  assert.equal(search.pageInfo.selectedCount,127);
  assert.equal(search.pageInfo.total,1);
  assert.deepEqual((await read(opts('q=does-not-exist'))).videos,[]);
  await assert.rejects(read(opts('page=2&edition=another')),{code:'chart_changed'});
});

test('filters use the full archive and preserve enrichment in paged details', async () => {
  const source = {...country,videos:country.videos.map(v => ({...v,formatCheckedAt:country.observedAt}))};
  const rows = new Map(country.videos.map(v => [v.rank,v]));
  const read = createRankingPages(source,{details:async positions => positions.map(rank => rows.get(rank))});
  const result = await read(opts('format=video&days=7&page=2'));
  assert.equal(result.pageInfo.total,63);
  assert.equal(result.videos[0].filteredRank,21);
  assert.equal(result.videos[0].overallRank,42);
  assert.equal(result.videos[0].formatCheckedAt,country.observedAt);
  assert.deepEqual(result.spotlight.map(v=>v.filteredRank),[1,2,3]);
  assert.equal((await read(opts('minViews=100000'))).pageInfo.total,0);
});

test('page requests reject invalid numbers, duplicate parameters and unsupported sizes', () => {
  for (const qs of ['page=0','page=-1','page=1x','pageSize=21','pageSize=20000','page=1&page=2','q=x&q=y'])
    assert.throws(()=>opts(qs),{code:'invalid_page'});
  assert.equal(opts('pageSize=100').size,100);
});
