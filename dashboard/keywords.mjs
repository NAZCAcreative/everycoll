// Keep the displayed text in its original language. Normalization is for matching only.
const wordPattern = /[\p{L}\p{M}\p{N}]+(?:['’&-][\p{L}\p{M}\p{N}]+)*/gu;
const stopWords = new Set((
  'a an and at by for from in is it of on or the this to vs with x feat ft ' +
  'official video music mv m/v audio lyrics lyric visualizer teaser trailer live hd 4k full ' +
  'youtube shorts short fyp fypシ trending trend viral shortsfeed subscribe reel reels ' +
  'new latest best top playlist version premiere reaction edit episode part season gameplay ' +
  'theaters final tv ost roadshow grand concept subtitled subtitles song songs english visualiser ' +
  'if you finally figured out clue connection starring featuring movie movies funny latest mashup ' +
  '公式 予告 予告映像 映像 配信 公開 全国公開 영상 공식 뮤비 예고 예고편 메인 ' +
  '아니 진짜 와 대박 역대급 총정리 최종 유튜브 쇼츠 추천 떡밥 핫한 무엇 실화 ㄷㄷ ' +
  'официальный трейлер клип премьера обзор видео субтитры тв-спот на но мы ' +
  'dan yang di dari lagu lirik kenapa saya của có gì cuối cùng ' +
  'của và trong fullhd'
).split(/\s+/));
const quietPhrases = /^(?:in (?:theaters|cinemas)\b|episode\s+\d|day\s*\d|\d+(?:화|회|탄|편)|시즌\s*\d|премьера клипа$|\d{4}年\d{1,2}月|\d{4}[./-]\d{1,2}\b)/i;
const boilerplate = /\b(?:official\s+(?:music\s+video|m\s*\/\s*v|mv|video|audio|trailer)|(?:final|launch|teaser)\s+trailer|live performance|trailer breakdown)\b/gi;
const hashtags = /(?:^|[\s(\[{])#([\p{L}\p{N}_][\p{L}\p{M}\p{N}_-]*)/gu;
const brackets = /[\[({【「『≪《“‘"]([^\](){}【】「」『』≪≫《》“”‘’"]{2,80})[\])}】」』≫》”’"]/gu;
const dividers = /\s+[-–—/]\s+|[|｜♫♪•,;!！?？…]|\.{2,}|\b(?:feat|ft)\.?(?=\s|[\p{Lu}])|\p{Extended_Pictographic}/giu;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
// Adjacent capitalized words or a name and subtitle, including inside a
// mixed-script sentence. Reject the entire span if it contains filler.
const properNames = /(?<![\p{L}\p{M}\p{N}])[A-Z][\p{Script=Latin}\p{M}0-9'-]*(?:(?:\s*:\s*|\s+)[A-Z][\p{Script=Latin}\p{M}0-9'-]*){1,4}(?![\p{L}\p{M}\p{N}])/gu;
const conversationalEnding = /(?:습니다|셨어요|하네요|했어요|이에요|까요)[ㄷㅋㅎ]*$/u;

// A chart repeats the same words and tags thousands of times, and Unicode
// normalization is the slowest step of reading one, so short answers are kept.
function remembered(compute) {
  const known = new Map();
  return value => {
    if (value.length > 48) return compute(value);
    let result = known.get(value);
    if (result === undefined) {
      if (known.size >= 50_000) known.clear();
      known.set(value, result = compute(value));
    }
    return result;
  };
}

const folded = remembered(value => value.normalize('NFKC').toLowerCase());
const identity = remembered(value => folded(value).replace(/[^\p{L}\p{M}\p{N}]/gu, ''));

export function isContentWord(word) {
  const value = folded(word);
  return /\p{L}/u.test(value) && !stopWords.has(value)
    && !/^(?:\d+(?:p|k|th|nd|rd|st)|ep\d+|day\d+|[ㅋㅎㄷ]+)$/u.test(value);
}

function topicKey(words) {
  return words.filter(isContentWord).map(identity).join('');
}

function tidy(text) {
  return text.trim().replace(/^[#@\s\p{P}]+|[\s\p{P}]+$/gu, '').replace(/\s+/g, ' ');
}

// Long headlines without separators still have useful names or nouns. ICU word
// segmentation covers scripts without spaces (e.g. Japanese and Thai).
function wordsFromHeadline(headline) {
  const words = headline.match(wordPattern) || [];
  if (words.some(word => /[\p{Script=Thai}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word))) {
    return Array.from(segmenter.segment(headline)).filter(part => part.isWordLike).map(part => part.segment);
  }
  return words;
}

export function extractKeywords({ title = '', tags = [], videoId } = {}) {
  const headline = typeof title === 'string' ? title : '';
  const titleKey = identity(headline);
  const titleWords = new Set((folded(headline).match(wordPattern) || []).filter(isContentWord));
  const candidates = new Map();

  function add(raw, source, priority) {
    const text = tidy(raw);
    const key = identity(text);
    const words = text.match(wordPattern) || [];
    const topic = topicKey(words);
    if (key.length < 2 || text.length > 42 || words.length > 6 || !topic || stopWords.has(folded(text))) return;
    if (quietPhrases.test(text) || /(?:https?:\/\/|www\.|\.com\b)/i.test(raw) || text === videoId) return;
    const previous = candidates.get(key);
    if (previous && previous.priority >= priority) return;
    const offset = titleKey.indexOf(key);
    const titleOrder = offset < 0 ? Number.MAX_SAFE_INTEGER : offset;
    candidates.set(key, { text, source, priority, topic, titleOrder });
  }

  for (const tag of Array.isArray(tags) ? tags : []) {
    if (typeof tag !== 'string' || !tag.trim()) continue;
    const words = folded(tag).match(wordPattern) || [];
    const exact = titleKey.includes(identity(tag));
    const shared = words.some(word => titleWords.has(word));
    add(tag, 'tag', exact ? 110 : shared ? 98 : 72);
  }

  for (const match of headline.matchAll(hashtags)) add(match[1], 'title', 100);
  const withoutTags = headline.replace(hashtags, ' ');
  for (const match of withoutTags.matchAll(brackets)) {
    const phrase = match[1].replace(boilerplate, ' ').replace(/^(?:feat|ft)\.?\s*/i, '');
    add(phrase, 'title', 90);
  }

  const parts = withoutTags.replace(brackets, ' | ').replace(boilerplate, ' | ').split(dividers);
  for (const part of parts) {
    const phrase = tidy(part);
    if (!phrase || quietPhrases.test(phrase)) continue;
    const words = phrase.match(wordPattern) || [];
    const hasFiller = words.some(word => ['아니', '진짜', '와', 'ㄷㄷ', '하네요'].includes(word));
    if (!hasFiller && words.length <= 5 && !conversationalEnding.test(phrase)) add(phrase, 'title', 80);
    for (const match of phrase.matchAll(properNames)) {
      const nameWords = match[0].match(wordPattern);
      if (nameWords.every(isContentWord)) add(match[0], 'title', 79);
    }
    for (const word of wordsFromHeadline(phrase)) {
      if (word.length < 2 || conversationalEnding.test(word)) continue;
      add(word, 'title', /[\p{Lu}]/u.test(word[0]) ? 45 : 40);
    }
  }

  const selected = [];
  const ranked = [...candidates.values()].sort((a, b) => b.priority - a.priority || a.titleOrder - b.titleOrder);
  for (const item of ranked) {
    // Do not spend two chips on an alias fully contained in a selected name.
    if (selected.some(other => other.topic.includes(item.topic) || item.topic.includes(other.topic))) continue;
    selected.push(item);
    if (selected.length === 3) break;
  }
  return selected.map(({ text, source }) => ({ text, source }));
}

// The chart is in country-rank order. For equal counts, keep the term that
// first appears higher on the chart, with its original spelling.
export function summarizeCategoryKeywords(videos) {
  const groups = new Map();
  for (const video of videos) {
    const id = video.category.id;
    if (!groups.has(id)) groups.set(id, new Map());
    const terms = groups.get(id);
    for (const { text } of video.keywords) {
      const key = folded(text).trim().replace(/\s+/gu, ' ');
      if (!terms.has(key)) terms.set(key, { text, videoIds: new Set() });
      terms.get(key).videoIds.add(video.videoId || video.rank);
    }
  }
  return Object.fromEntries(Array.from(groups, ([id, terms]) => {
    const repeated = Array.from(terms.values(), ({ text, videoIds }) => ({ text, count: videoIds.size }))
      .filter(term => term.count >= 2)
      .sort((a, b) => b.count - a.count)
      .slice(0, 3);
    return [id, repeated];
  }));
}
