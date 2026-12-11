import { setTimeout as delay } from 'node:timers/promises';

const endpoint = 'https://api.supabase.com/v1/projects/woajelcxewisysfugeie/database/query/read-only';

// Shared by the local viewer and the Windows snapshot export. SQL parameters
// are bound by PostgreSQL; the token only goes to the project's management API.
export function createManagementQuery(token, {retryRateLimit = false} = {}) {
  return async (query, parameters) => {
    const request = () => fetch(endpoint, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(45_000),
      headers:{Authorization:'Bearer ' + token, 'Content-Type':'application/json'},
      body:JSON.stringify({query, parameters}),
    });
    try {
      let response = await request();
      if (retryRateLimit && response.status === 429) {
        const seconds = Number(response.headers.get('retry-after') ?? response.headers.get('x-ratelimit-reset') ?? 60);
        if (Number.isFinite(seconds) && seconds >= 0 && seconds <= 60) {
          await response.body?.cancel();
          await delay((seconds + 1) * 1000);
          response = await request();
        }
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('archive_query_' + response.status);
      }
      return (await response.json())[0];
    } catch (cause) {
      throw Object.assign(new Error('Archive database unavailable', {cause}), {code:'rankings_unavailable'});
    }
  };
}
