import assert from 'node:assert/strict';
import test from 'node:test';
import { matchChartKeywords, mergeRows, recommendKeywords, titleSearch } from '../dashboard/recommendations.mjs';

function video(rank, title, tags = [], videoId = String(rank)) {
  return { rank, title, tags, videoId };
}

test('rank and metadata weights reflect distinct videos with verifiable evidence positions', () => {
  const data = [
    video(70, 'Beacon Harbor', [], 'first'), // Same upload appears twice in this chart.
    video(1, 'Beacon Harbor', ['Beacon Harbor', '#ＢＥＡＣＯＮ　ＨＡＲＢＯＲ'], 'first'),
    video(9, 'Beacon Harbor'),
    video(21, 'Mars Mission', ['Beacon Harbor']),
    video(90, 'Quiet Meadow', ['Quiet Meadow']),
  ];
  const results = recommendKeywords(data);
  const beacon = results.find(item => item.term === 'Beacon Harbor');
  assert.deepEqual(beacon, { rank: 1, term: 'Beacon Harbor', score: 33.3, videoCount: 3,
    bestRank: 1, tagCount: 2, titleCount: 2, videoRanks: [1, 9, 21],
    evidenceWeight: 1, scoreContributions: [{ rank: 1, strength: 1 }],
    channelCount: 0, unknownChannelVideoCount: 3, evidence: [
      { rank: 1, source: 'both', tag: '#ＢＥＡＣＯＮ　ＨＡＲＢＯＲ' }, { rank: 9, source: 'title' },
      { rank: 21, source: 'tag', tag: 'Beacon Harbor' }] });
  const strength = 1 - 89 / 198;
  assert.equal(results.find(item => item.term === 'Quiet Meadow').score,
    Math.round(1000 * strength / (strength + 2)) / 10);
  assert.deepEqual(recommendKeywords([...data].reverse()), results);
  assert.deepEqual(recommendKeywords(data, { limit: 2 }), results.slice(0, 2));
});

test('tag-only recommendations need repeated selected tags; short substrings and metadata stuffing get no extra votes', () => {
  const data = [
    video(1, 'Cartography', ['art', 'unrelated-a', 'unrelated-b', 'unrelated-c', 'unrelated-d']),
    video(2, 'Starting Early', ['Art']),
    video(3, 'Quiet Evening', ['one', 'two', 'three', 'four', 'art']),
  ];
  const results = recommendKeywords(data);
  const art = results.find(item => item.term.toLowerCase() === 'art');
  assert.deepEqual(art.videoRanks, [1, 2]);
  assert.equal(art.titleCount, 0);
  assert.equal(art.tagCount, 2);
  assert.ok(results.every(item => !item.term.startsWith('unrelated')));
});

test('normalizes punctuation and alphanumeric spellings, and suppresses only related overlapping topics', () => {
  const data = Array.from({ length: 5 }, (_, i) => video(i + 1, 'Orion Mission', ['Orion Mission']));
  data.push(video(6, 'Orion'), video(7, 'GTA5', ['GTA5']), video(8, 'ＧＴＡ ５', ['gta 5']), video(9, 'GTA 6'));
  const results = recommendKeywords(data);
  const mission = results.find(item => item.term === 'Orion Mission');
  assert.deepEqual(mission.videoRanks, [1, 2, 3, 4, 5]); // No extra evidence from the suppressed term.
  assert.ok(!results.some(item => item.term === 'Orion'));
  assert.deepEqual(results.find(item => item.term === 'GTA5').videoRanks, [7, 8]);
  assert.deepEqual(results.find(item => item.term === 'GTA 6').videoRanks, [9]);
});

test('preserves grounded native-language terms, rejects noise and leaves sparse source rankings short', () => {
  const data = [video(2, '무지개', ['무지개']), video(9, '第八回【星の海】', ['星の海']),
    video(21, 'Official Final Trailer', ['Korean Single Version']),
    video(38, 'ㅋㅋㅋㅋ #Shorts', ['YouTube ver']), video(1001, 'Outside the chart')];
  const results = recommendKeywords(data);
  assert.ok(results.find(item => item.term === '무지개'));
  assert.ok(results.find(item => item.term.includes('星の海')));
  assert.ok(results.length < 100);
  assert.ok(results.every(item => !/shorts|trailer|version|youtube|ㅋㅋ|outside/i.test(item.term)));
  assert.deepEqual(recommendKeywords([]), []);
  assert.deepEqual(recommendKeywords(data, { limit: 0 }), []);
});

test('counts distinct channel IDs and rates evidence down to original rank 1000', () => {
  const data = [
    { ...video(2, 'Northern Light'), channelId: 'channel-a', channel: 'Alice' },
    { ...video(101, 'Northern Light'), channelId: 'channel-a', channel: 'Later name' },
    { ...video(600, 'Deep Space', ['Northern Light']), channelId: 'channel-b', channel: 'Alice' },
    video(1000, 'Northern Light'),
  ];
  const term = recommendKeywords(data).find(result => result.term === 'Northern Light');
  assert.deepEqual(term.videoRanks, [2, 101, 600, 1000]);
  assert.equal(term.channelCount, 2);
  assert.equal(term.unknownChannelVideoCount, 1);
  assert.deepEqual(term.evidence.map(e => e.source), ['title', 'title', 'tag', 'title']);
  const weight = 0.8 * (1 - 1 / 198) + 0.45 * (50 / 600);
  assert.equal(term.evidenceWeight, weight);
  assert.equal(term.score, Math.round(1000 * weight / (weight + 2)) / 10);
});

function channelVideo(rank, term, channelId, originRank = 1) {
  return { ...video(rank, term, [term]), channelId, chartOrigin: { type: 'category', rank: originRank } };
}

test('distinct channels have a fixed scale across competing keywords and repeated uploads', () => {
  const term = 'Beacon Harbor';
  const sameChannel = Array.from({ length: 10 }, (_, i) => channelVideo(i + 1, term, 'beacon'));
  sameChannel[0].chartOrigin.rank = 100;
  const solo = recommendKeywords(sameChannel)[0];
  assert.equal(solo.score, 33.3);
  assert.deepEqual(solo.scoreContributions, [{ rank: 2, strength: 1 }]);
  const twoChannels = [...sameChannel, channelVideo(11, term, 'lighthouse')];
  const otherTopic = Array.from({ length: 6 }, (_, i) => channelVideo(20 + i, 'Crystal Cove', 'other-' + i));
  const pairs = recommendKeywords([...twoChannels, ...otherTopic]);
  assert.deepEqual(pairs.map(item => [item.term, item.score]), [['Crystal Cove', 75], [term, 50]]);
  assert.equal(recommendKeywords(twoChannels)[0].score, pairs[1].score);
  assert.equal(pairs[1].evidenceWeight, pairs[1].scoreContributions.reduce((sum, item) => sum + item.strength, 0));
  // Frequency-based collection seeds can keep the more frequently observed term first.
  assert.deepEqual(matchChartKeywords([...twoChannels, ...otherTopic]).collectionSeeds().map(s => s.term), [term, 'Crystal Cove']);
});

test('unidentified channels can stand alone and never inflate independent corroboration', () => {
  const term = 'Quiet Meadow';
  const data = [channelVideo(1, term, '', null), channelVideo(2, term, null, 1), channelVideo(3, term, 'identified', 100)];
  const candidate = recommendKeywords(data)[0];
  assert.equal(candidate.channelCount, 1);
  assert.equal(candidate.unknownChannelVideoCount, 2);
  assert.deepEqual(candidate.scoreContributions, [{ rank: 1, strength: 1 }]);
  const stronger = recommendKeywords([...data, channelVideo(4, term, 'second', 1)])[0];
  assert.deepEqual(stronger.scoreContributions.map(match => match.rank), [4, 3]);
  assert.equal(stronger.evidenceWeight, 1.5);
  assert.equal(stronger.score, 42.9);
});

test('equal evidence keeps equal scores even in sparse charts', () => {
  const data = [channelVideo(3, 'Beacon Harbor', 'a', 8), channelVideo(4, 'Quiet Meadow', 'b', 8)];
  const [first, second] = recommendKeywords(data);
  assert.equal(first.score, second.score);
  assert.ok(first.score < 33.3);
});

test('up to 1000 terms can have independent grounded evidence', () => {
  const data = Array.from({ length: 1000 }, (_, i) => video(i + 1, 'Orbit Sector ' + (1000 + i)));
  const all = recommendKeywords(data);
  assert.equal(all.length, 1000);
  assert.equal(all.at(-1).rank, 1000);
  assert.ok(all.at(-1).score > 0);
});

test('a term is found once per title, in title order, and never across two titles', () => {
  const find = titleSearch([' red apple ', ' apple apple pie ', ' green ', ' pie red ', ' apple ']);
  assert.deepEqual(find(' apple '), [0, 1, 4]);
  assert.deepEqual(find(' red '), [0, 3]);
  assert.deepEqual(find(' pie red '), [3]);
  assert.deepEqual(find(' green pie '), []);
  assert.deepEqual(titleSearch([])(' apple '), []);
  assert.deepEqual(mergeRows([0, 3, 4], [1, 3, 9]), [0, 1, 3, 4, 9]);
  assert.deepEqual(mergeRows([], [2]), [2]);
  assert.deepEqual(mergeRows([5], []), [5]);
});
