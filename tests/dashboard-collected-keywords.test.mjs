import assert from 'node:assert/strict';
import test from 'node:test';
import { collectKeywords } from '../dashboard/collected-keywords.mjs';

function video(rank, title, tags, channelId, videoId = 'video-' + rank) {
  return { rank, title, tags, videoId, channelId };
}

test('keeps observed single tags, deduplicates uploads and aliases, and cites original tag spelling and title separately', () => {
  const chart = [
    video(2, 'Orbit Harbor', ['#ＯＲＢＩＴ　ＨＡＲＢＯＲ', 'Orbit Harbor', 'Quiet Nebula', 'Solstice'], 'one', 'same'),
    video(3, 'Orbit Harbor', ['Fake duplicate'], 'one', 'same'),
    video(4, 'Orion Ridge', ['orbit harbor', 'Quiet Nebula'], 'two'),
    video(6, 'Orbit Harbor', [], null),
  ];
  const all = collectKeywords(chart, [{ term: 'Orbit Harbor', rank: 1 }]);
  const orbit = all[0];
  assert.equal(orbit.kind, 'observed');
  assert.equal(orbit.score, undefined);
  assert.equal(orbit.term, 'Orbit Harbor');
  assert.deepEqual(orbit.videoRanks, [2, 4, 6]);
  assert.deepEqual(orbit.evidence, [
    { rank: 2, source: 'both', tag: '#ＯＲＢＩＴ　ＨＡＲＢＯＲ' },
    { rank: 4, source: 'tag', tag: 'orbit harbor' }, { rank: 6, source: 'title' },
  ]);
  assert.equal(orbit.channelCount, 2);
  assert.equal(orbit.unknownChannelVideoCount, 1);
  assert.equal(orbit.titleCount, 2);
  assert.equal(orbit.tagCount, 2);
  const solo = all.find(item => item.term === 'Solstice');
  assert.equal(solo.titleCount, 0);
  assert.equal(solo.tagCount, 1);
  assert.deepEqual(solo.evidence, [{ rank: 2, source: 'tag', tag: 'Solstice' }]);
  assert.ok(!all.some(item => item.term === 'Fake duplicate'));
  assert.deepEqual(collectKeywords(chart.toReversed(), [{ term: 'Orbit Harbor', rank: 1 }], 2), all.slice(0, 2));
});

test('rejects URLs, publishing noise, ID and date metadata with no artificial floor', () => {
  const rows = [video(7, 'Subscribe', ['Subscribe', 'viral', 'shorts', 'official video', 'episode 32', '1234',
    '2026년', 'https://trick.io/a', 'www.sample.xyz', 'sample.com/facts', 'click here today',
    'video-7', 'UC0000000000000000000000', 'AAAAAAA', 'Zodiac Harbor'], 'one')];
  assert.deepEqual(collectKeywords(rows).map(k => k.term), ['Zodiac Harbor']);
  assert.deepEqual(collectKeywords(rows, [], 0), []);
  assert.deepEqual(collectKeywords([], [{ term: 'Unsupported', rank: 1 }]), []);
});

test('preserves original ranks and returns at most one thousand unique observed terms', () => {
  const rows = Array.from({ length: 1000 }, (_, i) => video(i+1, 'Subscribe', ['Orbital field ' + i, 'Valley Crest'], 'channel' + i));
  const collected = collectKeywords(rows, [], 5000);
  assert.equal(collected.length, 1000);
  assert.equal(new Set(collected.map(k => k.term)).size, 1000);
  assert.equal(collected[0].term, 'Valley Crest');
  assert.equal(collected[0].videoCount, 1000);
  assert.equal(collected[0].bestRank, 1);
  assert.equal(collected[0].videoRanks.at(-1), 1000);
  assert.equal(collected.at(-1).rank, 1000);
});
