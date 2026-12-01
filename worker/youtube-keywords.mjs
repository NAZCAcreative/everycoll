import { collectChartKeywords, collectTopicKeywords } from '../dashboard/collected-keywords.mjs';
import { topicSource } from './youtube-topics.mjs';

// Evidence ranks resolve to (run_id, items.position) within this chart.
export function youtubeKeywordRows(videos, source) {
  const words = source === topicSource ? collectTopicKeywords(videos) : collectChartKeywords(videos);
  return words.map(keyword => ({
    keyword_rank: keyword.rank, term: keyword.term, video_count: keyword.videoCount,
    channel_count: keyword.channelCount, unknown_channel_video_count: keyword.unknownChannelVideoCount,
    best_video_rank: keyword.bestRank, title_count: keyword.titleCount, tag_count: keyword.tagCount,
    evidence: keyword.evidence,
  }));
}
