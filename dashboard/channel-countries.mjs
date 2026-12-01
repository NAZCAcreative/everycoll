import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { createRegistrationReader, readRegistrationBatch, registeredCountry, registrationTtl, scopeCountryCharts } from '../worker/channel-country.mjs';
import { getLiveKey } from './live-credentials.mjs';

export function createArchiveCountryScoper(file) {
  const cache = new Map();
  let loaded, writing = Promise.resolve(), revision = 0, saved = 0;
  let retryAt = 0, lastSourceError;
  const fresh = entry => Date.parse(entry?.checkedAt) <= Date.now() && Date.parse(entry.checkedAt) > Date.now()-registrationTtl;
  async function open() {
    if (!file) return;
    try {
      for (const [id,entry] of JSON.parse(await readFile(file,'utf8'))) if (fresh(entry)) cache.set(id,entry);
    } catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  }
  const resolve = createRegistrationReader(async ids => {
    if (Date.now()<retryAt) throw lastSourceError;
    try {
      const rows = await readRegistrationBatch(ids,await getLiveKey());
      revision++;
      return rows;
    } catch (error) {
      if (error.code === 'missing_credentials' || error.code?.startsWith('source_') || error.code==='invalid_credentials') {
        lastSourceError=error;
        retryAt=Date.now()+(error.code==='source_quota' ? 15*60_000 : 60_000);
      }
      throw error;
    }
  },cache);

  return async function scopeArchivedCharts(charts) {
    await (loaded ??= open());
    const pending=new Set();
    const result = await scopeCountryCharts(charts,async ids=>{
      try { return await resolve(ids); }
      catch (error) {
        if (Date.now()>=retryAt) throw error;
        const available=new Map();
        for (const id of ids) {
          if (fresh(cache.get(id))) available.set(id,cache.get(id));
          else if (id) pending.add(id);
        }
        return available;
      }
    });
    if (file && saved !== revision) {
      writing = writing.catch(()=>{}).then(async () => {
        if (saved === revision) return;
        const version = revision, temporary = new URL('channel-countries-'+randomUUID()+'.tmp',file);
        try {
          await mkdir(new URL('.',file), {recursive:true});
          await writeFile(temporary,JSON.stringify([...cache].filter(([,entry])=>fresh(entry))),{flag:'wx'});
          await rename(temporary,file);
          saved = version;
        } finally { await unlink(temporary).catch(()=>{}); }
      });
      await writing;
    }
    return result.map((chart,i)=>({...chart,countryVerificationPending: pending.size ? new Set(charts[i].videos.filter(v=>
      !registeredCountry(v) && !v.channelCountryCheckedAt && pending.has(v.channelId)).map(v=>v.videoId??v.rank)).size : 0}));
  };
}
