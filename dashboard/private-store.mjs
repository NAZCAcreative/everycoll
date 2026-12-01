import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const helper = fileURLToPath(new URL('./briefing-store.ps1', import.meta.url));
const pools = new Map();
const unavailable = () => Object.assign(new Error('unavailable'), { code: 'unavailable' });

export async function privateStore(service, action, handle, settings) {
  const account = service === 'account';
  const url = (account && process.env.EVERYCOLL_ACCOUNT_DATABASE_URL) || process.env.EVERYCOLL_BRIEFING_DATABASE_URL;
  if (url) {
    if (!pools.has(url)) pools.set(url, new pg.Pool({ connectionString: url, max: 4,
      connectionTimeoutMillis: 5000, statement_timeout: 10000, application_name: 'everycoll-dashboard' }));
    const db = pools.get(url);
    const { rows } = !account && action === 'preview'
      ? await db.query('select everycoll.briefing_preview($1,$2,$3::date) as result', [settings.country,settings.topic,settings.date])
      : await db.query(account ? 'select everycoll.account_access($1,$2,$3::jsonb) as result' :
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
