import { scoreKeyword } from '../dashboard/keyword-score.mjs';

export const trackedSource = 'tracked_keyword_score';

export async function trackedJobs(db, countries) {
  const { rows } = await db.query('select * from everycoll.tracked_searches($1::text[])', [countries]);
  return rows.map(({ country_code: country, term, scope_key: key }) => ({
    platform: 'youtube', source: trackedSource, version: 'v3', access: 'owner', country, term, key,
    window: 'snapshot', limit: 50, requires: ['YOUTUBE_API_KEY'],
    params: { regionCode: country, maxResults: 50, order: 'relevance' },
  }));
}

export async function searchSnapshot({ country, term }, readSearch) {
  const sample = await readSearch({ country, term });
  const { observedAt, searchCount, publishedFrom, publishedThrough } = sample;
  const trackedScore = { ...scoreKeyword(term, sample.videos, observedAt), country, observedAt,
    searchCount, publishedFrom, publishedThrough, publicVideoCount: sample.videos.length };
  return { observedAt, responses: [], items: [], links: [], explanations: [], trackedScore };
}
