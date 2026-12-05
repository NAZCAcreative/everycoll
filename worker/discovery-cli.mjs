import {connectDatabase,pausedCountries} from './database.mjs';
import {collectDiscovery} from './youtube-discovery.mjs';
import {errorCode} from './run.mjs';

const db=connectDatabase(process.env);
try {
  if (!process.env.YOUTUBE_API_KEY) throw Object.assign(new Error(),{code:'missing_youtube_key'});
  await db.connect();
  const rpc=async(action,inputs)=>(await db.query('select public.everycoll_discovery_task($1,$2) as result',[action,inputs])).rows[0].result;
  const result=await collectDiscovery({rpc,key:process.env.YOUTUBE_API_KEY,paused:await pausedCountries(db)});
  console.log(JSON.stringify(result));
} catch(error) {
  console.error('Discovery worker:',errorCode(error));
  process.exitCode=1;
} finally {await db.end();}
