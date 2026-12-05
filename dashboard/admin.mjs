import { privateStore } from './private-store.mjs';
import { readInput, requestError, respond, sameOrigin } from './private-http.mjs';
import { catalog, compareCountryOrder } from './chart.mjs';

const status = { invalid_request:400, too_large:413, signed_out:401, forbidden:403, different_account:409,
  missing:404, protected:409 };
const memberActions = { block:'block', unblock:'unblock', signOut:'sign_out' };

// The database confirms the administrator on every call, so nothing here
// depends on what the browser or a reused session says about the caller.
export function createAdmin({ accounts, archive, hosted = false, countries,
  storage = (action, token, data) => privateStore('admin', action, token, data),
  publicOrigin = process.env.EVERYCOLL_PUBLIC_ORIGIN } = {}) {
  const expectedOrigin = publicOrigin ? new URL(publicOrigin).origin : null;
  function checked(result) {
    if (!result || result.error) throw requestError(result?.error || 'unavailable');
    return result;
  }
  async function collection() {
    // Member figures stay available when the collection archive cannot be read.
    const [index, review] = await Promise.all([
      Promise.resolve().then(() => archive.index()).catch(() => null),
      Promise.resolve().then(() => archive.review()).catch(() => null),
    ]);
    return { archiveDate:index?.archiveDate ?? null, availableDates:index?.availableDates ?? [],
      review:review?.countries ? { day:review.day, reviewedAt:review.reviewedAt,
        countries:countries ? await countries.visible(review.countries) : review.countries } : null };
  }
  // Every collected country with its switch, named for the administration page.
  async function switches() {
    const names = new Map(catalog.countries.map(country => [country.code, country.name]));
    return (countries ? await countries.list() : []).map(entry => ({ ...entry, name:names.get(entry.code) ?? entry.code }))
      .sort((a, b) => compareCountryOrder(a, b));
  }
  return async function handleAdmin(req, res, url) {
    const action = url.pathname.slice('/api/admin/'.length);
    const methods = { overview:['GET'], members:['GET'], member:['POST'], country:['POST'] };
    const allowed = Object.hasOwn(methods, action) && methods[action];
    if (!allowed) return respond(res, 404, { error:'not_found' });
    if (!allowed.includes(req.method)) return respond(res, 405, { error:'method' }, { Allow:allowed.join(', ') });
    if (req.method !== 'GET' && !sameOrigin(req, expectedOrigin)) return respond(res, 403, { error:'origin' });
    try {
      const token = accounts.token(req);
      if (!token) throw requestError('signed_out');
      const actor = req.headers['x-everycoll-account'];
      if (typeof actor !== 'string' || !/^[0-9a-f-]{36}$/.test(actor)) throw requestError('different_account');
      if (action === 'overview') {
        const [summary, collected] = await Promise.all([storage('overview', token, { actor }).then(checked), collection()]);
        return respond(res, 200, { ...summary, collection:collected, countries:await switches(), hosted });
      }
      if (action === 'country') {
        const data = await readInput(req);
        if (!countries || !data || typeof data.code !== 'string' || !/^[A-Z]{2}$/.test(data.code) || typeof data.enabled !== 'boolean')
          throw requestError('invalid_request');
        return respond(res, 200, checked(await countries.set(token, actor, data.code, data.enabled)));
      }
      if (action === 'members') {
        const params = url.searchParams, search = (params.get('search') ?? '').trim();
        const offset = Number(params.get('offset') ?? 0);
        if (search.length > 60 || /\p{Cc}/u.test(search) || !Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000)
          throw requestError('invalid_request');
        return respond(res, 200, checked(await storage('members', token, { actor, search, offset, limit:50 })));
      }
      const data = await readInput(req);
      if (!data || typeof data.id !== 'string' || !/^[0-9a-f-]{36}$/.test(data.id) || !Object.hasOwn(memberActions, data.action))
        throw requestError('invalid_request');
      const result = checked(await storage(memberActions[data.action], token, { actor, id:data.id }));
      // A blocked or signed-out member must not keep a reused session here.
      accounts.forget();
      return respond(res, 200, result);
    } catch (error) {
      const code = Object.hasOwn(status, error.code) ? error.code : 'unavailable';
      return respond(res, status[code] || 503, { error:code });
    }
  };
}
