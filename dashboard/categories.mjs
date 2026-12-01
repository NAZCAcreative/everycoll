import { needsSubjectTitle, titleSubject, videoSubjects } from '../worker/regional-topics.mjs';

// One editorial category per chart entry. Keep the same rules for every country.
export const categories = [
  { id: 'music', label: '음악·뮤직비디오', description: '곡, 뮤직비디오, 가사 영상과 일반 음악 콘텐츠' },
  { id: 'music-stage', label: '음악 무대·퍼포먼스', description: '공연 실황, 커버, 안무 및 라이브 무대' },
  { id: 'music-mix', label: '리믹스·음악 모음', description: '리믹스, 매시업, 메들리와 플레이리스트' },
  { id: 'gaming', label: '게임 플레이·이슈', description: '게임 플레이, 공략, 게임 안에서 만든 이야기와 게임 관련 이슈' },
  { id: 'game-release', label: '게임 출시·업데이트', description: '게임 예고편, 업데이트 소개와 패치 소식' },
  { id: 'esports', label: 'e스포츠·게임 대회', description: '게임 대회, 리그 중계 및 프로 경기 분석' },
  { id: 'screen', label: '영화·시리즈·애니', description: '영화, 드라마, 애니메이션의 작품 영상과 예고편' },
  { id: 'screen-analysis', label: '작품 해설·리뷰', description: '영화와 시리즈의 해설, 리뷰, 예고편 분석 및 리액션' },
  { id: 'entertainment', label: '예능·엔터테인먼트', description: '코미디, 버라이어티와 일반 엔터테인먼트' },
  { id: 'people', label: '인물·일상', description: '인물 이야기, 일상 및 개인 블로그' },
  { id: 'sports', label: '스포츠', description: '스포츠 경기, 선수 및 경기 분석' },
  { id: 'knowledge', label: '지식·기술', description: '교육, 과학 및 기술 콘텐츠' },
  { id: 'society', label: '뉴스·사회', description: '뉴스, 정치와 사회 활동' },
  { id: 'business', label: '경제·비즈니스', description: 'YouTube가 경제·비즈니스 주제를 부여한 영상' },
  { id: 'lifestyle', label: '생활·취미', description: '생활 방법, 스타일, 여행, 자동차와 반려동물' },
  { id: 'unclassified', label: '분류 보류', description: '근거가 부족하거나 서로 충돌해 대표 분야를 결정하기 어려운 영상' },
];

const labels = new Map(categories.map(category => [category.id, category.label]));

// First resolve specific subjects and formats in the title. For example,
// “trailer” occurs in both games and cinema, and “live” in music and streams.
const gaming = /\b(?:minecraft|roblox|gta(?:[\s-]*(?:[1-6]|vi|v))?\b|grand theft auto|(?:vehicles?|theft aura|school|farming) simulator|free\s?fire|pubg\s?mobile|bgmi|fortnite|valorant|league of legends|tower defense simulator|hollow knight|silksong|steal an egg|nintendo switch|gameplay|walkthrough)\b|마인크래프트|로블록스|리그\s?오브\s?레전드|マインクラフト|マイクラ|майнкрафт|прохождени[ея]|แคสเกม/iu;
const screen = /\b(?:avengers|doomsday (?:final|movie) trailer|marvel studios|doctor doom|movie|movies|cinema|cinemas|in theaters|netflix|prime video|film talk|tv series|web series|(?:bl|ai|tv|korean) drama|tv spot|tamil trailer|anime|animation)\b|영화|드라마|어벤져스|넷플릭스|극장판|劇場版|映画|全国公開|アベンジャーズ|мстители|кинотеатр|анимация|ภาพยนตร์|โรงภาพยนตร์|phim điện ảnh/iu;
const trailer = /\b(?:trailer|teaser|tv[ -]spot)\b|예고편|予告|трейлер|ตัวอย่าง/iu;
const commentary = /\b(?:breakdown|reaction|review|explained|analysis|easter eggs?|details you missed|what you missed|0\.25x speed)\b|분석|해설|해석|리뷰|떡밥|解説|考察|リアクション|разбор|реакци[яию]|วิเคราะห์|เจาะตัวอย่าง|ถอดรหัส|giải mã/iu;
const esports = /\b(?:e-?sports?|pmgc|ffws|lck|lpl|vct|msi finals|the international dota)\b|이스포츠|e스포츠|ゲーム大会/iu;
const gameCompetition = /\b(?:tournament|championship|grand finals?|world finals?)\b|공식\s?대회|決勝|日本大会|турнир/iu;
const update = /\b(?:updates?|patch notes?|release date|launch trailer|reveal trailer)\b|업데이트|출시일|패치\s?노트|アップデート|配信開始|обновление/iu;
const stage = /\b(?:live performance|special live|live tour|live band|live concert|live session|live stage|dance practice|dance performance|dance cover|vocal cover|guitar cover|piano cover|cover by|fanmeeting|concert|live dangdut)\b|콘서트|직캠|안무\s?영상|라이브\s?무대|コンサート|歌ってみた|踊ってみた|концерт|выступление/iu;
const mix = /\b(?:remix|mashup|medley|playlist|jukebox|full album|nonstop (?:hits|songs|music))\b|리믹스|메들리|노래\s?모음|プレイリスト|メドレー|ремикс|плейлист|сборник песен|liên khúc/iu;
const music = /\b(?:music video|official (?:audio|visuali[sz]er)|visuali[sz]er|m\s*\/\s*v|mv|lyrics?|lyrical|bolero|ballad|dangdut|folk song|punjabi song|songs|love song|budots|png music|nhạc (?:trẻ|chill|vàng)|ca khúc|video lirik)\b|뮤직비디오|ミュージックビデオ|премьера клипа|เพลงใหม่|गीत|भजन/iu;
const musicalCover = /\bcover\b|커버|カバー/iu;
const publisherScreen = /\b(?:cinemas?|netflix|prime video|movie makers|films?|productions|pictures|cartoon|studios)\b|영화|映画|кино|phim/iu;

const youtubeCategories = new Map([
  ['1', ['screen', '영화·애니메이션']], ['2', ['lifestyle', '자동차·교통']],
  ['10', ['music', '음악']], ['15', ['lifestyle', '반려동물·동물']],
  ['17', ['sports', '스포츠']], ['19', ['lifestyle', '여행·이벤트']],
  ['20', ['gaming', '게임']], ['22', ['people', '인물·블로그']],
  ['23', ['entertainment', '코미디']], ['24', ['entertainment', '엔터테인먼트']],
  ['25', ['society', '뉴스·정치']], ['26', ['lifestyle', '노하우·스타일']],
  ['27', ['knowledge', '교육']], ['28', ['knowledge', '과학·기술']],
  ['29', ['society', '비영리·사회 활동']],
]);

function result(id, ...evidence) {
  return { id, label: labels.get(id), basis: [...new Set(evidence.filter(Boolean))].join(' · ') };
}

function matchEvidence(text, pattern, source) {
  const match = text.match(pattern);
  return match && `${source} ‘${match[0]}’`;
}

function fromTitle(video, registered, subjects) {
  const title = typeof video.title === 'string' ? video.title.normalize('NFKC').replace(/#[\p{L}\p{M}\p{N}_]+/gu, ' ') : '';
  const channel = typeof video.channel === 'string' ? video.channel.normalize('NFKC') : '';
  const tags = Array.isArray(video.tags)
    ? video.tags.filter(tag => typeof tag === 'string').map(tag => tag.normalize('NFKC')) : [];
  const original = registered?.[0];
  const registeredEvidence = registered && `YouTube 등록 장르 ‘${registered[1]}’`;
  const inTitle = pattern => matchEvidence(title, pattern, '제목');
  const inTags = pattern => {
    const tag = tags.find(text => pattern.test(text));
    return tag && matchEvidence(tag, pattern, '업로더 태그');
  };
  const hardware = original === 'knowledge' && inTitle(/\b(?:benchmark|gpu|rtx\s?\d+|hardware)\b|сетап|벤치마크/iu);
  if (hardware) return result('knowledge', hardware, registeredEvidence);
  const chess = inTitle(/\bchess\b|체스|шахмат/iu);
  if (chess && !inTitle(gaming)) return result('sports', chess);
  const gameTitle = inTitle(gaming);
  const filmMatch = inTitle(screen);
  const hasTrailer = inTitle(trailer);
  const analysis = inTitle(commentary);
  const platformOnly = /‘(?:netflix|넷플릭스|prime video)’/iu.test(filmMatch || '');
  const filmTitle = platformOnly && !hasTrailer && !analysis && original !== 'screen' ? null : filmMatch;
  const competition = inTitle(esports);
  const gameEvidence = gameTitle || (original === 'gaming' && registeredEvidence);
  const screenEvidence = filmTitle || (original === 'screen' && registeredEvidence);
  const stageTitle = inTitle(stage);
  const mixTitle = inTitle(mix) || (original === 'music' && inTitle(/\bnonstop\b/iu));
  const musicTitle = inTitle(music);
  const vlog = original === 'people' && inTitle(/\b(?:mini\s?)?vlog\b|브이로그|ブイログ|влог/iu);
  if (vlog && !hasTrailer && !musicTitle && !gameTitle) return result('people', vlog, registeredEvidence);

  if (competition) return result('esports', competition);
  if (screenEvidence && analysis && !gameTitle) return result('screen-analysis', analysis, screenEvidence);
  if (gameEvidence && (!filmTitle || gameTitle)) {
    const tournament = inTitle(gameCompetition);
    if (tournament) return result('esports', tournament, gameEvidence);
    const release = hasTrailer || inTitle(update);
    if (release) return result('game-release', release, gameEvidence);
  }
  const musicContext = original === 'music' || subjects.has('music') || musicTitle;
  if (stageTitle && (!gameTitle || musicContext)) return result('music-stage', stageTitle);
  if (mixTitle && (!gameTitle || musicContext) && (musicContext || !/playlist|プレイリスト|плейлист/iu.test(mixTitle))) return result('music-mix', mixTitle);
  if (musicTitle) return result('music', musicTitle);
  if (gameTitle) return result('gaming', gameTitle);
  if (filmTitle) return result('screen', filmTitle, hasTrailer);
  if (original === 'music') {
    const cover = inTitle(musicalCover);
    if (cover) return result('music-stage', cover, registeredEvidence);
  }
  if (hasTrailer) {
    const context = screenEvidence || inTags(screen) || inTitle(/\bstarring\b|\btrailer ep\./iu)
      || matchEvidence(channel, publisherScreen, '채널명');
    if (context) return result(analysis ? 'screen-analysis' : 'screen', analysis || hasTrailer, context);
  }
  return null;
}

const editorialFamilies = { gaming: 'gaming', music: 'music', sports: 'sports', comedy: 'entertainment', film: 'screen',
  education: 'knowledge', technology: 'knowledge', news: 'society', entertainment: 'entertainment', business: 'business',
  autos: 'lifestyle', animals: 'lifestyle', travel: 'lifestyle', food: 'lifestyle', fashion: 'lifestyle',
  beauty: 'lifestyle', fitness: 'lifestyle', hobby: 'lifestyle' };
const subtypeFamilies = { 'music-mix': 'music', 'music-stage': 'music', 'game-release': 'gaming', esports: 'gaming',
  'screen-analysis': 'screen' };

export function classifyVideo(video = {}) {
  const registered = youtubeCategories.get(String(video.categoryId));
  const registeredGenre = registered ? { id: String(video.categoryId), label: registered[1] } : null;
  const original = registered?.[0];
  const subjects = videoSubjects(video.topicDetails);
  const families = new Map(), supported = new Set();
  for (const [subject, page] of subjects) {
    if (subject === 'entertainment' || subject === 'education') continue;
    const family = editorialFamilies[subject];
    const confirmed = !needsSubjectTitle(subject) || titleSubject(subject, video.title);
    if (!families.has(family) || (confirmed && !supported.has(family))) families.set(family, page);
    if (confirmed) supported.add(family);
  }
  const title = fromTitle(video, registered, subjects);
  const titleFamily = title && (subtypeFamilies[title.id] ?? title.id);
  function decision(category, method, page) {
    return { ...category, method, registeredGenre, ...(page && video.topicCheckedAt && { topicCheckedAt: video.topicCheckedAt }) };
  }
  function provider(family) {
    const page = families.get(family);
    return decision(result(family, 'YouTube 주제 ‘' + page + '’'), 'youtubeTopic', page);
  }
  if (title && (!families.size || families.has(titleFamily) || (!supported.size && titleFamily === original))) {
    const page = families.get(titleFamily);
    return decision(result(title.id, title.basis, page && 'YouTube 주제 ‘' + page + '’'), 'editorial', page);
  }
  if (supported.has(original)) return provider(original);
  if (!title && families.size === 1 && supported.size) return provider(families.keys().next().value);
  if (families.size > 1 || (families.size && title)) return decision(result('unclassified', '대표 분야 근거가 엇갈립니다.',
    title?.basis, ...[...families.values()].map(page => 'YouTube 주제 ‘' + page + '’')), 'unclassified', true);
  if (registered) return decision(result(original, 'YouTube 등록 장르 ‘' + registered[1] + '’'), 'registered');
  return decision(result('unclassified', '대표 분야를 판단할 공개 주제·등록 장르·제목 근거가 부족합니다.'), 'unclassified');
}
