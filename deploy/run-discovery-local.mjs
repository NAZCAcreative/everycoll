import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {getLiveKey} from '../dashboard/live-credentials.mjs';
import {collectDiscovery} from '../worker/youtube-discovery.mjs';

// Workstation fallback. Only observed public data crosses the database boundary.
// The YouTube credential is used exclusively by the Google API client.
async function run() {
  const key=await getLiveKey();
  if (!key) throw new Error('missing_youtube_key');
  const ps="$s=ConvertTo-SecureString (Get-Content -Raw -LiteralPath (Join-Path $env:LOCALAPPDATA 'everycoll-supabase-token.txt')).Trim(); [Console]::Write((New-Object Net.NetworkCredential('',$s)).Password)";
  const {stdout}=await promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{windowsHide:true});
  const headers={Authorization:'Bearer '+stdout.trim(),'Content-Type':'application/json'};
  async function rpc(action,inputs) {
    const encoded=Buffer.from(JSON.stringify(inputs),'utf8').toString('base64');
    if (!['start','save','candidates','finish'].includes(action)) throw new Error('invalid_action');
    const query="select public.everycoll_discovery_task('"+action+"',convert_from(decode('"+encoded+"','base64'),'UTF8')::jsonb) as result";
    const res=await fetch('https://api.supabase.com/v1/projects/woajelcxewisysfugeie/database/query',{
      headers,method:'POST',body:JSON.stringify({query}),redirect:'error',signal:AbortSignal.timeout(25000)});
    if (!res.ok) throw new Error('database_'+res.status);
    return (await res.json())[0].result;
  }
  console.log(JSON.stringify(await collectDiscovery({rpc,key})));
}
run().catch(error=>{
  console.error(/^(database_\d+|youtube_\d+|missing_youtube_key)$/.test(error.message)?error.message:'discovery_failed');
  process.exitCode=1;
});
