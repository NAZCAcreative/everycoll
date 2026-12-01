import { SourceError } from './http.mjs';

export const categoryChartScope = 'chart:categories1000';

export function regionalChartParams(country) {
  return { regionCode: country, chart: 'mostPopular', maxResults: 50, maxWidth: 640, part: 'snippet,contentDetails,statistics,status,topicDetails,player' };
}

// Each chart owns its cursor and source rank. The collection position is a
// separate, unique key used to join a keyword's evidence to a video.
export async function readVideoCharts(job, read, registrations) {
  const expanded = job.key === categoryChartScope;
  const videos = new Map();
  function chart(category) {
    return { category, offset: 0, tokens: new Set(), token: null };
  }
  async function nextPage(state) {
    const { category, tokens, token } = state;
    const name = category ? 'category:' + category.id : 'chart';
    const remaining = job.limit - (expanded ? videos.size : state.offset);
    const page = await read(token ? name + ':' + (tokens.size + 1) : name, 'videos', {
      ...job.params, maxResults: expanded && registrations ? 50 : Math.min(50, remaining),
      ...(category && { videoCategoryId: category.id }), ...(token && { pageToken: token }),
    });
    if (!Array.isArray(page.items)) throw new SourceError('source_response_shape');
    const profiles = registrations && await registrations(page.items.map(v=>v.snippet?.channelId));
    for (const video of page.items) {
      state.offset++;
      if (profiles && profiles.get(video.snippet?.channelId)?.country !== job.country) continue;
      if (!videos.has(video.id)) {
        const origin = category ? { type: 'category', categoryId: category.id, label: category.label, rank: state.offset }
          : { type: 'country', rank: state.offset };
        videos.set(video.id, { video, position: expanded ? videos.size + 1 : state.offset, origin: expanded ? origin : null });
      }
      if (videos.size >= job.limit || (!expanded && state.offset >= job.limit)) return false;
    }
    state.token = page.nextPageToken;
    if (!state.token) return false;
    if (typeof state.token !== 'string' || tokens.has(state.token) || tokens.size >= job.limit)
      throw new SourceError('source_pagination');
    tokens.add(state.token);
    return true;
  }

  const national = chart(null);
  while (await nextPage(national)) { /* Follow all pages of the national chart first. */ }
  if (expanded && videos.size < job.limit) {
    const list = await read('categories', 'videoCategories', { part: 'snippet', regionCode: job.country, hl: 'ko' });
    if (!Array.isArray(list.items)) throw new SourceError('source_response_shape');
    const categories = new Map();
    for (const entry of list.items) {
      if (/^[1-9]\d*$/.test(entry.id)) categories.set(entry.id, { id: entry.id, label: entry.snippet?.title || entry.id });
    }
    // Take one page per category per round so a long chart cannot crowd out
    // all the other categories in the first round.
    const queue = [...categories.values()].map(chart);
    while (queue.length && videos.size < job.limit) {
      const state = queue.shift();
      try {
        if (await nextPage(state)) queue.push(state);
      } catch (error) {
        if (error.code !== 'unsupported_category') throw error;
      }
    }
  }
  return [...videos.values()];
}
