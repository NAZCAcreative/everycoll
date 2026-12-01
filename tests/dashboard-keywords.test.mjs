import test from 'node:test';
import assert from 'node:assert/strict';
import { extractKeywords, summarizeCategoryKeywords } from '../dashboard/keywords.mjs';

test('prefers a title-matching uploader tag, merges aliases, preserves names and records provenance', () => {
  const result = extractKeywords({
    title: "GOOD MOURNING (Feat. BE'O)",
    tags: ['official music video', "BE'O", 'Good Mourning', '#goodmourning', 'ASH ISLAND'],
  });
  assert.deepEqual(result, [
    { text: 'Good Mourning', source: 'tag' },
    { text: "BE'O", source: 'tag' },
    { text: 'ASH ISLAND', source: 'tag' },
  ]);
});

test('extracts a work from a non-Latin title while filtering a Japanese release date', () => {
  assert.deepEqual(extractKeywords({ title: '『劇場版 陰の実力者になりたくて！ 残響編』予告映像｜2027.05 ROADSHOW' }), [
    { text: '劇場版 陰の実力者になりたくて！ 残響編', source: 'title' },
  ]);
});

test('finds a Latin title embedded in Thai despite unrelated uploader tags', () => {
  const result = extractKeywords({
    title: "เมื่อ ' นักมาร์เวลวิทยา ' วิเคราะห์ตัวอย่างสุดท้าย Avengers: Doomsday",
    tags: ['ScoopViewfinder', 'รายการViewfinder', 'รายการหนัง'],
  });
  assert.deepEqual(result[0], { text: 'Avengers: Doomsday', source: 'title' });
});

test('uses hashtags without inventing translations and skips unsupported filler, numeric IDs and links', () => {
  assert.deepEqual(extractKeywords({ title: 'Official Trailer #चंद्रयान', tags: ['2026', 'https://example.com/a'] }), [
    { text: 'चंद्रयान', source: 'title' },
  ]);
  assert.deepEqual(extractKeywords({ title: 'Official Music Video #7 4K', tags: ['Shorts', '123'] }), []);
  assert.deepEqual(extractKeywords({ title: null, tags: [{}, 1, null, ' '] }), []);
  assert.deepEqual(extractKeywords({ tags: ['M/V'] }), []);
});

test('category keywords count distinct videos in the selected category and merge spelling variants', () => {
  const video = (videoId, categoryId, words) => ({
    videoId, category: { id: categoryId }, keywords: words.map(text => ({ text })),
  });
  const videos = [
    video('a', 'games', ['Minecraft', 'ＰＶＰ', 'only-once']),
    video('b', 'games', ['minecraft', 'PVP', 'pvp']),
    video('b', 'games', ['MINECRAFT']),
    video('c', 'music', ['PVP']),
  ];
  assert.deepEqual(summarizeCategoryKeywords(videos), {
    games: [{ text: 'Minecraft', count: 2 }, { text: 'ＰＶＰ', count: 2 }],
    music: [],
  });
});
