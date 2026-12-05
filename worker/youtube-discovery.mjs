// Scheduled discovery uses the same credentials and public sources as the daily collector.
const markets = {
  KR: ['ko','야간열차','길거리 음식','등산 코스','뜨개질'], JP: ['ja','寝台列車','食べ歩き','登山','編み物'],
  TH: ['th','รถไฟ','อาหารริมทาง','เดินป่า','งานฝีมือ'], VN: ['vi','tàu đêm','ẩm thực','leo núi','thủ công'],
  US: ['en','sleeper train','street food','hiking trail','woodworking'], PH: ['fil','biyahe','pagluluto','hiking','gantsilyo'],
  LK: ['si','දුම්රිය','කෑම','කඳු','අත්කම්'], RU: ['ru','поезд','рецепт','поход','вязание'],
  IN: ['hi','रेल यात्रा','रेसिपी','ट्रेकिंग','हस्तशिल्प'], ID: ['id','kereta malam','kuliner','pendakian','kerajinan'],
};
const idPattern = /^[a-zA-Z0-9_-]{11}$/;
const channelPattern = /^UC[a-zA-Z0-9_-]{22}$/;
const dayMs = 86400000;

export function marketPlan(slot, paused = new Set()) {
  const local = new Date(Date.parse(slot)+9*3600000);
  const day = Math.floor(local.getTime()/dayMs);
  const hours = [6,9,12,15,18,21];
  const index = Math.max(0,hours.indexOf(local.getUTCHours()));
  // The rotation covers only the countries still being collected.
  const countries = Object.keys(markets).filter(country=>!paused.has(country));
  return [0,1].slice(0,countries.length).map(offset=>{
    const country = countries[(day*12 + index*2 + offset)%countries.length];
    const [language,...phrases] = markets[country];
    return {country,language,phrase:phrases[(day+index+offset)%phrases.length]};
  });
}

export function firstTrend(xml) {
  const raw = /<item>\s*<title>([\s\S]*?)<\/title>/iu.exec(xml)?.[1];
  if (!raw) return null;
  const chars = {amp:'&',quot:'"',apos:"'",lt:'<',gt:'>'};
  const title = raw.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/u,'$1').replace(/&(amp|quot|apos|lt|gt);/gu,(_,k)=>chars[k]).trim();
  return title.length>=2 && title.length<=120 ? title : null;
}

function normalized(value) { return String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu,''); }
function chunks(items,size) { return Array.from({length:Math.ceil(items.length/size)},(_,i)=>items.slice(i*size,(i+1)*size)); }

export function observation(video, origin, profile, at) {
  const snippet = video.snippet ?? {}, regions = video.contentDetails?.regionRestriction;
  const published = Date.parse(snippet.publishedAt), age = Date.parse(at)-published;
  if (!idPattern.test(video.id) || !channelPattern.test(snippet.channelId) || !snippet.title?.trim() ||
      video.status?.privacyStatus!=='public' || !/^\d{1,20}$/.test(video.statistics?.viewCount ?? '') ||
      !Number.isFinite(age) || age<0 || (regions?.allowed && !regions.allowed.includes(origin.market)) ||
      regions?.blocked?.includes(origin.market)) return null;
  if (profile?.snippet?.country!==origin.market || profile.id!==snippet.channelId) return null;
  if (!origin.recheck) {
    if (age>7*dayMs) return null;
    if (origin.route==='channel_upload' && origin.owner!==snippet.channelId) return null;
    if (origin.route!=='channel_upload' && !normalized(snippet.title).includes(normalized(origin.detail))) return null;
  }
  return {at,id:video.id,channel:snippet.channelId,title:snippet.title,published:snippet.publishedAt,views:String(video.statistics.viewCount),
    market:origin.market,route:origin.route,detail:origin.detail,recheck:origin.recheck};
}

export async function collectDiscovery({rpc,key,transport=fetch,clock=()=>new Date(),paused=new Set()}) {
  const lease = await rpc('start',{});
  if (lease.busy) return {status:'already_started'};
  const plan = marketPlan(lease.slot,paused);
  const {videos,channels} = await rpc('candidates',{...lease,markets:plan.map(p=>p.country)});
  const result = {status:'succeeded',saved:0,recheckRequests:0,searchRequests:0,sourceErrors:[]};
  const roots = new Map(), profiles = new Map();
  const add = (id,origin) => {
    if (!idPattern.test(id)) return;
    if (!roots.has(id)) roots.set(id,[]);
    roots.get(id).push(origin);
  };
  for (const {id,...origin} of videos) add(id,{...origin,recheck:true});
  async function youtube(resource,params) {
    const url = new URL('https://www.googleapis.com/youtube/v3/'+resource);
    url.search = new URLSearchParams(params);
    const response = await transport(url,{headers:{'X-Goog-Api-Key':key},redirect:'error',signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw new Error('youtube_'+response.status);
    const body = await response.json();
    if (!Array.isArray(body.items)) throw new Error('invalid_youtube_response');
    return body.items;
  }
  async function optional(label,work) {
    try { await work(); } catch { result.sourceErrors.push(label); }
  }
  async function loadProfiles(ids) {
    for (const batch of chunks([...new Set(ids)].filter(id=>channelPattern.test(id)&&!profiles.has(id)),50)) {
      for (const c of await youtube('channels',{id:batch.join(','),part:'snippet,contentDetails',
        fields:'items(id,snippet/country,contentDetails/relatedPlaylists/uploads)'})) profiles.set(c.id,c);
    }
  }
  await optional('seed_channels',()=>loadProfiles(channels.map(c=>c.id)));
  await Promise.all(plan.map(async ({country,language,phrase})=>{
    async function discover(route,term) {
      result.searchRequests++;
      const hits=await youtube('search',{type:'video',q:term,regionCode:country,relevanceLanguage:language,
        part:'snippet',maxResults:25,order:route==='exploration'?'date':'relevance',
        publishedAfter:new Date(clock().getTime()-7*dayMs).toISOString(),fields:'items(id/videoId)'});
      for(const hit of hits) add(hit.id?.videoId,{market:country,route,detail:term,recheck:false});
    }
    await optional(country+'_exploration',()=>discover('exploration',phrase));
    await optional(country+'_trends',async()=>{
      const feed=await transport('https://trends.google.com/trending/rss?geo='+country,{signal:AbortSignal.timeout(6500),redirect:'error'});
      if (!feed.ok) throw new Error('trend_feed');
      const term=firstTrend(await feed.text());
      if (term) await discover('trend_search',term);
    });
    const seeds=channels.filter(c=>c.market===country && profiles.get(c.id)?.snippet?.country===country &&
      profiles.get(c.id)?.contentDetails?.relatedPlaylists?.uploads).slice(0,2);
    for (const seed of seeds) await optional(country+'_uploads',async()=>{
      const list=await youtube('playlistItems',{part:'contentDetails,snippet',maxResults:15,
        playlistId:profiles.get(seed.id).contentDetails.relatedPlaylists.uploads,
        fields:'items(snippet/videoOwnerChannelId,contentDetails(videoId,videoPublishedAt))'});
      for(const row of list) if(row.snippet?.videoOwnerChannelId===seed.id && Date.parse(row.contentDetails?.videoPublishedAt)>=clock().getTime()-7*dayMs)
        add(row.contentDetails.videoId,{market:country,route:'channel_upload',owner:seed.id,detail:seed.id,recheck:false});
    });
  }));
  // A failed lookup skips its own batch. The pass still finishes, so the paid
  // searches are not repeated by a restart and the slot records a partial result.
  for (const ids of chunks([...roots.keys()],50)) await optional('videos',async()=>{
    result.recheckRequests++;
    const items=await youtube('videos',{id:ids.join(','),part:'snippet,contentDetails,status,statistics',
      fields:'items(id,snippet(title,channelId,publishedAt),contentDetails/regionRestriction,status/privacyStatus,statistics/viewCount)'});
    const at=clock().toISOString();
    await optional('channel_profiles',()=>loadProfiles(items.map(v=>v.snippet?.channelId)));
    const rows=items.flatMap(video=>(roots.get(video.id)??[]).map(origin=>observation(video,origin,profiles.get(video.snippet?.channelId),at)).filter(Boolean));
    for(const batch of chunks(rows,400)) result.saved+=await rpc('save',{...lease,rows:batch});
  });
  if(result.sourceErrors.length) result.status='partial';
  await rpc('finish',{...lease,result});
  return result;
}
