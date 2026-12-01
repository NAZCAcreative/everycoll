import { createDashboard } from '../dashboard/application.mjs';
import { createHostedArchive } from '../dashboard/hosted-archive.mjs';

export const config = { supportsResponseStreaming: true };
const handle = createDashboard({ hosted: true, archive: createHostedArchive() });

export default function dashboard(req, res) {
  const url = new URL(req.url, 'http://localhost');
  // The local runtime supplies the original URL. A rewritten invocation can
  // supply the function path with the matched endpoint in its query instead.
  if (url.pathname === '/api/dashboard' || url.pathname === '/api/dashboard.js') {
    const route = url.searchParams.get('__everycollRoute');
    if (route && /^[a-z]+(?:[-/][a-z]+)*$/.test(route)) url.pathname = '/api/' + route;
    else if (url.searchParams.has('__everycollHome')) url.pathname = '/';
  }
  url.searchParams.delete('__everycollRoute');
  url.searchParams.delete('__everycollHome');
  req.url = url.pathname + url.search;
  return handle(req, res);
}
