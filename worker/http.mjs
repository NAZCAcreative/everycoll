export class SourceError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const retryStatuses = new Set([408, 429, 500, 502, 503, 504]);

function retryDelay(response, attempt) {
  const header = response.headers.get('retry-after');
  if (header) {
    const ms = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
    if (Number.isFinite(ms)) return Math.max(0, ms);
  }
  const reset = response.headers.get('x-rate-limit-reset');
  if (response.status === 429 && reset && /^\d+$/.test(reset)) return Math.max(0, Number(reset) * 1000 - Date.now());
  return 1000 * (2 ** attempt);
}

export async function requestJson(url, headers, { transport = fetch, sleep = delay } = {}) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    let body;
    try {
      response = await transport(url, {
        headers, redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      // Every YouTube Data endpoint draws on the same daily quota. Only a search
      // 429 is final at once; other endpoints may still retry a brief rate limit.
      if ([403,429].includes(response.status) && url instanceof URL && url.origin === 'https://www.googleapis.com' && url.pathname.startsWith('/youtube/v3/')) {
        const search = url.pathname === '/youtube/v3/search';
        const error = response.status === 403 || search ? (await response.json().catch(() => null))?.error : null;
        if ((search && response.status === 429) || error?.errors?.some(item => ['quotaExceeded','dailyLimitExceeded','rateLimitExceeded'].includes(item.reason))) {
          throw new SourceError('source_quota');
        }
      }
      const youtubeChartError = [400, 404].includes(response.status) && url instanceof URL
        && url.origin === 'https://www.googleapis.com' && url.pathname === '/youtube/v3/videos'
        && url.searchParams.get('chart') === 'mostPopular';
      if (youtubeChartError) {
        const payload = await response.json().catch(() => null);
        const reasons = payload?.error?.errors;
        const reason = Array.isArray(reasons) ? reasons[0]?.reason : null;
        if (url.searchParams.has('videoCategoryId') && (reason === 'videoChartNotFound'
          || (response.status === 404 && reason === 'notFound')))
          throw new SourceError('unsupported_category');
        if (['videoChartNotFound', 'invalidRegionCode', 'unsupportedRegionCode'].includes(reason))
          throw new SourceError('unsupported_market');
        if (typeof reason === 'string' && /^[A-Za-z]{1,45}$/.test(reason))
          throw new SourceError('youtube_' + reason);
      }
      if (response.ok) body = await response.text();
      else if (!response.bodyUsed) await response.body?.cancel();
    } catch (error) {
      if (error instanceof SourceError) throw error;
      if (attempt === 2) throw new SourceError('source_network');
      await sleep(1000 * (2 ** attempt));
      continue;
    }
    if (response.ok) {
      let payload;
      try {
        payload = JSON.parse(body, (key, value, context) =>
          typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)
            ? context.source : value);
      } catch {
        throw new SourceError('source_invalid_json');
      }
      return { payload, http_status: response.status, fetched_at: new Date().toISOString() };
    }
    const wait = retryDelay(response, attempt);
    if (attempt === 2 || !retryStatuses.has(response.status) || wait > 10000) {
      throw new SourceError('source_http_' + response.status);
    }
    await sleep(wait);
  }
}

// Graph paging URLs may contain credentials. The worker persists the response
// page itself, and never persists credential fields or signed playback URLs.
const secretField = /^(access_token|refresh_token|client_secret|appsecret_proof|api_key|authorization|key|signature|sig|token)$/i;
export function storedPayload(value) {
  if (Array.isArray(value)) return value.map(storedPayload);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !secretField.test(key) && key !== 'paging')
      .map(([key, child]) => [key, storedPayload(child)]));
  }
  // Only a bare URL can be a signed link. A title or description that merely
  // starts with one is prose and must survive, or its whole chart is rejected.
  if (typeof value === 'string' && /^https?:\/\/\S+$/i.test(value)) {
    try {
      const url = new URL(value);
      if (url.username || url.password || [...url.searchParams.keys()].some(key =>
        secretField.test(key) || /^(x-amz-|x-goog-)/i.test(key))) return null;
    } catch { return null; }
  }
  return value;
}
