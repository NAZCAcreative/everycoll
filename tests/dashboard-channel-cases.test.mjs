import assert from 'node:assert/strict';
import test from 'node:test';
import { createProfileReader, findCases, parseChannelInput } from '../dashboard/channel-cases.mjs';

const id = digit => 'UC' + digit.repeat(22);
const mainId = id('a');
const peerId = id('b');
const secondId = id('c');
const bigId = id('d');
const subscriber = count => ({ status: 'public', count, observedAt: '2026-11-29T01:00:00Z' });
const film = (rank, channelId) => ({ title: '작품 예고편 분석 ' + rank, categoryId: '1', rank,
  channel: '제작 채널', channelId, videoId: 'film' + rank });
const profile = { kind: 'profile', channel: { id: mainId, subscribers: subscriber(90000) },
  sample: { count: 3, categories: [{ id: 'screen-analysis', label: '작품 해설·리뷰', count: 2 }] } };

test('resolves exact channel URLs, handles and IDs, and requests choices for names and legacy custom URLs', () => {
  assert.deepEqual(parseChannelInput(' youtube.com/@%ED%95%9C%EA%B8%80/videos?si=123 '), { forHandle: '@한글' });
  assert.deepEqual(parseChannelInput('https://m.youtube.com/channel/' + mainId + '/about'), { id: mainId });
  assert.deepEqual(parseChannelInput(mainId), { id: mainId });
  assert.deepEqual(parseChannelInput('https://www.youtube.com/user/example'), { forUsername: 'example' });
  assert.deepEqual(parseChannelInput('https://youtube.com/c/FilmTalk'), { q: 'FilmTalk' });
  assert.deepEqual(parseChannelInput('한글 채널'), { q: '한글 채널' });
  for (const input of ['https://youtube.com.evil.test/@a', 'https://youtube.com/watch?v=abc', 'https://evil.test/@test',
    'https://youtube.com/channel/UC', 'https://youtube.com/@x/other', 'https://youtube.com/@x%2ft', '@@', '']) {
    assert.throws(() => parseChannelInput(input), { code: 'invalid_channel' });
  }
});

test('recent public uploads on the given channel determine formats and profile reads share their cache', async () => {
  const calls = [];
  let keyReads = 0;
  const transport = async (url, { headers }) => {
    assert.equal(headers['X-Goog-Api-Key'], 'test-key');
    assert.equal(url.searchParams.has('key'), false);
    const resource = url.pathname.split('/').at(-1);
    calls.push(resource);
    let items;
    if (resource === 'channels') {
      assert.equal(url.searchParams.get('forHandle'), '@한글');
      items = [{ id: mainId, snippet: { title: '한글', customUrl: '@한글' },
        statistics: { subscriberCount: '0' }, contentDetails: { relatedPlaylists: { uploads: 'uploads' } } }];
    } else if (resource === 'playlistItems') {
      assert.equal(url.searchParams.get('maxResults'), '12');
      items = ['1','2','3','4'].map(videoId => ({ contentDetails: { videoId } }));
    } else {
      items = ['1','2','3','4'].map((id, index) => ({ id, snippet: { title: '영화 리뷰 ' + id,
        categoryId: '1', channelId: index === 3 ? peerId : mainId }, status: { privacyStatus: index === 2 ? 'unlisted' : 'public' } }));
    }
    return Response.json({ items });
  };
  const read = createProfileReader({ readKey: async () => { keyReads++; return 'test-key'; }, transport });
  const [a,b] = await Promise.all([read('@한글'), read('youtube.com/@한글')]);
  assert.equal(keyReads, 1);
  assert.deepEqual(calls, ['channels','playlistItems','videos']);
  assert.equal(a, b);
  assert.equal(a.channel.subscribers.count, 0);
  assert.equal(a.sample.count, 2);
  assert.deepEqual(a.sample.categories.map(c => [c.id, c.count]), [['screen-analysis', 2]]);
  assert.equal(a, await read('@한글'));
});

test('display names require an explicit choice even with one search hit', async () => {
  const read = createProfileReader({ readKey: async () => 'key', transport: async url => {
    if (url.pathname.endsWith('/search')) return Response.json({ items: [{ id: { channelId: mainId }, snippet: { title: 'Study' } }] });
    assert.equal(url.searchParams.get('id'), mainId);
    return Response.json({ items: [{ id: mainId, snippet: { title: 'Study', customUrl: '@study' }, statistics: { hiddenSubscriberCount: true } }] });
  } });
  const result = await findCases({ input: 'Study', readProfile: read });
  assert.equal(result.kind, 'choices');
  assert.equal(result.choices[0].id, mainId);
  assert.equal(result.choices[0].subscribers.status, 'hidden');
});

test('matches actual recent formats and reported size, excludes self, returns one per peer and preserves ranks', async () => {
  const country = { code: 'KR', observedAt: '2026-11-29T00:00:00Z', videos: [
    film(1,mainId), film(12,peerId), film(8,peerId), film(30,secondId), film(2,bigId),
    { ...film(4,id('e')), title: 'Music Video', categoryId: '10' }, film(40,null),
  ] };
  const match = await findCases({ input: 'x', country, readProfile: async () => profile, readStats: async ids => {
    assert.deepEqual(ids, [peerId, secondId, bigId]);
    return new Map([[peerId,subscriber(92000)],[secondId,subscriber(20000)],[bigId,subscriber(3500000)]]);
  } });
  assert.equal(match.matchCount, 2);
  assert.deepEqual(match.matches.map(m=>m.rank), [8,30]);
  assert.equal(match.matches[0].support, 2);
  const hidden = await findCases({ input:'x', country,
    readProfile: async () => ({...profile, channel: {...profile.channel, subscribers:{status:'hidden',count:null}}}),
    readStats: () => assert.fail('no size lookup for hidden input') });
  assert.equal(hidden.sizeBand, null);
  assert.equal(hidden.matchCount, 3);
  const empty = await findCases({input:'x',country,readProfile:async()=>({...profile,sample:{count:0,categories:[]}}),
    readStats:()=>assert.fail('empty scope')});
  assert.deepEqual(empty.matches, []);
});

test('case evidence uses the same video on consecutive days and preserves missing and signed measurements', async () => {
  const observedAt = '2026-11-30T00:00:00Z';
  const from = '2026-11-29T00:00:00Z';
  const country = { code: 'KR', observedAt, videos: [
    { ...film(1, peerId), views: '9007199254741101' }, { ...film(2, secondId), views: '120' },
    { ...film(3, bigId), views: '800' },
  ] };
  const result = await findCases({ input: 'x', country, readProfile: async () => profile,
    readStats: async ids => new Map(ids.map(id => [id, subscriber(90000)])),
    readPrevious: async (code, day) => {
      assert.deepEqual([code, day], ['KR', '2026-11-30']);
      return new Map([['film1', { views: '9007199254741000', observedAt: from }],
        ['film2', { views: '124', observedAt: from }], ['film3', { views: '500', observedAt }]]);
    } });
  assert.deepEqual(result.matches.map(m => [m.support, m.growth?.increase]), [[2, '101'], [2, '-4'], [2, undefined]]);
  assert.equal(result.matches[0].growth.from, from);
});
