import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { videoFormat } from '../worker/youtube-format.mjs';
import { createArchiveFormatReader } from '../dashboard/archive-formats.mjs';
import { filterChart } from '../dashboard/chart-filters.mjs';
import { createTopicMarket } from '../dashboard/chart.mjs';

const publishedAt = '2026-11-23T09:00:00Z';
const square = { duration: 'PT3M', embedWidth: '640', embedHeight: '640', publishedAt };
const kind = fields => videoFormat(fields).id;

test('shorts inference separates wide clips, long videos, explicit markers and missing or ambiguous evidence', () => {
  assert.equal(kind(square), 'shorts');
  assert.equal(kind({ ...square, duration: 'PT3M0.1S', title: '#Shorts' }), 'video');
  assert.equal(kind({ ...square, embedHeight: 360, duration: 'PT20S', tags: ['shorts'] }), 'video');
  assert.equal(kind({ duration: 'P1DT2H', title: '#쇼츠' }), 'video');
  assert.equal(kind({ ...square, publishedAt: '2024-10-14' }), 'video');
  assert.equal(kind({ ...square, publishedAt: '2025-04-01' }), 'unknown');
  assert.equal(kind({ ...square, duration: 'PT1M', publishedAt: '2025-04-01' }), 'shorts');
  assert.equal(kind({ duration: 'PT15S', title: 'Shorts tutorial #shortsfeed' }), 'unknown');
  assert.equal(kind({ duration: 'PT15S', tags: ['＃쇼츠'] }), 'shorts');
  assert.equal(kind({ duration: 'PT15S', title: '여행 #숏츠' }), 'shorts');
  assert.equal(kind({ duration: 'PT15S', tags: ['유튜브 숏츠'] }), 'shorts');
  assert.equal(kind({ duration: 'PT15S', title: '만드는 방법#Shorts' }), 'shorts');
  assert.equal(kind({ ...square, duration: 'PT0S' }), 'unknown');
  assert.equal(kind({ ...square, duration: 'invalid', embedHeight: null }), 'unknown');
});

test('archive format metadata coalesces by ID, survives restart and preserves the observed sample on edits or outages', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'everycoll-formats-'));
  const file = path.join(dir, 'formats.json');
  t.after(async () => { await unlink(file).catch(() => {}); await rmdir(dir); });
  const calls = [];
  let at = Date.parse(publishedAt);
  const options = { cacheFile: file, readKey: async () => 'fixture', now: () => at, read: async ids => {
    calls.push([...ids]);
    return ids.filter(id => !id.startsWith('missing')).map(id => ({ id, contentDetails: { duration: 'PT1M' }, player: { embedWidth: 360, embedHeight: 640 } }));
  } };
  const base = { title: 'Archive title', publishedAt, views: 123, duration: 'PT1M' };
  const videos = Array.from({ length: 52 }, (_, i) => ({ ...base, videoId: String(i).padStart(11, '0') }));
  videos.push({ ...base, videoId: 'modified001', duration: 'PT2M' }, { ...base, videoId: 'missing0001' },
    { ...base, videoId: 'longvideo01', duration: 'PT4M' });
  const read = createArchiveFormatReader(options);
  const [all, duplicate] = await Promise.all([read(videos), read(videos.slice(0, 4))]);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(ids => ids.length <= 50));
  assert.equal(new Set(calls.flat()).size, 54);
  assert.deepEqual(all.slice(0, 4), duplicate);
  assert.equal(all[0].formatCheckedAt, new Date(at).toISOString());
  assert.equal(kind(all[0]), 'shorts');
  assert.equal(all[0].views, 123);
  assert.equal(videos[0].embedWidth, undefined);
  assert.deepEqual(all.slice(-3), videos.slice(-3));
  const offline = createArchiveFormatReader({ ...options, read: async () => { throw Error('offline'); } });
  assert.deepEqual(await offline(videos), all);
  at += 8 * 86_400_000;
  assert.deepEqual(await offline(videos), videos);
});

test('topic and country keywords link to the ranks displayed in their selected format', async () => {
  const videos = [
    { rank: 3, videoId: 's', channelId: 'one', title: 'Coral Reef', tags: ['Coral Reef'], ...square },
    { rank: 9, videoId: 'v', channelId: 'two', title: 'Alpine Sky', tags: ['Alpine Sky'], duration: 'PT10M' },
    { rank: 17, videoId: 'u', channelId: 'three', title: 'Island Walk', duration: 'PT1M' },
  ];
  const data = { code: 'KR', topic: 'travel', status: 'succeeded', observedAt: publishedAt, videos,
    storedKeywords: [{ term: 'Old list', evidence: [{ rank: 9 }] }] };
  const market = createTopicMarket([data]);
  assert.deepEqual(market('travel').formatCounts, { all: 3, shorts: 1, video: 0, unknown: 1 });
  assert.equal(market('travel','video').sample.state,'insufficient');
  assert.deepEqual(market('travel','video').videos,[]);
  assert.equal(market('travel').keywords[0].term, 'Old list');
  for (const [format, rank] of [['shorts', 3], ['unknown', 17]]) {
    const topic = market('travel', format);
    const country = await filterChart(data, { format }, () => assert.fail(), { includeCollected: true });
    assert.deepEqual(topic.videos.map(v => v.rank), [1]);
    assert.equal(topic.videos[0].videoId, country.videos[0].videoId);
    assert.deepEqual(country.videos.map(v => v.rank), [rank]);
    assert.deepEqual(topic.counts, { travel: 1 });
    assert.ok(topic.keywords.length && country.collectedKeywords.length);
    assert.ok(topic.keywords.every(term => term.term !== 'Old list' && term.videoRanks.every(r => r === 1)));
    for (const list of [country.collectedKeywords, country.keywordRankings]) {
      assert.ok(list.every(term => term.term !== 'Old list' && term.videoRanks.every(r => r === rank)));
    }
    assert.equal(market('travel', format), topic);
  }
});

test('archive subject lookups include long videos, preserve collected topics and reject edited or unavailable videos', async () => {
  const original = { topicCategories: ['https://en.wikipedia.org/wiki/Food'] };
  const base = { duration: 'PT9M', title: 'Original', views: 21, categoryId: '26' };
  const videos = ['subject0001','edited00001','cutvideo001','missing0001','archived001'].map(videoId => ({ ...base, videoId }));
  videos.at(-1).topicDetails = { topicCategories: ['https://en.wikipedia.org/wiki/Hobby'] };
  const calls = [];
  const lookup = createArchiveFormatReader({ includeTopics: true, readKey: async () => 'fixture', now: () => Date.parse(publishedAt),
    read: async ids => {
      calls.push(ids);
      return ids.filter(id => id !== 'missing0001').map(id => ({ id, snippet: { title: id === 'edited00001' ? 'New title' : 'Original' },
        contentDetails: { duration: id === 'cutvideo001' ? 'PT2M' : 'PT9M' }, topicDetails: original }));
    } });
  const result = await lookup(videos);
  assert.deepEqual(calls, [videos.slice(0,4).map(v => v.videoId)]);
  assert.deepEqual(result[0].topicDetails, original);
  assert.equal(result[0].topicCheckedAt, new Date(publishedAt).toISOString());
  assert.deepEqual(result.slice(1), videos.slice(1));
  assert.deepEqual(await lookup(videos), result);
  assert.equal(calls.length, 1);
});
