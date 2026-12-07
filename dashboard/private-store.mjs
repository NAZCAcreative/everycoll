import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dashboardDatabase } from './postgres.mjs';

const helper = fileURLToPath(new URL('./briefing-store.ps1', import.meta.url));
const unavailable = () => Object.assign(new Error('unavailable'), { code: 'unavailable' });

export async function privateStore(service, action, handle, settings) {
  // Member administration uses the account connection and its own entry point.
  const account = ['account', 'admin', 'collection', 'activity'].includes(service);
  const url = (account && process.env.EVERYCOLL_ACCOUNT_DATABASE_URL) || process.env.EVERYCOLL_BRIEFING_DATABASE_URL
    || process.env.EVERYCOLL_DASHBOARD_DATABASE_URL;
  if (url) {
    const db = dashboardDatabase(url);
    const { rows } = !account && action === 'preview'
      ? await db.query('select everycoll.briefing_preview($1,$2,$3::date) as result', [settings.country,settings.topic,settings.date])
      : await db.query(service === 'admin' ? 'select everycoll.admin_access($1,$2,$3::jsonb) as result' :
        service === 'collection' ? 'select everycoll.collection_access($1,$2,$3::jsonb) as result' :
        service === 'activity' ? 'select everycoll.activity_access($1,$2,$3::jsonb) as result' :
        account ? 'select everycoll.account_access($1,$2,$3::jsonb) as result' :
        'select everycoll.automatic_briefing($1,$2,$3::jsonb) as result', [action,handle,JSON.stringify(settings)]);
    return rows[0].result;
  }
  if (process.platform !== 'win32') throw unavailable();
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',helper,'-Store',service],
      { windowsHide: true, timeout: 22_000, maxBuffer: 8*1024*1024 }, (error, stdout) => {
        if (error) return reject(unavailable());
        try { resolve(JSON.parse(stdout)); } catch { reject(unavailable()); }
      });
    child.stdin.on('error', () => reject(unavailable()));
    child.stdin.end(Buffer.from(JSON.stringify({ action, handle, settings })).toString('base64'));
  });
}
