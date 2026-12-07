import { privateStore } from './private-store.mjs';
import { readInput, requestError, respond, sameOrigin } from './private-http.mjs';
import { catalog, compareCountryOrder } from './chart.mjs';

const status = { invalid_request:400, too_large:413, signed_out:401, forbidden:403, different_account:409,
  missing:404, protected:409, busy:409 };
const memberActions = { block:'block', unblock:'unblock', signOut:'sign_out' };

// The database confirms the administrator on every call, so nothing here
// depends on what the browser or a reused session says about the caller.
export function createAdmin({ accounts, archive, hosted = false, countries,
  storage,
  // What members open; the pages still work when these figures cannot be read. A caller
  // that supplies its own store and no activity store gets none.
  activity,
  publicOrigin = process.env.EVERYCOLL_PUBLIC_ORIGIN,
  // The plan's disk and the API project's daily allowance; both are shown as the full scale.
  databaseLimit = Number(process.env.EVERYCOLL_DATABASE_LIMIT_GB) || 8,
  quotaLimit = Number(process.env.EVERYCOLL_YOUTUBE_DAILY_QUOTA) || 10_000 } = {}) {
  activity ??= storage ? async () => null : (action, token, data) => privateStore('activity', action, token, data);
  storage ??= (action, token, data) => privateStore('admin', action, token, data);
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
    const methods = { overview:['GET'], members:['GET'], member:['POST'], country:['POST'], system:['GET'], stats:['GET'],
      notice:['POST'], retry:['POST'] };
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
      if (action === 'system') {
        const report = checked(await storage('system', token, { actor }));
        const names = new Map(catalog.countries.map(country => [country.code, country.name]));
        return respond(res, 200, { ...report,
          database:{ ...report.database, limitBytes:databaseLimit * 1024 ** 3,
            countries:(report.database?.countries ?? []).map(entry => ({ ...entry, name:names.get(entry.code) ?? entry.code })) },
          quota:{ ...report.quota, limit:quotaLimit } });
      }
      if (action === 'stats') {
        const report = checked(await storage('stats_report', token, { actor }));
        const names = new Map(catalog.countries.map(country => [country.code, country.name]));
        const topics = new Map(catalog.videoTopics.map(topic => [topic.id, topic.label ?? topic.name ?? topic.id]));
        const named = entry => ({ ...entry, name:names.get(entry.code) ?? entry.code });
        const menus = await Promise.resolve().then(() => activity('report', token, { actor }))
          .then(result => result?.error ? null : result).catch(() => null);
        return respond(res, 200, { ...report, ...(menus && { activity:menus }),
          interests:{ ...report.interests, countries:(report.interests?.countries ?? []).map(named),
            topics:(report.interests?.topics ?? []).map(entry => ({ ...entry, name:topics.get(entry.id) ?? entry.id })) },
          forecast:{ ...report.forecast, countries:(await (countries ? countries.visible(report.forecast?.countries ?? []) :
            report.forecast?.countries ?? [])).map(named).sort((a, b) => compareCountryOrder(a, b)) } });
      }
      if (action === 'notice') {
        const data = await readInput(req);
        if (!data || typeof data.enabled !== 'boolean' || !['info','warn'].includes(data.level) || typeof data.message !== 'string' ||
          data.message.length > 300 || /\p{Cc}/u.test(data.message) || (data.enabled && !data.message.trim())) throw requestError('invalid_request');
        const result = checked(await storage('set_notice', token, { actor, enabled:data.enabled, level:data.level, message:data.message.trim() }));
        countries?.forgetNotice?.();
        return respond(res, 200, result);
      }
      if (action === 'retry') return respond(res, 200, checked(await storage('retry', token, { actor })));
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
        const page = checked(await storage('members', token, { actor, search, offset, limit:50 }));
        const used = await Promise.resolve().then(() => activity('members', token, { actor, ids:(page.members ?? []).map(member => member.id) }))
          .then(result => result?.members ?? null).catch(() => null);
        if (!used) return respond(res, 200, page);
        return respond(res, 200, { ...page, members:(page.members ?? []).map(member => ({ ...member,
          email:used[member.id]?.email ?? null, lastClickAt:used[member.id]?.lastClickAt ?? null,
          clicks:used[member.id]?.clicks ?? 0, menus:used[member.id]?.menus ?? [] })) });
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
