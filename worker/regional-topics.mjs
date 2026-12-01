// Exact topics returned by videos.list. Search results, chart labels and uploader
// tags are not video topic metadata. Keep the same vocabulary for every market.
const vocabulary = {
  gaming: ['Video_game_culture', 'Video_game', 'Action_game', 'Action-adventure_game', 'Casual_game',
    'Music_video_game', 'Puzzle_video_game', 'Racing_video_game', 'Role-playing_video_game', 'Simulation_video_game',
    'Sports_video_game', 'Strategy_video_game', '/m/0bzvm2', '/m/025zzc', '/m/02ntfj', '/m/0b1vjn',
    '/m/02hygl', '/m/04q1x3q', '/m/01sjng', '/m/0403l3g', '/m/021bp2', '/m/022dc6', '/m/03hf_rm'],
  music: ['Music', 'Christian_music', 'Classical_music', 'Country_music', 'Electronic_music', 'Hip_hop_music',
    'Independent_music', 'Jazz', 'Music_of_Asia', 'Music_of_Latin_America', 'Pop_music', 'Reggae',
    'Rhythm_and_blues', 'Rock_music', 'Soul_music', '/m/04rlf', '/m/02mscn', '/m/0ggq0m', '/m/01lyv',
    '/m/02lkt', '/m/0glt670', '/m/05rwpb', '/m/03_d0', '/m/028sqc', '/m/0g293', '/m/064t9',
    '/m/06cqb', '/m/06j6l', '/m/06by7', '/m/0gywn'],
  sports: ['Sport', 'Sports', 'American_football', 'Baseball', 'Basketball', 'Boxing', 'Cricket', 'Association_football',
    'Golf', 'Ice_hockey', 'Mixed_martial_arts', 'Motorsport', 'Tennis', 'Volleyball', '/m/06ntj', '/m/0jm_',
    '/m/018jz', '/m/018w8', '/m/01cgz', '/m/09xp_', '/m/02vx4', '/m/037hz', '/m/03tmr', '/m/01h7lh',
    '/m/0410tth', '/m/07bs0', '/m/07_53'],
  travel: ['Tourism', '/m/07bxq'],
  education: ['Knowledge', '/m/01k8wb'],
  entertainment: ['Entertainment', 'Performing_arts', '/m/02jjt', '/m/05qjc'],
  film: ['Film', 'Animation', '/m/02vxn'],
  comedy: ['Humour', 'Humor', '/m/09kqc'],
  news: ['Politics', '/m/05qt0'],
  technology: ['Technology', 'Science', '/m/07c1v'],
  autos: ['Vehicle', '/m/07yv9'],
  animals: ['Pet', '/m/068hy'],
  food: ['Food', '/m/02wbm'],
  fashion: ['Fashion', '/m/032tl'],
  beauty: ['Physical_attractiveness', 'Cosmetics', '/m/041xxh'],
  fitness: ['Physical_fitness', '/m/027x7n'],
  business: ['Business', '/m/09s1f'],
  hobby: ['Hobby', '/m/03glg'],
};

const subjects = new Map(Object.entries(vocabulary).flatMap(([id, values]) => values.map(value => [value, id])));
const memo = new WeakMap();
const empty = new Map();
const general = new Set(['education', 'entertainment']);
export const categoryEvidenceVersion = 2;

// A cross-genre subject can be incidental (background music, a meal in a vlog,
// food in a game). Require a subject-specific expression in the actual title.
const titleSubjects = {
  food: [
    /\b(?:cook(?:ing|book)?|recipes?|baking|barbecue|bbq|street food|food tour|mukbang|eating (?:in|at)|restaurants?|thanksgiving (?:dinner|meal)|comfort foods?)\b/iu,
    /\b(?:dumplings?|noodles?|pizza|pasta|omelettes?|ramen|kimchi|sushi|biryan[iy]|chai tea|sandwich(?:es)?|turducken|sausage|butterbeer|adobo|sinigang|pagluluto|lutuin|kusina|resep|masak(?:an)?|kuliner)\b/iu,
    /요리|레시피|먹방|맛집|먹는 법|조리법|만두|오므라이스|오믈렛|국숫집|김치|비빔밥|떡볶이|무조림|파스타|피자|토스트|라면|식단|반찬 만들기|베이킹/u,
    /料理|レシピ|グルメ|ラーメン|寿司|ワッフル|オムライス|お弁当|咖哩|抹茶|ทำอาหาร|สูตรอาหาร|หมักหมู|ทำขนม|กล้วยทอด|แกง/u,
    /ẩm thực|nấu ăn|công thức|bánh (?:mì|kem)|mâm cơm|рецепт|готовим|приготов(?:ить|ление)|кулинар|пельмен|кондитер|разделывать|блюд[оа]/iu,
    /रेसिपी|खाना बना|बिरयानी|சமையல்|பிரியாணி|குழம்பு|වට්ටෝරු|උයන|උයමු|කෑම|പാചകം|వంట/u,
  ],
  fashion: [
    /\b(?:fashion|outfits?|lookbook|streetwear|wardrobe styling|busana|fesyen|pormahan)\b/iu,
    /패션|룩북|스타일링|옷 코디|데일리룩|스카프.{0,10}(?:묶|매는|코디)|ファッション|コーディネート|着回し|แฟชั่น|แต่งตัว|thời trang|phối đồ|одежд|наряд|модный образ|फैशन|ஃபேஷன்|විලාසිතා/iu,
  ],
  beauty: [
    /\b(?:make[ -]?up|cosmetics?|skin[ -]?care|nail art|lipstick|eyeliner|kecantikan|kosmetik)\b/iu,
    /메이크업|화장품|스킨케어|네일아트|뷰티|メイク|コスメ|スキンケア|แต่งหน้า|เครื่องสำอาง|trang điểm|mỹ phẩm|макияж|косметик|मेकअप|ஒப்பனை|රූපලාවණ්‍ය/iu,
  ],
  fitness: [
    /\b(?:fitness|workouts?|strength training|bodybuilding|pilates|weightlifting|kebugaran|senam|ehersisyo)\b/iu,
    /근력\s?운동|운동 루틴|홈트|피트니스|스쿼트|筋トレ|フィットネス|ออกกำลังกาย|thể hình|tập gym|фитнес|тренировк|व्यायाम|कसरत|உடற்பயிற்சி|ව්‍යායාම/iu,
  ],
  business: [
    /\b(?:business|stock market|invest(?:ing|ments?)|entrepreneurship|economics|earnings report|bisnis|investasi|negosyo)\b/iu,
    /주식|증시|경제|창업|기업 실적|코스피|코스닥|기준금리|공매도|배당주|상장폐지|채권시장|증권시장|투자 전략|매출|株式|株価|経済|起業|เศรษฐกิจ|การลงทุน|kinh tế|chứng khoán|бизнес|экономик|инвестиц|शेयर बाजार|अर्थव्यवस्था|பங்குச் சந்தை|ආර්ථික/iu,
  ],
  hobby: [
    /\b(?:hobb(?:y|ies)|handicrafts?|crochet|knitting|origami|woodworking|model making|kerajinan|gantsilyo)\b/iu,
    /취미|뜨개|종이접기|프라모델|목공예|手芸|編み物|折り紙|プラモデル|งานอดิเรก|ถักไหมพรม|thủ công|đan len|хобби|вязани|оригами|हस्तशिल्प|பின்னல்|අත්කම්/iu,
  ],
};
const dramatization = /(?:#(?:숏드라마|쇼트드라마|단편드라마|shortdrama|minidrama|ショートドラマ)|\b(?:short drama|drama skit)\b)/iu;

export function needsSubjectTitle(id) {
  return Object.hasOwn(titleSubjects, id);
}

export function titleSubject(id, title) {
  if (typeof title !== 'string' || !needsSubjectTitle(id)) return null;
  const normalized = title.normalize('NFKC');
  if (dramatization.test(normalized)) return null;
  const body = normalized.replace(/#[\p{L}\p{M}\p{N}_]+/gu, ' ');
  // A list of stops after a vlog headline or a parenthetical bonus does not
  // establish the video's main subject. Only use the primary headline.
  const [headline] = body.trim().replace(/^[|•]+\s*/u, '').split(/[|•]|\s+·\s+|\(\s*\+/u, 1);
  for (const pattern of titleSubjects[id]) {
    const match = headline.match(pattern);
    if (match) return match[0];
  }
  return null;
}

export function videoSubjects(details) {
  if (!details || typeof details !== 'object') return empty;
  if (memo.has(details)) return memo.get(details);
  const matches = new Map();
  function add(key) {
    const subject = subjects.get(key);
    if (subject && !matches.has(subject)) matches.set(subject, key.startsWith('/m/') ? key : key.replaceAll('_', ' '));
  }
  if (Array.isArray(details.topicCategories)) for (const url of details.topicCategories) {
    const page = typeof url === 'string' && /^https?:\/\/en\.wikipedia\.org\/wiki\/([^/?#]+)$/u.exec(url);
    if (page) {
      try { add(decodeURIComponent(page[1])); } catch { /* Malformed source URL. */ }
    }
  }
  for (const ids of [details.relevantTopicIds, details.topicIds]) {
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string' && id.startsWith('/m/')) add(id);
  }
  memo.set(details, matches);
  return matches;
}

export function subjectCoverage(topic, videos) {
  let withTopics = 0, withSubject = 0;
  for (const { topicDetails } of videos) {
    if ([topicDetails?.topicCategories, topicDetails?.relevantTopicIds, topicDetails?.topicIds]
      .some(values => Array.isArray(values) && values.length)) withTopics++;
    if (videoSubjects(topicDetails).has(topic.id)) withSubject++;
  }
  return { total: videos.length, withTopics, withSubject };
}

// In a registered genre require two signals among chart, genre and topic.
// Broad formats such as vlogs and how-to need not have an exact provider topic.
export function topicEvidence(topic, video, official = false) {
  const matches = videoSubjects(video.topicDetails);
  const matched = matches.get(topic.id);
  const registered = Boolean(topic.genre) && String(video.categoryId) === topic.genre;
  const inChart = Boolean(topic.genre) && (official ||
    (video.chartOrigin?.type === 'category' && String(video.chartOrigin.categoryId) === topic.genre));
  function provider(corroboration) {
    return { categorySource: 'youtubeTopic', basis: 'YouTube 주제 ‘' + matched + '’ · ' + corroboration,
      ...(video.topicCheckedAt && { topicCheckedAt: video.topicCheckedAt }) };
  }
  if (!topic.genre) {
    if (!matched || (matches.has('gaming') && String(video.categoryId) === '20')) return null;
    const word = titleSubject(topic.id, video.title);
    return word ? provider('제목 ‘' + word + '’') : null;
  }
  if (matched && (inChart || registered)) return provider(inChart ? '공식 분야 차트' : '등록 장르 일치');
  if (inChart && registered) {
    const hasOtherSubject = [...matches.keys()].some(id => !general.has(id));
    if (!hasOtherSubject || ['people', 'howto', 'entertainment', 'news'].includes(topic.id)) {
      return { categorySource: 'chartAndGenre', basis: '공식 분야 차트와 등록 장르 일치' };
    }
  }
  return null;
}

export function* regionalTopicVideos(topic, country, videos) {
  for (const video of videos) {
    const source = video.chartOrigin;
    if (source?.country && source.country !== country) continue;
    const evidence = topicEvidence(topic, video);
    if (!evidence) continue;
    yield { ...video, chartOrigin: { type: 'regional', country, sourceType: source?.type ?? 'country',
      rank: source?.rank ?? video.rank, ...(source?.label && { label: source.label }), ...evidence } };
  }
}
