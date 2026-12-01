import test from 'node:test';
import assert from 'node:assert/strict';
import { categories, classifyVideo } from '../dashboard/categories.mjs';
import { enrichVideo } from '../dashboard/chart.mjs';

test('a game trailer, a film trailer and commentary on the same film have distinct categories', () => {
  const fixtures = [
    [{ title: 'Mecha Base Trailer | Tower Defense Simulator', categoryId: '1' }, 'game-release'],
    [{ title: 'Hello Kadhal Trailer', tags: ['Hello Kadhal movie trailer'], categoryId: '10' }, 'screen'],
    [{ title: 'Avengers: Doomsday | Final Trailer', categoryId: '24' }, 'screen'],
    [{ title: 'วิเคราะห์ตัวอย่างสุดท้าย Avengers: Doomsday', categoryId: '1' }, 'screen-analysis'],
    [{ title: '어벤져스: 둠스데이 예고편 나노 분석', categoryId: '1' }, 'screen-analysis'],
    [{ title: 'BODY GAME | BL AI Drama | Official Trailer', categoryId: '22' }, 'screen'],
    [{ title: 'Doomsday Final Trailer Reaction + Krillion', categoryId: '20' }, 'screen-analysis'],
    [{ title: 'Alias Rukmini Trailer', channel: 'Unanimous Productions', tags: ['Rukmini Songs'], categoryId: '24' }, 'screen'],
  ];
  for (const [video, expected] of fixtures) assert.equal(classifyVideo(video).id, expected, video.title);
});

test('format markers distinguish music, live streams and game tournaments', () => {
  assert.equal(classifyVideo({ title: 'Minecraft LIVE #20', categoryId: '22' }).id, 'gaming');
  assert.equal(classifyVideo({ title: 'PMGC 2026 WATCHPARTY', categoryId: '20' }).id, 'esports');
  assert.equal(classifyVideo({ title: 'Touch -Special Live Performance-', categoryId: '10' }).id, 'music-stage');
  assert.equal(classifyVideo({ title: 'French House Remix', categoryId: '10' }).id, 'music-mix');
  assert.equal(classifyVideo({ title: '【MV full】OST Netflix Season 2', categoryId: '10' }).id, 'music');
  assert.equal(classifyVideo({ title: 'Shiki Shiki Shake Budots', categoryId: '27' }).id, 'music');
});

test('uses cited primary evidence, then the original category, then an explicit unclassified status', () => {
  const result = classifyVideo({ title: 'The new level', tags: ['Minecraft'], categoryId: '22' });
  assert.equal(result.id, 'people');
  assert.equal(result.method, 'registered');
  assert.equal(result.registeredGenre.id, '22');
  assert.equal(classifyVideo({ title: '#Minecraft', tags: ['Minecraft'] }).id, 'unclassified');
  const fallback = classifyVideo({ title: 'Closer', categoryId: 10, tags: ['Netflix'] });
  assert.equal(fallback.id, 'music');
  assert.match(fallback.basis, /YouTube 등록 장르/u);
  assert.equal(classifyVideo({ title: 'Closer', tags: { bad: true }, categoryId: '999' }).id, 'unclassified');
  assert.equal(classifyVideo().label, categories.find(category => category.id === 'unclassified').label);
});

test('provider subjects resolve misleading registration; competing subjects and editorial guesses stay distinguishable', () => {
  const topics = (...pages) => ({ topicCategories: pages.map(page => 'https://en.wikipedia.org/wiki/' + page) });
  const kobe = { title: 'Kobe’s Top 5 Players Of All-Time 😱', channel: 'Productions', categoryId: '22',
    category: { id: 'screen-analysis' }, topicDetails: topics('Basketball', 'Sport') };
  const category = enrichVideo(kobe).category;
  assert.deepEqual([category.id, category.method, category.registeredGenre.id], ['sports', 'youtubeTopic', '22']);
  assert.match(category.basis, /Basketball/);
  assert.equal(classifyVideo({ ...kobe, topicDetails: null }).id, 'people');
  assert.equal(classifyVideo({ title: '여친 얼굴에 몰래 수염 그린 남친의 최후ㅋㅋ', categoryId: '27',
    topicDetails: topics('Entertainment', 'Humour') }).id, 'entertainment');
  assert.equal(classifyVideo({ title: 'Which one?', topicDetails: topics('Sport', 'Food') }).method, 'unclassified');
  assert.equal(classifyVideo({ title: 'Movie review', categoryId: '22', topicDetails: topics('Basketball') }).id, 'unclassified');
  assert.equal(classifyVideo({ title: 'Avengers trailer review', topicDetails: topics('Film') }).method, 'editorial');
});
