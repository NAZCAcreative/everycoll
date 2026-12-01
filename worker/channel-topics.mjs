import { SourceError } from './http.mjs';
import { titleSubject, topicEvidence, videoSubjects } from './regional-topics.mjs';
import { formatMetadata, videoFormat } from './youtube-format.mjs';
import { createHash } from 'node:crypto';
import { travelChannels } from './travel-channels.mjs';
import { travelContentEvidence } from './travel-relevance.mjs';

// Search is a discovery source. A region filter only establishes availability.
// Verify the uploader's declared country and corroborate the subject separately.
const markets = {
  KR: { language: 'ko', food: '요리|레시피|먹방', fashion: '패션|룩북|옷 코디', beauty: '메이크업|스킨케어',
    fitness: '홈트|피트니스|근력 운동', business: '경제|주식|증시', hobby: '뜨개질|종이접기|목공예', travel: '여행|여행 가이드', education: '수학 강의|과학 수업' },
  US: { language: 'en', food: 'recipe|cooking', fashion: 'outfit|lookbook', beauty: 'makeup|skincare',
    fitness: 'workout|fitness', business: 'economics|stock market', hobby: 'crochet|woodworking', travel: 'travel guide|itinerary', education: 'math lesson|science lecture' },
  JP: { language: 'ja', food: '料理|レシピ', fashion: 'ファッション|コーディネート', beauty: 'メイク|スキンケア',
    fitness: '筋トレ|フィットネス', business: '経済|株式', hobby: '手芸|折り紙', travel: '旅行|観光', education: '数学 授業|科学 講義' },
  TH: { language: 'th', food: 'สูตรอาหาร|ทำอาหาร', fashion: 'แฟชั่น|แต่งตัว', beauty: 'แต่งหน้า|เครื่องสำอาง',
    fitness: 'ออกกำลังกาย|ฟิตเนส', business: 'เศรษฐกิจ|ลงทุน', hobby: 'ถักไหมพรม|งานฝีมือ', travel: 'ท่องเที่ยว|เที่ยว', education: 'บทเรียน|คณิตศาสตร์' },
  VN: { language: 'vi', food: 'nấu ăn|công thức', fashion: 'thời trang|phối đồ', beauty: 'trang điểm|mỹ phẩm',
    fitness: 'tập gym|thể hình', business: 'kinh tế|đầu tư', hobby: 'đan len|thủ công', travel: 'du lịch', education: 'bài giảng|toán học' },
  IN: { language: 'hi', food: 'रेसिपी|खाना बनाना', fashion: 'फैशन|outfit', beauty: 'मेकअप|skincare',
    fitness: 'व्यायाम|workout', business: 'शेयर बाजार|अर्थव्यवस्था', hobby: 'हस्तशिल्प|crochet', travel: 'यात्रा|travel guide', education: 'गणित|science lesson' },
  ID: { language: 'id', food: 'resep|masak', fashion: 'busana|outfit', beauty: 'makeup|kosmetik',
    fitness: 'senam|kebugaran', business: 'bisnis|investasi', hobby: 'kerajinan|merajut', travel: 'wisata|panduan perjalanan', education: 'pelajaran|matematika' },
  PH: { language: 'tl', food: 'pagluluto|recipe', fashion: 'pormahan|outfit', beauty: 'makeup|skincare',
    fitness: 'ehersisyo|workout', business: 'negosyo|business', hobby: 'gantsilyo|handicrafts', travel: 'travel guide|biyaheng', education: 'aralin|math lesson' },
  LK: { language: 'si', food: 'කෑම|වට්ටෝරු|சமையல்', fashion: 'විලාසිතා|fashion', beauty: 'රූපලාවණ්‍ය|makeup',
    fitness: 'ව්‍යායාම|workout', business: 'ආර්ථික|ව්‍යාපාර', hobby: 'අත්කම්|கைவினை', travel: 'සංචාර|travel guide', education: 'ගණිතය|පාඩම' },
  RU: { language: 'ru', food: 'рецепт|готовим', fashion: 'наряд|модный образ', beauty: 'макияж|косметика',
    fitness: 'тренировка|фитнес', business: 'экономика|инвестиции', hobby: 'вязание|рукоделие', travel: 'путешествие|путеводитель', education: 'урок|лекция' },
};
export const channelSearchVersion = 5;
// Public channel IDs are discovery and coverage checks. Their uploads pass the same
// country, visibility, date and subject checks as videos from other channels.
const travelReferences = {
  KR: [
    {id:'UCNhofiqfw5nl-NeDJkXtPvw', name:'빠니보틀'},
    {id:'UClRNDVO8093rmRTtLe4GEPw', name:'곽튜브'},
    {id:'UC9gxOp_-R78phMHmv2bW_sg', name:'원지의하루'},
  ],
};
const searchWindow = 28 * 86_400_000;
const idPattern = /^[\w-]{11}$/;
const values = page => {
  if (!Array.isArray(page?.items)) throw new SourceError('source_response_shape');
  return page.items;
};

export function hasChannelSearch(country, topic) {
  return Object.hasOwn(travelChannels,country) && Boolean(markets[country]?.[topic.id]);
}

function videoParams(ids, travel = false) {
  return {id:ids.join(','),maxWidth:640,part:'snippet,statistics,status,contentDetails,player,topicDetails',
    fields:'items(id,snippet(title,'+(travel ? 'description,' : '')+'tags,publishedAt,categoryId,channelId,channelTitle,thumbnails/medium/url),statistics(viewCount,likeCount,commentCount),status/privacyStatus,contentDetails(duration,regionRestriction),player(embedWidth,embedHeight),topicDetails)'};
}

function channelParams(ids) {
  return {id:ids.join(','), part:'snippet,topicDetails,contentDetails',fields:'items(id,snippet/country,topicDetails,contentDetails/relatedPlaylists/uploads)'};
}

async function uploadsFor(channel,read) {
  return values(await read('local:uploads:'+channel.id,'playlistItems',{part:'snippet,contentDetails,status',
    playlistId:channel.contentDetails.relatedPlaylists.uploads,maxResults:12,
    fields:'items(snippet(title,videoOwnerChannelId),contentDetails(videoId,videoPublishedAt),status/privacyStatus)'}));
}

function batchKey(prefix, ids) {
  return prefix + createHash('sha256').update(ids.join(',')).digest('hex').slice(0,24);
}

function batches(ids) {
  const sorted = [...new Set(ids)].sort(), groups = [];
  for (let i=0;i<sorted.length;i+=50) groups.push(sorted.slice(i,i+50));
  return groups;
}

async function collectTravelUploads(country,topic,pages,read,regional,attempt) {
  const ids = new Set([...travelChannels[country],...(travelReferences[country] ?? []).map(c=>c.id)]);
  for (const key of ['local:videos','local:popular-videos']) {
    for (const v of pages.get(key)?.payload.items ?? []) if (v.snippet?.channelId) ids.add(v.snippet.channelId);
  }
  const regionalIds = regional.filter(v=>v.categoryId===topic.genre || videoSubjects(v.topicDetails).has(topic.id) || headlineTerm(topic.id,v.title))
    .map(v=>v.video?.snippet?.channelId).filter(Boolean);
  for (const id of [...new Set(regionalIds)].slice(0,25)) ids.add(id);
  const profiles = new Map();
  for (const group of batches(ids)) await attempt(async () => {
    for (const c of values(await read(batchKey('local:travel-channels:',group),'channels',channelParams(group)))) {
      if (group.includes(c.id) && c.snippet?.country === country && c.contentDetails?.relatedPlaylists?.uploads) profiles.set(c.id,c);
    }
  });
  const videos = new Set(), locals = [...profiles.values()];
  async function playlist(c) {
    let token;
    const tokens = new Set();
    do {
      const name = 'local:travel-uploads:'+c.id+':'+(tokens.size+1);
      const page = await read(name,'playlistItems',{part:'snippet,contentDetails,status',playlistId:c.contentDetails.relatedPlaylists.uploads,
        maxResults:50,fields:'nextPageToken,items(snippet(title,publishedAt,videoOwnerChannelId),contentDetails(videoId,videoPublishedAt),status/privacyStatus)',
        ...(token && {pageToken:token})});
      const end = Date.parse(pages.get(name).fetched_at), cutoff = end-searchWindow;
      const items = values(page);
      for (const row of items) {
        const time = Date.parse(row.contentDetails?.videoPublishedAt);
        if (row.status?.privacyStatus==='public' && row.snippet?.videoOwnerChannelId===c.id && time>=cutoff && time<=end &&
          idPattern.test(row.contentDetails?.videoId)) videos.add(row.contentDetails.videoId);
      }
      const dates = items.map(r=>Math.max(Date.parse(r.contentDetails?.videoPublishedAt)||0,Date.parse(r.snippet?.publishedAt)||0)).filter(Boolean);
      if (!page.nextPageToken || (dates.length && dates.every(t=>t<cutoff))) break;
      token=page.nextPageToken;
      if (typeof token!=='string' || tokens.has(token)) throw new SourceError('source_pagination');
      tokens.add(token);
    } while (token);
  }
  for (let i=0;i<locals.length;i+=4) await Promise.all(locals.slice(i,i+4).map(c=>attempt(()=>playlist(c))));
  for (const group of batches(videos)) await attempt(()=>read(batchKey('local:travel-videos:',group),'videos',videoParams(group,true)));
}

// Keep the real API pages and their individual observation times when replaying a collection.
function travelFeed(pages) {
  const profiles = new Map(), details = new Map(), lists = new Map();
  for (const p of pages ?? []) {
    const key = p.response_key;
    if (key.startsWith('local:travel-channels:')) for (const c of values(p.payload)) profiles.set(c.id,c);
    if (key.startsWith('local:travel-videos:')) for (const v of values(p.payload)) details.set(v.id,{video:v,at:p.fetched_at});
    if (key.startsWith('local:travel-uploads:')) {
      const [, , id, number] = key.split(':');
      if (!lists.has(id)) lists.set(id,[]);
      lists.get(id).push({number:Number(number),page:p});
    }
  }
  const uploads = new Map();
  for (const [id,group] of lists) {
    group.sort((a,b)=>a.number-b.number);
    uploads.set(id,{fetched_at:group[0].page.fetched_at,payload:{items:group.flatMap(({page})=>values(page.payload))}});
  }
  return {profiles,details,uploads};
}

function searchProfiles(pages) {
  const profiles = new Map();
  for (const key of ['local:channels','local:popular-channels']) {
    for (const profile of pages.get(key)?.payload.items ?? []) profiles.set(profile.id,profile);
  }
  return profiles;
}

export async function channelTopicSource(country, topic, batch, fetchPage, regional, primaryFormats) {
  const key = country + '/' + topic.id;
  const pages = new Map((batch.channelPages.get(key) ?? []).map(p => [p.response_key,p]));
  async function read(name, endpoint, params) {
    const cached = pages.get(name);
    // Older profiles did not request the uploads playlist. The search and video observations can still be used.
    const oldProfiles = name === 'local:channels' && cached?.payload.items?.length && cached.payload.items.every(c => !c.contentDetails);
    if (cached && !oldProfiles) return cached.payload;
    if (endpoint === 'search' && batch.searchQuotaReached) throw new SourceError('source_quota');
    const collected = [];
    let result;
    try { result = await fetchPage(name,endpoint,params,collected); }
    catch (error) {
      if (endpoint === 'search' && ['source_quota','source_http_429'].includes(error.code)) batch.searchQuotaReached = true;
      throw error;
    }
    pages.set(name,collected[0]);
    return result;
  }
  let errorCode = null;
  async function attempt(operation) {
    try { await operation(); }
    catch (error) {
      if (!(error instanceof SourceError)) throw error;
      errorCode ??= error.code;
    }
  }
  await attempt(() => collectChannelPages(country,topic,read));
  if (topic.id === 'travel') {
    // This search spans uploader genres and includes high-view travel vlogs.
    await attempt(() => collectChannelPages(country,topic,read,Date.now(),true));
    await collectTravelUploads(country,topic,pages,read,regional,attempt);
  }
  const formats = new Set(primaryFormats);
  for (const {video} of localChannelVideos(country,topic,[...pages.values()])) formats.add(videoFormat({...video.snippet,...formatMetadata(video)}).id);
  if (topic.id !== 'travel' && (!formats.has('video') || !formats.has('shorts'))) {
    await attempt(() => collectRegionalUploads(country,topic,regional,read));
  }
  const captured = [...pages.values()];
  if (captured.length) batch.channelPages.set(key,captured);
  return {pages:captured,errorCode};
}

export async function collectChannelPages(country, topic, read, at = Date.now(), popular = false) {
  const { language, [topic.id]: q } = markets[country];
  const prefix = popular ? 'local:popular-' : 'local:';
  const hits = values(await read(prefix+'search','search', {part:'snippet',type:'video',regionCode:country,relevanceLanguage:language,
    q: popular && country === 'KR' ? '여행|세계일주|배낭여행|여행기' : q, order:popular ? 'viewCount' : 'relevance',
    publishedAfter:new Date(at - searchWindow).toISOString(), publishedBefore:new Date(at).toISOString(),
    maxResults:50, fields:'items(id/videoId)', ...(!popular && topic.genre && {videoCategoryId:topic.genre})}));
  const ids = [...new Set(hits.map(hit => hit.id?.videoId).filter(id => idPattern.test(id)))];
  if (!ids.length) return;
  const videos = values(await read(prefix+'videos','videos',videoParams(ids,topic.id==='travel')));
  const channels = [...new Set(videos.map(video => video.snippet?.channelId).filter(Boolean))];
  if (!channels.length) return;
  const profiles = values(await read(prefix+'channels','channels',channelParams(channels)));
  if (topic.id === 'travel' || (topic.genre && !popular)) return;
  const locals = new Map(profiles.filter(c => c.snippet?.country === country).map(c => [c.id,c]));
  const directFormats = new Set(), candidates = {video:new Map(),shorts:new Map()};
  for (const video of videos) {
    const profile = locals.get(video.snippet?.channelId);
    if (!profile || !eligibleVideo(video,country,at)) continue;
    const format = videoFormat({...video.snippet,...formatMetadata(video)}).id;
    if (searchEvidence(topic,video,profile)) directFormats.add(format);
    else if (candidates[format] && profile.contentDetails?.relatedPlaylists?.uploads && headlineTerm(topic.id,video.snippet.title)) {
      candidates[format].set(profile.id,(candidates[format].get(profile.id) ?? 0)+1);
    }
  }
  // Sample the channel's unfiltered uploads rather than other results of the same search.
  const groups = Object.entries(candidates).filter(([format]) => !directFormats.has(format))
    .map(([,counts]) => [...counts].sort((a,b) => b[1]-a[1]).map(([id]) => id));
  const chosen = new Set();
  while (chosen.size < 6 && groups.some(group => group.length)) {
    for (const group of groups) if (group.length && chosen.size < 6) chosen.add(group.shift());
  }
  for (const id of chosen) {
    await uploadsFor(locals.get(id),read);
  }
}

async function collectRegionalUploads(country, topic, regional, read) {
  const signals = new Map();
  for (const row of regional) {
    const id = row.video?.snippet?.channelId;
    if (!id || (row.chartOrigin?.country && row.chartOrigin.country !== country)) continue;
    const subject = videoSubjects(row.topicDetails).has(topic.id);
    const headline = Boolean(headlineTerm(topic.id,row.title));
    const genre = topic.genre && String(row.categoryId) === topic.genre;
    if (subject || headline || genre) signals.set(id,(signals.get(id) ?? 0) + (subject ? 2 : 0) + (headline ? 2 : 0) + (genre ? 1 : 0));
  }
  const ids = [...signals].sort((a,b) => b[1]-a[1]).slice(0,25).map(([id]) => id);
  if (!ids.length) return;
  const profiles = values(await read('local:regional-channels','channels',channelParams(ids)));
  const byId = new Map(profiles.filter(c => c.snippet?.country === country && c.contentDetails?.relatedPlaylists?.uploads).map(c => [c.id,c]));
  const videos = new Set();
  for (const id of ids.filter(id => byId.has(id)).slice(0,4)) {
    for (const row of await uploadsFor(byId.get(id),read)) {
      if (row.snippet?.videoOwnerChannelId === id && row.status?.privacyStatus === 'public' && idPattern.test(row.contentDetails?.videoId)) videos.add(row.contentDetails.videoId);
    }
  }
  if (videos.size) await read('local:regional-videos','videos',videoParams([...videos].slice(0,50)));
}

const genreHeadlines = {
  travel: /\b(?:travel(?:ling|ing)?|itinerar(?:y|ies)|backpacking|road trip|sleeper train|border crossing|biyahe\w*|perjalanan|wisata)\b|여행|세계\s*일주|국경\s*(?:넘|통과)|(?:심야|야간|침대)\s*열차|観光|旅行|ひとり旅|ท่องเที่ยว|เที่ยว|du lịch|यात्रा|சுற்றுலா|සංචාර|путешеств|путеводитель/iu,
  education: /\b(?:lesson|lecture|curriculum)\b|강의|수학 수업|과학 수업|授業|講義|บทเรียน|bài giảng|pelajaran|aralin|गणित|பாடம்|පාඩම|урок|лекция/iu,
};

function headlineTerm(id, title) {
  if (!genreHeadlines[id]) return titleSubject(id,title);
  if (typeof title !== 'string') return null;
  const headline = title.normalize('NFKC').replace(/#[\p{L}\p{M}\p{N}_]+/gu,' ').split(/[|•]|\(\s*\+/u,1)[0];
  return headline.match(genreHeadlines[id])?.[0] ?? null;
}

function eligibleVideo(video, country, observed) {
  const published = Date.parse(video?.snippet?.publishedAt), restriction = video?.contentDetails?.regionRestriction;
  return video?.snippet?.title && video.status?.privacyStatus === 'public' && Number.isFinite(published) && Number.isFinite(observed) &&
    published <= observed && published >= observed - searchWindow && !restriction?.blocked?.includes(country) &&
    (!restriction?.allowed || restriction.allowed.includes(country));
}

function searchEvidence(topic, video, channel, uploads) {
  const title = video.snippet.title, categoryId = video.snippet.categoryId;
  const evidence = topicEvidence(topic, {title, categoryId, topicDetails:video.topicDetails});
  if (evidence) return evidence;
  if (videoSubjects(video.topicDetails).has('gaming') || String(categoryId) === '20') return null;
  const videoTopic = videoSubjects(video.topicDetails).get(topic.id);
  const term = headlineTerm(topic.id,title);
  if (!term && topic.id === 'travel' && videoTopic) {
    const tag = video.snippet.tags?.find(tag => typeof tag === 'string' && headlineTerm('travel',tag));
    if (tag) return {categorySource:'topicAndTag',basis:'YouTube 주제 ‘' + videoTopic + '’ · 업로더 태그 ‘' + tag + '’'};
  }
  if (!term) return null;
  if (topic.genre && String(categoryId) === topic.genre) return {categorySource:'genreAndTitle',basis:'등록 장르 일치 · 제목 ‘' + term + '’'};
  if (videoTopic) return {categorySource:'youtubeTopic',basis:'YouTube 주제 ‘' + videoTopic + '’ · 제목 ‘' + term + '’'};
  const subject = videoSubjects(channel.topicDetails).get(topic.id);
  if (subject) return {categorySource:'channelTopic',basis:'채널 공개 주제 ‘' + subject + '’ · 제목 ‘' + term + '’'};
  if (!uploads) return null;
  const seen = new Set([video.id]), titles = new Set([title.normalize('NFKC').trim()]), support = [];
  const at = Date.parse(uploads.fetched_at);
  let checked = 0;
  for (const item of values(uploads.payload)) {
    const id = item.contentDetails?.videoId, headline = item.snippet?.title?.normalize('NFKC').trim();
    const published = Date.parse(item.contentDetails?.videoPublishedAt);
    if (!idPattern.test(id) || seen.has(id) || !headline || titles.has(headline) || item.snippet.videoOwnerChannelId !== channel.id ||
      item.status?.privacyStatus !== 'public' || !Number.isFinite(published) || published > at || published < at - 180 * 86_400_000) continue;
    seen.add(id); titles.add(headline); checked++;
    if (headlineTerm(topic.id,headline)) support.push({videoId:id,title:headline});
  }
  if (support.length < 3 || support.length * 2 < checked) return null;
  return {categorySource:'channelUploads',basis:'제목 ‘' + term + '’ · 같은 채널의 다른 최근 영상 ' + checked + '편 중 ' +
    support.length + '편에서 분야 확인', supportingVideos:support.slice(0,2)};
}

export function localChannelVideos(country, topic, pages) {
  const byKey = new Map((pages ?? []).map(page => [page.response_key,page]));
  const found = new Map();
  const feedData = topic.id === 'travel' ? travelFeed(pages) : null;
  function add(video, channel, type, rank, observedAt, discovery, searchObservedAt) {
    if (!eligibleVideo(video,country,Date.parse(observedAt)) || !channel ||
      !idPattern.test(video.id) || video.snippet.channelId !== channel.id || channel.snippet?.country !== country) return;
    const prior = found.get(video.id);
    if (prior && Date.parse(prior.origin.observedAt) >= Date.parse(observedAt)) return;
    const evidence = searchEvidence(topic,video,channel,feedData?.uploads.get(channel.id) ?? byKey.get('local:uploads:'+channel.id));
    if (evidence) {
      const origin = {type,country,channelCountry:channel.snippet.country,rank,observedAt,discovery,...evidence,
        ...(searchObservedAt && {searchObservedAt})};
      if (topic.id === 'travel') origin.travelContent = travelContentEvidence(video.snippet);
      found.set(video.id,{video,origin});
    }
  }
  for (const prefix of ['local:', 'local:popular-']) {
    const search = byKey.get(prefix+'search'), details = byKey.get(prefix+'videos'), profiles = byKey.get(prefix+'channels');
    if (!search || !details || !profiles) continue;
    const videos = new Map(values(details.payload).map(v => [v.id,v]));
    const channels = new Map(values(profiles.payload).map(c => [c.id,c]));
    for (const [index,hit] of values(search.payload).entries()) {
      const video = videos.get(hit.id?.videoId);
      add(video,channels.get(video?.snippet?.channelId),'channelSearch',index+1,details.fetched_at,
        prefix === 'local:' ? 'relevance' : 'viewCount',search.fetched_at);
    }
  }
  for (const feed of ['regional','reference','discovered']) {
    const regional = byKey.get('local:'+feed+'-videos');
    if (!regional) continue;
    const channels = feed === 'discovered' ? [...searchProfiles(byKey).values()] : byKey.get('local:'+feed+'-channels')?.payload.items;
    if (!channels) continue;
    const videos = new Map(values(regional.payload).map(v => [v.id,v]));
    const candidates = [];
    for (const channel of channels) {
      const playlist = byKey.get('local:uploads:'+channel.id);
      if (!playlist) continue;
      for (const [i,row] of values(playlist.payload).entries()) {
        const video = videos.get(row.contentDetails?.videoId);
        if (video && row.status?.privacyStatus === 'public' && row.snippet?.videoOwnerChannelId === channel.id)
          candidates.push({video,channel,rank:i+1});
      }
    }
    candidates.sort((a,b) => Date.parse(b.video.snippet?.publishedAt)-Date.parse(a.video.snippet?.publishedAt));
    for (const {video,channel,rank} of candidates) add(video,channel,'channelFeed',rank,regional.fetched_at,feed);
  }
  if (feedData) {
    const refs=new Set((travelReferences[country] ?? []).map(c=>c.id));
    for (const [id,p] of feedData.uploads) {
      const channel=feedData.profiles.get(id);
      for (const [index,item] of p.payload.items.entries()) {
        const hit=feedData.details.get(item.contentDetails?.videoId);
        if (hit && item.status?.privacyStatus==='public' && item.snippet?.videoOwnerChannelId===id)
          add(hit.video,channel,'channelFeed',index+1,hit.at,refs.has(id)?'reference':'discovered');
      }
    }
  }
  return [...found.values()];
}

export function referenceChecks(country, topic, pages, includedChannels) {
  const references = topic.id === 'travel' && travelReferences[country];
  if (!references) return;
  const byKey = new Map((pages ?? []).map(p => [p.response_key,p]));
  const feedData = travelFeed(pages);
  const profiles = byKey.get('local:reference-channels');
  const details = byKey.get('local:reference-videos');
  return references.map(({id,name}) => {
    const profile = feedData.profiles.get(id) ?? profiles?.payload.items.find(c => c.id === id);
    const uploads = feedData.uploads.get(id) ?? byKey.get('local:uploads:'+id);
    const recent = uploads && values(uploads.payload).filter(row => {
      const age = Date.parse(uploads.fetched_at) - Date.parse(row.contentDetails?.videoPublishedAt);
      return row.snippet?.videoOwnerChannelId === id && row.status?.privacyStatus === 'public' && age >= 0 && age <= searchWindow;
    });
    const status = includedChannels.has(id) ? 'included' : !profiles && ![...byKey.keys()].some(key=>key.startsWith('local:travel-channels:')) ? 'unchecked' :
      profile?.snippet?.country !== country ? 'country_unverified' : !uploads ? 'unchecked' :
      !recent.length ? 'no_recent_upload' : !details && !recent.every(row=>feedData.details.has(row.contentDetails?.videoId)) ? 'unchecked' : 'no_eligible_video';
    return {id,name,status,...(recent && {recentUploads:recent.length})};
  });
}
