import { SourceError } from './http.mjs';

function errorCode(status, error) {
  const reasons = [
    ...(Array.isArray(error?.errors) ? error.errors : []),
    ...(Array.isArray(error?.details) ? error.details : []),
  ].map(entry => entry?.reason);
  const has = (...names) => names.some(reason => reasons.includes(reason));
  if (has('videoChartNotFound', 'invalidRegionCode', 'unsupportedRegionCode')) return 'unsupported_market';
  if (status === 429 || has('quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded',
    'userRateLimitExceeded', 'RATE_LIMIT_EXCEEDED')) return 'source_quota';
  if (status === 401 || has('keyInvalid', 'API_KEY_INVALID', 'API_KEY_EXPIRED')) return 'invalid_credentials';
  if (status === 403 || has('SERVICE_DISABLED', 'API_KEY_SERVICE_BLOCKED',
    'API_KEY_IP_ADDRESS_BLOCKED', 'API_KEY_HTTP_REFERRER_BLOCKED')) return 'source_forbidden';
  return 'source_http_' + status;
}

const transient = new Set(['source_network', 'source_http_500', 'source_http_502', 'source_http_503', 'source_http_504']);
const pause = (ms, signal) => new Promise(resolve => {
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
  signal?.addEventListener('abort', done, { once: true });
});

// One brief server fault must not fail a whole chart or a long resumable run.
// Quota, credential and shape errors are final and are never repeated.
export async function readYouTubePage(url, headers, transport, signal, { sleep = pause } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await readYouTubePageOnce(url, headers, transport, signal);
    } catch (error) {
      if (attempt === 2 || !transient.has(error.code) || signal?.aborted) throw error;
      await sleep(400 * 3 ** attempt, signal);
    }
  }
}

async function readYouTubePageOnce(url, headers, transport, signal) {
  let response;
  try {
    response = await transport(url, { headers, redirect: 'error', signal });
    const payload = await response.json().catch(error => {
      if (signal.aborted) throw error;
      if (response.ok) throw new SourceError('source_invalid_json');
      return null;
    });
    if (!response.ok) {
      if (url.pathname.endsWith('/playlistItems') && payload?.error?.errors?.some(e =>
        ['playlistItemsNotAccessible','playlistNotFound','playlistForbidden'].includes(e.reason))) throw new SourceError('playlist_unavailable');
      if (url.pathname.endsWith('/playlistItems') && payload?.error?.errors?.some(e => e.reason === 'invalidPageToken'))
        throw new SourceError('invalid_page_token');
      if (url.searchParams.get('chart') === 'mostPopular' && url.searchParams.has('videoCategoryId') &&
        [400, 404].includes(response.status) && payload?.error?.errors?.some(entry =>
          ['videoChartNotFound', 'notFound'].includes(entry.reason))) throw new SourceError('unsupported_category');
      throw new SourceError(errorCode(response.status, payload?.error));
    }
    return { payload, http_status: response.status, fetched_at: new Date().toISOString() };
  } catch (error) {
    if (error instanceof SourceError) throw error;
    throw new SourceError(signal.aborted ? 'source_timeout' : 'source_network');
  }
}

export async function listYouTubeItems(resource, params, key, transport, signal) {
  const url = new URL('https://www.googleapis.com/youtube/v3/' + resource);
  url.search = new URLSearchParams(params).toString();
  const { payload } = await readYouTubePage(url, { 'X-Goog-Api-Key': key }, transport, signal);
  if (!Array.isArray(payload?.items)) throw new SourceError('source_response_shape');
  return payload.items;
}
