import { SourceError } from './http.mjs';
import { categoryEvidenceVersion, regionalTopicVideos, topicEvidence } from './regional-topics.mjs';
import { channelSearchVersion, hasChannelSearch } from './channel-topics.mjs';
import { sampleSize, sampleVersion } from './topic-sample.mjs';

// The first fourteen use YouTube videoCategoryId. The other six use the
// provider topics which can span multiple registered genres.
export const videoTopics = [
  { id: 'gaming', label: '게임', genre: '20' },
  { id: 'music', label: '음악', genre: '10' },
  { id: 'travel', label: '여행·이벤트', genre: '19' },
  { id: 'education', label: '교육', genre: '27' },
  { id: 'sports', label: '스포츠', genre: '17' },
  { id: 'entertainment', label: '엔터테인먼트', genre: '24' },
  { id: 'film', label: '영화·애니메이션', genre: '1' },
  { id: 'comedy', label: '코미디', genre: '23' },
  { id: 'news', label: '뉴스·정치', genre: '25' },
  { id: 'technology', label: '과학·기술', genre: '28' },
  { id: 'autos', label: '자동차·교통', genre: '2' },
  { id: 'animals', label: '반려동물·동물', genre: '15' },
  { id: 'people', label: '인물·브이로그', genre: '22' },
  { id: 'howto', label: '생활 노하우·스타일', genre: '26' },
  { id: 'food', label: '음식·요리', topicId: '/m/02wbm' },
  { id: 'fashion', label: '패션', topicId: '/m/032tl' },
  { id: 'beauty', label: '뷰티', topicId: '/m/041xxh' },
  { id: 'fitness', label: '피트니스', topicId: '/m/027x7n' },
  { id: 'business', label: '경제·비즈니스', topicId: '/m/09s1f' },
  { id: 'hobby', label: '취미', topicId: '/m/03glg' },
];
export const topicTarget = 100;
export const topicKeywordLimit = 100;
export const topicSource = 'category_top';
export const topicById = new Map(videoTopics.map(topic => [topic.id, topic]));
const videoFields = 'id,snippet(title,tags,publishedAt,categoryId,channelId,channelTitle,thumbnails/medium/url),' +
  'statistics(viewCount,likeCount,commentCount),contentDetails(duration,regionRestriction),player(embedWidth,embedHeight),status/privacyStatus,topicDetails';
const parts = 'snippet,statistics,contentDetails,status,player,topicDetails';

export function topicJob(country, topic) {
  return { platform: 'youtube', source: topicSource, version: 'v3', access: 'public', country, window: 'snapshot',
    key: topic.id, limit: sampleSize, requires: ['YOUTUBE_API_KEY'],
    params: { regionCode: country, ...(topic.genre ? { videoCategoryId: topic.genre } : { topicId: topic.topicId }),
      ranking: hasChannelSearch(country,topic) ? 'sample_views' : 'regional_charts', categoryEvidenceVersion,
      ...(hasChannelSearch(country,topic) && { localChannelSearch: channelSearchVersion }), sampleVersion, target: sampleSize } };
}

export function topicBatch() {
  return { regions: new Map(), channelPages: new Map() };
}

function allowed(video, country) {
  const restrictions = video.contentDetails?.regionRestriction;
  return video.status?.privacyStatus === 'public' && (!restrictions?.allowed || restrictions.allowed.includes(country)) &&
    !restrictions?.blocked?.includes(country);
}

export async function readTopicVideos(job, read, readRegion) {
  const topic = topicById.get(job.key);
  const selected = new Map();
  if (!topic) throw new SourceError('invalid_topic');
  function add(video, origin) {
    if (typeof video.id !== 'string' || !video.id || !video.snippet?.title) throw new SourceError('source_response_shape');
    if (!allowed(video, job.country) || selected.has(video.id)) return;
    selected.set(video.id, { video, position: selected.size + 1, origin });
  }
  function cursor(page, seen) {
    const token = page.nextPageToken;
    if (!token) return null;
    if (typeof token !== 'string' || seen.has(token) || seen.size >= 1000) throw new SourceError('source_pagination');
    seen.add(token);
    return token;
  }
  if (topic.genre) {
    let token, rank = 0;
    const seen = new Set();
    do {
      let page;
      try {
        page = await read('chart:' + (seen.size + 1), 'videos', { part: parts, fields: 'nextPageToken,items(' + videoFields + ')',
          chart: 'mostPopular', regionCode: job.country, videoCategoryId: topic.genre, maxWidth: 640,
          maxResults: Math.min(50, 1000 - rank), ...(token && { pageToken: token }) });
      } catch (error) {
        if (error.code === 'unsupported_category') break;
        throw error;
      }
      if (!Array.isArray(page.items)) throw new SourceError('source_response_shape');
      for (const video of page.items) {
        rank++;
        if (!video?.id || !video.snippet?.title) throw new SourceError('source_response_shape');
        const evidence = topicEvidence(topic, { categoryId: video.snippet.categoryId, topicDetails: video.topicDetails }, true);
        if (!evidence) continue;
        add(video, { type: 'category', categoryId: topic.genre, country: job.country, label: topic.label, rank, ...evidence });
      }
      token = rank < 1000 ? cursor(page, seen) : null;
    } while (token);
  }

  for (const row of regionalTopicVideos(topic, job.country, await readRegion())) {
    add(row.video, row.chartOrigin);
  }
  return [...selected.values()];
}
