import { extractKeywords, isContentWord } from './keywords.mjs';
import { cleanTerm, isKeywordCandidate, keyOf, matchChartKeywords, mergeRows, titleNeedle, titleSearch } from './recommendations.mjs';
import { topicKeywordLimit } from '../worker/youtube-topics.mjs';

const noise = /(?:https?:\/\/|www\.|(?:^|[^\p{L}\p{N}])(?:[a-z0-9-]+\.)+(?:com|net|org|ru|co|tv|io|gg|me|vn|jp|kr|in|id|ph)(?=[/?#\s]|$)|\b(?:click here|like and subscribe|sub4sub|follow for more|free download|for you page)\b|(?:^|\s)(?:foryou|fyp|shortsfeed|viralvideo)(?:\s|$)|(\p{L})\1{4,})/iu;
const dateOrId = /^(?:UC[A-Za-z0-9_-]{22}|\d{2,4}년(?:\s*\d{1,2}월)?|\d{4}年(?:\d{1,2}月)?|(?:ep|episode|part|season|day)\s*\d+)$/iu;

// Country/topic searches can return titles in several languages. Ignore standalone
// function words and domain suffixes without removing them from names or phrases.
const topicFiller = new Set((
  'am are was were be been being can cannot could may might must shall should will would do does did done ' +
  'has had having no not yes who whom whose where there then than these those they them their theirs i am im its ' +
  'she her him his ours yours mine any each both very also again only one make makes made ' +
  'de del el la las los en es al lo con por para un una uno unos unas que qué te se su sus ' +
  'le les des du au aux et une ce ces ça est pour sur dans ne pas tu il elle nous vous ils elles ' +
  'da das dos e um uma em ou ao aos com não na nos pra ' +
  'il gli di dei degli delle nel nella per che è una ' +
  'der die das den dem ein eine im zum zur und mit sie ist sind ich nicht auch ' +
  'ka ke ki ko kaise kya aur hai hain nahi kaun se ये यह का को से और ' +
  '하면 하는 하기 해서 했던 되는 되면 있는 없는 정말 너무 절대 바로 지금 ' +
  'com net org www http https'
).split(/\s+/u));

export function collectChartKeywords(videos, limit = 1000, ignoredWords) {
  const enriched = videos.map(video => ({ ...video, keywords: extractKeywords(video) }));
  return collectKeywords(enriched, matchChartKeywords(enriched).collectionSeeds(), limit, ignoredWords);
}

export function collectTopicKeywords(videos) {
  return collectChartKeywords(videos, topicKeywordLimit, topicFiller);
}

export function presentStoredKeyword(row) {
  return { ...row, kind: 'observed', videoRanks: row.evidence.map(entry => entry.rank) };
}

// Keep every independently observed tag, including tags used by only one uploader.
// Recommended terms also seed title matching when filters have removed the tagged video.
export function collectKeywords(videos, recommendations = [], limit = 1000, ignoredWords) {
  const take = Number.isInteger(limit) ? Math.max(0, Math.min(1000, limit)) : 1000;
  if (!take || !Array.isArray(videos) || !videos.length) return [];
  const ordered = videos.filter(v => v && Number.isInteger(v.rank) && v.rank > 0 && v.rank <= 1000).sort((a, b) => a.rank - b.rank);
  const videoIds = new Set(ordered.map(video => video.videoId).filter(Boolean));
  const candidates = new Map();
  function candidate(raw) {
    if (typeof raw !== 'string' || !raw || raw.length > 120 || noise.test(raw) || videoIds.has(raw)) return;
    const term = cleanTerm(raw);
    const key = keyOf(term);
    if (!isKeywordCandidate(key, term) || dateOrId.test(term) || videoIds.has(term)) return;
    const words = key.match(/[\p{L}\p{M}\p{N}]+/gu) || [];
    if (words.length > 6 || !words.some(word => isContentWord(word) && !ignoredWords?.has(word))) return;
    let item = candidates.get(key);
    if (!item) {
      item = { term, needle: titleNeedle(key), tags: new Map(), recommendedRank: Infinity };
      candidates.set(key, item);
    }
    return item;
  }
  for (const recommendation of recommendations || []) {
    const entry = candidate(recommendation.term);
    if (entry) entry.recommendedRank = recommendation.rank;
  }

  const rows = [];
  const usedIds = new Set(), usedRanks = new Set();
  for (const video of ordered) {
    if (usedRanks.has(video.rank) || (video.videoId && usedIds.has(video.videoId))) continue;
    usedRanks.add(video.rank);
    if (video.videoId) usedIds.add(video.videoId);
    rows.push({ rank: video.rank, channelId: video.channelId, title: ' ' + keyOf(video.title || '') + ' ' });
    const tags = Array.isArray(video.tags) ? video.tags : [];
    for (const raw of tags) {
      const item = candidate(raw);
      if (item && !item.tags.has(video.rank)) item.tags.set(video.rank, raw);
    }
    // Include substantive title phrases from videos whose uploader supplied no tags
    // or whose three prominent terms were all uploader tags.
    const titleTerms = tags.length || !Array.isArray(video.keywords)
      ? extractKeywords({ title: video.title, videoId: video.videoId }) : video.keywords;
    for (const { text } of titleTerms) candidate(text);
  }
  const collected = [];
  const titled = titleSearch(rows.map(row => row.title));
  const rowOf = new Map(rows.map((row, index) => [row.rank, index]));
  for (const item of candidates.values()) {
    const evidence = [];
    const videoRanks = [], channels = new Set();
    let titleCount = 0, tagCount = 0, unknownChannelVideoCount = 0;
    const inTitles = titled(item.needle);
    let seen = 0;
    // Tags were recorded in rank order, the order of the rows.
    for (const index of mergeRows(inTitles, Array.from(item.tags.keys(), rank => rowOf.get(rank)))) {
      const row = rows[index];
      const title = inTitles[seen] === index;
      if (title) seen++;
      const tag = item.tags.get(row.rank);
      videoRanks.push(row.rank);
      if (row.channelId) channels.add(row.channelId);
      else unknownChannelVideoCount++;
      if (title) titleCount++;
      if (tag) tagCount++;
      evidence.push({ rank: row.rank, source: title ? (tag ? 'both' : 'title') : 'tag', ...(tag ? { tag } : {}) });
    }
    if (!videoRanks.length) continue;
    collected.push({ kind: 'observed', term: item.term, recommendedRank: item.recommendedRank, videoCount: videoRanks.length,
      channelCount: channels.size, unknownChannelVideoCount, bestRank: videoRanks[0], titleCount, tagCount, videoRanks, evidence });
  }
  collected.sort((a, b) => b.channelCount - a.channelCount || b.videoCount - a.videoCount || b.titleCount - a.titleCount
    || a.recommendedRank - b.recommendedRank || a.bestRank - b.bestRank || (a.term < b.term ? -1 : a.term > b.term ? 1 : 0));
  return collected.slice(0, take).map(({ recommendedRank, ...fields }, index) => ({ rank: index + 1, ...fields }));
}
