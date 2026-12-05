import { privateStore } from './private-store.mjs';

// Countries an administrator has paused are left out of every list on the site.
// The setting is reused for a minute; while it cannot be read, the last known
// list stands, and before any read every country is shown.
export function createCollectionCountries({
  storage = (action, token, data) => privateStore('collection', action, token, data), now = Date.now } = {}) {
  let known = [], until = 0, reading = null;
  function list() {
    if (until > now()) return Promise.resolve(known);
    reading ??= Promise.resolve().then(() => storage('countries', null, {})).then(result => {
      if (!Array.isArray(result?.countries)) throw new Error('unavailable');
      known = result.countries;
      until = now() + 60_000;
    }).catch(() => { until = now() + 15_000; }).then(() => { reading = null; return known; });
    return reading;
  }
  async function paused() {
    return new Set((await list()).filter(entry => entry.enabled === false).map(entry => entry.code));
  }
  async function visible(items) {
    const off = await paused();
    return off.size ? items.filter(item => !off.has(item.code)) : items;
  }
  async function set(token, actor, code, enabled) {
    const result = await storage('set_country', token, { actor, code, enabled });
    until = 0;
    return result;
  }
  // The site notice is read at most once a minute; a failed read shows none.
  let notice = null, noticeUntil = 0;
  async function currentNotice() {
    if (noticeUntil > now()) return notice;
    try {
      const found = await storage('notice', null, {});
      notice = found?.enabled && found.message ? {level:found.level, message:found.message, updatedAt:found.updatedAt} : null;
      noticeUntil = now() + 60_000;
    } catch { noticeUntil = now() + 15_000; }
    return notice;
  }
  // Tomorrow's expected keywords change once a day, after the collection.
  const forecasts = new Map();
  async function forecast(country, day = null) {
    const key = country + '/' + (day ?? '');
    const kept = forecasts.get(key);
    if (kept && kept.until > now()) return kept.value;
    const value = await storage('forecast', null, {country, ...(day && {day})});
    if (!value || value.error) throw Object.assign(new Error('unavailable'), {code:'rankings_unavailable'});
    if (forecasts.size >= 60) forecasts.delete(forecasts.keys().next().value);
    forecasts.set(key, {value, until:now() + 5 * 60_000});
    return value;
  }
  return { list, paused, visible, set, notice:currentNotice, forgetNotice:() => { noticeUntil = 0; }, forecast };
}
