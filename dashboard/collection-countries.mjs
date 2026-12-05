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
  return { list, paused, visible, set };
}
