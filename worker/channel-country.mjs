import { SourceError } from './http.mjs';
import { readYouTubePage } from './youtube-api.mjs';

const idPattern = /^UC[\w-]{22}$/;
const countryPattern = /^[A-Z]{2}$/;
export const registrationTtl = 7 * 86_400_000;

export function registeredCountry(video) {
  const code = video.channelCountry ?? video.chartOrigin?.channelCountry;
  return countryPattern.test(code ?? '') ? code : null;
}

export async function readRegistrationBatch(ids, key, request = (url, headers) =>
  readYouTubePage(url, headers, fetch, AbortSignal.timeout(15000))) {
  if (!key) throw new SourceError('missing_credentials');
  const url = new URL('https://www.googleapis.com/youtube/v3/channels');
  url.search = new URLSearchParams({ part:'snippet', id:ids.join(','), maxResults:'50', fields:'items(id,snippet/country)' });
  const {payload,fetched_at} = await request(url, { 'X-Goog-Api-Key':key });
  if (!Array.isArray(payload?.items) || !Number.isFinite(Date.parse(fetched_at))) throw new SourceError('source_response_shape');
  const found = new Map();
  for (const item of payload.items) {
    if (!ids.includes(item?.id) || found.has(item.id)) throw new SourceError('source_response_shape');
    const code = item.snippet?.country;
    found.set(item.id, countryPattern.test(code ?? '') ? code : null);
  }
  return ids.map(id => [id, { country:found.get(id) ?? null, checkedAt:fetched_at }]);
}

// Coalesce repeated owners across markets and topics, including channels whose
// public profile has no country. A failed API batch is always retryable.
export function createRegistrationReader(readBatch, cache = new Map(), now = Date.now) {
  const pending = new Map(), lanes = Array.from({length:4}, () => Promise.resolve());
  let lane = 0;
  return async function resolve(ids) {
    const requested = [...new Set(ids)].filter(id => idPattern.test(id));
    const missing = requested.filter(id => {
      const age = now() - Date.parse(cache.get(id)?.checkedAt);
      return !(age >= 0 && age < registrationTtl) && !pending.has(id);
    });
    for (let i=0; i<missing.length; i+=50) {
      const batch = missing.slice(i,i+50), slot = lane++ % lanes.length;
      const load = lanes[slot].then(() => readBatch(batch)).then(entries => {
        for (const [id, entry] of entries) cache.set(id,entry);
      }).finally(() => { for (const id of batch) pending.delete(id); });
      lanes[slot] = load.catch(() => {});
      for (const id of batch) pending.set(id,load);
    }
    await Promise.all(new Set(requested.map(id => pending.get(id)).filter(Boolean)));
    return new Map(requested.map(id => [id,cache.get(id)]));
  };
}

export function videosFromCountry(videos, code, profiles = new Map()) {
  const selected = [];
  for (const video of videos) {
    const recorded = registeredCountry(video);
    const profile = recorded || video.channelCountryCheckedAt ? null : profiles.get(video.channelId);
    if (!idPattern.test(video.channelId ?? '') || (recorded ?? profile?.country) !== code) continue;
    selected.push({ ...video, channelCountry:code, ...(profile && {channelCountryCheckedAt:profile.checkedAt}) });
  }
  return selected;
}

export async function scopeCountryCharts(charts, resolve) {
  const missing = charts.flatMap(chart => chart.videos.filter(v => !registeredCountry(v) && !v.channelCountryCheckedAt).map(v=>v.channelId));
  const profiles = await resolve(missing);
  return charts.map(chart => {
    const videos = videosFromCountry(chart.videos,chart.code,profiles);
    // Archived keyword evidence may refer to a foreign channel's original position.
    return { ...chart, videos, countryBasis:'channelRegistration',
      ...(videos.length !== chart.videos.length && { storedKeywords:null }) };
  });
}
