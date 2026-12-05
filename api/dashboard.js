import { createDashboard } from '../dashboard/application.mjs';
import { createHostedArchive } from '../dashboard/hosted-archive.mjs';
import { createCollectionCountries } from '../dashboard/collection-countries.mjs';

export const config = { supportsResponseStreaming: true };
const countries = createCollectionCountries();
const handle = createDashboard({ hosted: true, countries, archive: createHostedArchive(undefined, undefined, countries.paused) });

export default function dashboard(req, res) {
  const url = new URL(req.url, 'http://localhost');
  // The local runtime supplies the original URL. A rewritten invocation can
  // supply the function path with the matched endpoint in its query instead.
  if (url.pathname === '/api/dashboard' || url.pathname === '/api/dashboard.js') {
    const route = url.searchParams.get('__everycollRoute');
    // Member pages are served here, not as static files, so each request is checked for a session.
    const page = url.searchParams.get('__everycollPage');
    if (route && /^[a-z]+(?:[-/][a-z]+)*$/.test(route)) url.pathname = '/api/' + route;
    else if (page && /^(?:studio|briefing|admin|my|(?:index|briefing|admin|my|landing)\.html)$/.test(page)) url.pathname = '/' + page;
    else if (url.searchParams.has('__everycollHome')) url.pathname = '/';
  }
  url.searchParams.delete('__everycollRoute');
  url.searchParams.delete('__everycollPage');
  url.searchParams.delete('__everycollHome');
  req.url = url.pathname + url.search;
  return handle(req, res);
}
