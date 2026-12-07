import { extractKeywords } from './keywords.mjs';

// Two channel-equivalents of evidence earn half of the 100-point scale.
const halfScoreWeight = 2;

export const keywordMethod = {
  label: '추천 점수',
  halfScoreWeight,
  description: '선택한 국가 차트와 필터에 포함된 영상의 제목과 업로더 태그에서 최대 1,000개의 추천어를 추출합니다. 영상마다 대표 태그 최대 3개를 태그 단독 근거로 인정하며, 제목 근거가 전혀 없는 단어는 서로 다른 영상 두 편 이상에서 확인해야 추천합니다. 거의 같은 영상들을 가리키는 포함 관계의 단어는 구체적인 표현을 우선합니다.',
  formula: '채널마다 가장 강한 영상 한 편을 골라 근거값을 더합니다. 각 영상은 제목과 태그 양쪽에 나오면 1, 제목만이면 0.8, 대표 태그만이면 0.45에 출처 차트 순위 가중치를 곱합니다. 1~100위는 1에서 0.5까지 등간격이고 101위부터는 50을 순위로 나눕니다. 채널 ID 미확인 영상은 가장 강한 한 편만 따로 평가해 확인 채널 합계와 큰 쪽을 사용합니다. 추천 점수는 100 × 근거 합계 ÷ (근거 합계 + ' + halfScoreWeight + ')이며 소수 첫째 자리로 반올림합니다.',
};

// Skip query-independent publishing labels and calls to action across markets.
const generic = new Set((
  'all time|official|official video|official trailer|official audio|official music video|music video|musik video|' +
  'game|games|gaming|gamer|games channel|video games|shorts|latest|short video|part 1|highlights|' +
  'lyrics video|lyric video|full video|first look|out now|watch now|follow me|best songs|new song|' +
  'comics|entertainment|channel|subscribe|gila|게임|종합게임|게임방송|방송|가사|가사포함|플레이|노래|' +
  '일상|하이라이트|풀버전|생방송|본방송|플레이영상|채널|게임영상|인기|최신|実況|ゲーム|ゲーム実況|実況プレイ|ゲーム配信|' +
  '最新|本編|公式映像|予告編|チャンネル|подписка|игра|игры|видео|новинка|стрим|игровой канал|' +
  'permainan|video baru|trò chơi|เกม|เพลง|ภาพยนตร์|ฟังเพลง|संगीत|खेल|解説|実況動画|公式|tour|vi|iv|ii|iii|i|' +
  'we|us|you|he|she|me|my|our|your|their|all|that|here|how|why|what|when|which|new|old|more|but|some|into|just|real|' +
  'first|last|time|doctor|starring|featuring|released|coming soon|in theaters|all platforms|remix|reaction|' +
  'have|hi|body|life|highest|steal|vi|trailer|teaser|music|audio|release|version|tv spot|spot|final trailer|movie|mv|m/v|' +
  'nhất hiện nay|này bị|have never seen|korean single version|all time|근데|' +
  '에서|에게|으로|이야|하는|우리|내가|이제|다시|오늘|이번|그냥|영상|게임|제발|정말|까지|부터|한번|' +
  'ไม่|ไป|มา|เรา|เขา|ฉัน|ตอน|เมื่อ|กับ|ของ|เป็น|แล้ว|จาก|เลย|นี้|นั้น|กัน|เลย|ทำ|สุด|คน|เอา|โดย|จะ|ให้|ได้|อยู่|' +
  'sa|ng|ang|mga|ako|si|na|ni|mo|ko|ka|ay|ba|at|ito|ito na|lang|naman|para|siya|' +
  'не|что|это|этот|как|так|или|для|его|она|они|вы|ты|где|уже|снова|еще|ещё|из|все|всё|нет|будет|мой|кто|под|' +
  'aku|saya|kami|kita|yang|paling|tapi|ini|itu|dia|jadi|jadi apa|dengan|sama|udah|mau|apa|bisa|karena|' +
  'có|là|như|một|về|và|tôi|của|những|đã|khi|các|thì|với|cho|trên|mới|vì|được|' +
  'です|ます|これ|この|それ|から|まで|だけ|した|する|さん|どう|いる|ある|' +
  'මම|අපි|එක|මේ|එකක්|මගේ|ඇයි|සිට|ඔයා|කොහොමද|और|है|यह|इस|का|की|से|ने|में|मैं|हम|वो|पर'
).split('|'));
const joinedScript = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const jamoOnly = /^[\u1100-\u11ff\u3130-\u318f\ua960-\ua97f\ud7b0-\ud7ff\s]+$/u;
const promoFragment = /\b(?:get (?:your )?tickets|in (?:theaters|cinemas)|all platforms|what i found|what you missed|i watched|we turned|have never seen|now playing|watch now|click here|subscribe to|starring|featuring)\b|^official\b.*\bproductions?$/iu;
const formatOnly = /^(?:(?:official|final|first|main|new|music|m\/?v|movie|single|youtube|tv|spot|trailer|teaser|audio|version|ver|performance|vertical|horizontal|live|visuali[sz]er|lyrics?|hd|4k|korean|japanese|english|tamil|reaction|review|breakdown)\s*)+$/iu;
const formatSuffix = /(?:[\s|:–—-]+(?:official (?:music video|video|audio)|(?:official |final |main |launch )?trailer|(?:official )?lyrics?|gameplay|live)|\s*\bep\.?\s*\d+)\s*$/iu;

export function cleanTerm(text) {
  return text.normalize('NFC').replace(/^[\s│┃■□▶★#]+/u, '').replace(/\s+\([^()]*$/u, '')
    .replace(formatSuffix, '').trim();
}

export function keyOf(text) {
  return text.normalize('NFKC').toLowerCase()
    .replace(/(?<![\p{L}\p{M}\p{N}])#(?=[\p{L}\p{M}\p{N}])/gu, '')
    .replace(/['’‘ʼ]/gu, '')
    .replace(/([a-z]{2,})(?=\d)/gu, '$1 ')
    .replace(/[^\p{L}\p{M}\p{N}+#&]+/gu, ' ').trim();
}

// Keep word boundaries for spaced languages, and allow terms embedded in
// Japanese, Korean and Thai writing. Punctuation is normalized on both sides.
export function titleNeedle(key) {
  const start = joinedScript.test(key[0]) ? '' : ' ';
  const end = joinedScript.test(key.at(-1)) ? '' : ' ';
  return start + key + end;
}

export function isKeywordCandidate(key, term) {
  return key.length >= 2 && key.length <= 36 && /\p{L}/u.test(key) && !generic.has(key)
    && !jamoOnly.test(key) && !promoFragment.test(term) && !formatOnly.test(key);
}

const sourceStrength = { both: 1, title: 0.8, tag: 0.45 };

// Thousands of terms are each looked up in a thousand titles. Scanning the titles
// as one text finds a term's rows in a single pass. No term contains a line break.
export function titleSearch(titles) {
  const text = titles.join('\n'), starts = [];
  let offset = 0;
  for (const title of titles) {
    starts.push(offset);
    offset += title.length + 1;
  }
  return needle => {
    const rows = [];
    let row = 0;
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, starts[row])) {
      while (row + 1 < starts.length && starts[row + 1] <= at) row++;
      rows.push(row);
      if (++row === starts.length) break;
    }
    return rows;
  };
}

// The rows named by either ascending list, each once and in order.
export function mergeRows(a, b) {
  if (!b.length) return a;
  const rows = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const next = j === b.length || (i < a.length && a[i] <= b[j]) ? a[i] : b[j];
    if (a[i] === next) i++;
    if (b[j] === next) j++;
    rows.push(next);
  }
  return rows;
}

export function matchChartKeywords(videos) {
  const chart = (Array.isArray(videos) ? videos : []).filter(video => video && Number.isInteger(video.rank) && video.rank >= 1 && video.rank <= 1000)
    .sort((a, b) => a.rank - b.rank);
  const seen = new Set();
  const entries = new Map();
  const candidates = new Map();
  const tagVocabulary = new Set();
  const titleAnchors = new Set();
  const primaryRows = new Map();
  for (const video of chart) {
    const identity = video.videoId || video.rank;
    if (seen.has(identity) || entries.has(video.rank)) continue;
    seen.add(identity);
    const title = typeof video.title === 'string' ? video.title : '';
    const tags = Array.isArray(video.tags) ? video.tags.filter(tag => typeof tag === 'string') : [];
    const selected = Array.isArray(video.keywords) ? video.keywords.slice(0, 3) : extractKeywords(video);
    const tagKeys = new Map(tags.map(tag => [keyOf(cleanTerm(tag)), tag]));
    const primaryTags = new Map(selected.filter(word => word.source === 'tag').map(word => [keyOf(cleanTerm(word.text)), word.text]));
    for (const key of tagKeys.keys()) tagVocabulary.add(key);
    // A complete title, an artist/track segment or a hashtag can stand alone
    // even when the uploader supplied no tags.
    for (const part of title.split(/\s[-–—/]\s|[|｜│┃,;:()\[\]【】「」『』♫♪]|\p{Extended_Pictographic}/u)) {
      titleAnchors.add(keyOf(cleanTerm(part)));
    }
    for (const match of title.matchAll(/(?:^|\s)#([\p{L}\p{N}\p{M}_-]+)/gu)) titleAnchors.add(keyOf(match[1]));
    // A term can be corroborated by any chart title. Limit tag-only evidence
    // to the same three selected keywords that a reader sees under each video.
    const originRank = Number(video.chartOrigin?.rank);
    const sourceRank = Number.isSafeInteger(originRank) && originRank > 0 ? originRank : video.rank;
    const rankWeight = sourceRank <= 100 ? 1 - (sourceRank - 1) / 198 : 50 / sourceRank;
    const channelId = typeof video.channelId === 'string' ? video.channelId.trim() : '';
    for (const key of primaryTags.keys()) {
      if (!primaryRows.has(key)) primaryRows.set(key, []);
      primaryRows.get(key).push(entries.size);
    }
    entries.set(video.rank, { rank: video.rank, rankWeight, channelId, title: ' ' + keyOf(title) + ' ', tagKeys, primaryTags });
    const titleSeeds = tags.length ? extractKeywords({ title, videoId: video.videoId }) : [];
    for (const { text } of [...selected, ...titleSeeds]) {
      const term = cleanTerm(text);
      const key = keyOf(term);
      if (!isKeywordCandidate(key, term) || candidates.has(key)) continue;
      candidates.set(key, { term, needle: titleNeedle(key) });
    }
  }

  const scored = [];
  const byEvidenceRank = new Map();
  const listed = [...entries.values()];
  const titled = titleSearch(listed.map(entry => entry.title));
  for (const [key, { term, needle }] of candidates) {
    if (!key.includes(' ') && !tagVocabulary.has(key) && !titleAnchors.has(key)) continue;
    let weight = 0, tagCount = 0, titleCount = 0;
    const videoRanks = [], evidence = [];
    const inTitles = titled(needle);
    let seen = 0;
    for (const row of mergeRows(inTitles, primaryRows.get(key) ?? [])) {
      const entry = listed[row];
      const inTitle = inTitles[seen] === row;
      if (inTitle) seen++;
      const inTags = entry.tagKeys.has(key) || entry.primaryTags.has(key);
      const source = inTitle ? (inTags ? 'both' : 'title') : 'tag';
      weight += sourceStrength[source] * entry.rankWeight;
      titleCount += Number(inTitle);
      tagCount += Number(inTags);
      videoRanks.push(entry.rank);
      evidence.push({ rank: entry.rank, source,
        ...(inTags ? { tag: entry.tagKeys.get(key) ?? entry.primaryTags.get(key) } : {}) });
    }
    if (!videoRanks.length || (!titleCount && videoRanks.length < 2)) continue;
    const item = { key, term, weight, videoCount: videoRanks.length, bestRank: videoRanks[0], tagCount, titleCount, videoRanks, evidence };
    scored.push(item);
    for (const rank of videoRanks) {
      if (!byEvidenceRank.has(rank)) byEvidenceRank.set(rank, []);
      byEvidenceRank.get(rank).push(item);
    }
  }
  // Suppress a contained fragment only for identical evidence or, for common
  // terms, if at least 5/6 of their combined source videos are the same.
  const specific = scored.filter(item => {
    const needle = titleNeedle(item.key);
    // Only phrases occurring in a shared video can suppress one another.
    const overlapping = new Set(item.videoRanks.flatMap(rank => byEvidenceRank.get(rank)));
    const ranks = new Set(item.videoRanks);
    for (const other of overlapping) {
      const extraLength = other.key.length - item.key.length;
      if (extraLength <= 0 || extraLength > 16 || !(' ' + other.key + ' ').includes(needle)) continue;
      if (item.videoCount === 1 && item.tagCount && !other.tagCount) continue;
      const common = other.videoRanks.filter(rank => ranks.has(rank)).length;
      const union = item.videoCount + other.videoCount - common;
      if (common === union || (common >= 5 && union - common <= 2 && common * 6 >= union * 5)) return false;
    }
    return true;
  });
  return {
    recommendations(limit = 1000) {
      const take = Number.isInteger(limit) ? Math.max(0, Math.min(1000, limit)) : 1000;
      if (!take) return [];
      const ranked = specific.map(item => scoreChannels(item, entries));
      ranked.sort((a, b) => b.evidenceWeight - a.evidenceWeight || b.channelCount - a.channelCount || a.bestRank - b.bestRank || compareTerms(a, b));
      return ranked.slice(0, take).map((item, index) => ({ ...item, rank: index + 1,
        score: Math.round(1000 * item.evidenceWeight / (item.evidenceWeight + halfScoreWeight)) / 10 }));
    },
    // Observed keyword lists use frequency to choose seeds and break ties, including in older archives.
    collectionSeeds() {
      return [...specific].sort((a, b) => b.weight - a.weight || b.videoCount - a.videoCount || a.bestRank - b.bestRank || compareTerms(a, b))
        .slice(0, 1000).map(({ term }, index) => ({ term, rank: index + 1 }));
    },
  };
}

function compareTerms(a, b) {
  return a.term < b.term ? -1 : a.term > b.term ? 1 : 0;
}

function scoreChannels({ key, weight, ...item }, entries) {
  const strongest = new Map();
  let unknownChannelVideoCount = 0;
  let bestUnknown;
  for (const { rank, source } of item.evidence) {
    const { channelId, rankWeight } = entries.get(rank);
    const strength = rankWeight * sourceStrength[source];
    if (channelId) {
      const best = strongest.get(channelId);
      if (!best || strength > best.strength) strongest.set(channelId, { rank, strength });
    } else {
      unknownChannelVideoCount++;
      if (!bestUnknown || strength > bestUnknown.strength) bestUnknown = { rank, strength };
    }
  }
  let scoreContributions = [...strongest.values()].sort((a, b) => b.strength - a.strength || a.rank - b.rank);
  let evidenceWeight = scoreContributions.reduce((sum, match) => sum + match.strength, 0);
  // An unidentified upload may belong to a counted channel. Its evidence can stand alone.
  if (bestUnknown && bestUnknown.strength > evidenceWeight) {
    evidenceWeight = bestUnknown.strength;
    scoreContributions = [bestUnknown];
  }
  return { ...item, channelCount: strongest.size, unknownChannelVideoCount, evidenceWeight, scoreContributions };
}

export function recommendKeywords(videos, { limit = 1000 } = {}) {
  return matchChartKeywords(videos).recommendations(limit);
}
