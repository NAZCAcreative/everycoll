import { configuration, missingKeys, scheduleSlot } from './config.mjs';
import { checkDatabase, connectDatabase, pausedCountries, retryRequest } from './database.mjs';
import { errorCode, runCollection } from './run.mjs';
import { topicSource } from './youtube-topics.mjs';

const mode = process.argv[2] ?? 'plan';
let db;
let connected = false;
try {
  if (!['plan', 'check', 'run', 'retry'].includes(mode) || process.argv.length > 3) {
    throw new Error('Usage: node worker/cli.mjs plan|check|run|retry');
  }
  const config = configuration(process.env);
  const dailyBriefings = config.jobs.some(job => job.source === topicSource);
  if (mode === 'plan' || mode === 'check') {
    const jobs = config.jobs.map(job => {
      const missing = missingKeys(job, process.env);
      const status = job.unsupported ? 'unsupported' : missing.length ? 'missing_credentials' : 'configured';
      return { platform: job.platform, source: job.source, country: job.country,
        ...(job.source === 'category_top' && { category: job.key }), limit: job.limit, status, missing };
    });
    console.log(JSON.stringify({ time_kst: config.time, scheduled_for: scheduleSlot(new Date(), config.time),
      database_configured: Boolean(process.env.EVERYCOLL_DATABASE_URL), daily_briefings: dailyBriefings,
      subscriber_keyword_searches: dailyBriefings ? 'from_saved_interests' : 'disabled', jobs }, null, 2));
  }
  if (mode !== 'plan') {
    db = connectDatabase(process.env);
    db.on('error', error => { console.error('database connection:', errorCode(error)); process.exitCode = 1; });
    await db.connect();
    connected = true;
    await checkDatabase(db, config.jobs.some(job => job.source === 'most_popular' && job.limit === 1000) || dailyBriefings, dailyBriefings);
    // The administration page pauses a country; its jobs are left out of this run.
    const paused = await pausedCountries(db);
    if (mode === 'check') {
      console.log('Paused countries: ' + ([...paused].sort().join(',') || 'none'));
      if (config.jobs.some(job => missingKeys(job, process.env).length)) throw new Error('Missing enabled platform credentials');
      console.log('Database privileges and configuration OK');
    } else if (mode === 'retry') {
      // An administrator asked for the failed jobs of the current schedule to run again.
      const request = await retryRequest(db);
      if (request) {
        let counts = { error: 'unexpected_error' };
        try {
          counts = await runCollection(db, { ...config, jobs: config.jobs.filter(job => !paused.has(job.country)) }, process.env);
        } finally { await request.finish(counts); }
        console.log(JSON.stringify({ status: 'retried', ...counts }));
        if (counts.failed) process.exitCode = 1;
      }
    } else {
      const counts = await runCollection(db, { ...config, jobs: config.jobs.filter(job => !paused.has(job.country)) }, process.env);
      console.log(JSON.stringify({ status: 'finished', ...counts }));
      if (counts.failed) process.exitCode = 1;
    }
  }
} catch (error) {
  // Database and transport errors can include connection strings or request URLs.
  const safeConfig = /^(Missing |Invalid EVERYCOLL_|Use Supabase |Expected a PostgreSQL URL|Set X_COUNTRY_WOEIDS|EVERYCOLL_|X_COUNTRY_WOEIDS|THREADS_OWN_POST_IDS|Usage: )/.test(error.message);
  console.error(safeConfig ? error.message : 'Collector error: ' + errorCode(error));
  process.exitCode = 1;
} finally {
  if (connected) await db.end();
}
