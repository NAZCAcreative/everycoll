import { missingKeys, scheduleSlot } from './config.mjs';
import { claim, mark, saveSnapshot } from './database.mjs';
import { fetchSnapshot } from './sources.mjs';
import { createRegistrationReader, readRegistrationBatch } from './channel-country.mjs';
import { youtubeKeywordRows } from './youtube-keywords.mjs';
import { topicBatch, topicSource } from './youtube-topics.mjs';
import { trackedJobs, trackedSource, searchSnapshot } from './automatic-briefings.mjs';
import { createKeywordSearchReader } from './youtube-query.mjs';
import { channelSearchVersion } from './channel-topics.mjs';

export function errorCode(error) {
  return /^[a-z0-9_]{1,64}$/i.test(error?.code ?? '') ? error.code : 'unexpected_error';
}

// Visit every market for a subject before spending search calls on the next
// subject. Rotate the first market so a shared quota cannot always exclude the same countries.
export function dailyJobOrder(jobs, slot) {
  const byTopic = new Map();
  for (const job of jobs) if (job.source === topicSource) {
    if (!byTopic.has(job.key)) byTopic.set(job.key,[]);
    byTopic.get(job.key).push(job);
  }
  const ordered = jobs.filter(job => job.source !== topicSource);
  let offset = Math.floor(slot.getTime()/86400000);
  for (const group of byTopic.values()) {
    const start = offset++ % group.length;
    ordered.push(...group.slice(start),...group.slice(0,start));
  }
  return ordered;
}

export async function runCollection(db, config, env, {
  now = new Date(), collect, readSearch = createKeywordSearchReader({ readKey: () => env.YOUTUBE_API_KEY }),
  report = entry => console.log(JSON.stringify(entry)), batch = topicBatch(),
} = {}) {
  const slot = scheduleSlot(now, config.time);
  const counts = { succeeded: 0, failed: 0, skipped: 0, unsupported: 0 };
  const { rows } = await db.query("select pg_try_advisory_lock(hashtextextended('everycoll:daily-collector', 0)) as acquired");
  if (!rows[0].acquired) {
    report({ status: 'already_running', scheduled_for: slot.toISOString() });
    return counts;
  }
  try {
    const purge = await db.query('select everycoll.purge_expired_runs() as removed');
    report({ status: 'starting', scheduled_for: slot.toISOString(), expired_removed: Number(purge.rows[0].removed) });
    const markets = [...new Set(config.jobs.filter(job => job.source === topicSource).map(job => job.country))];
    if (!collect) {
      const focus = [...new Set(config.jobs.filter(job => job.params?.localChannelSearch).map(job => job.country))];
      if (focus.length) {
        try {
          const saved = await db.query('select * from everycoll.youtube_topic_search_pages($1::text[],$2::integer)',[focus,channelSearchVersion]);
          for (const {market,topic,page} of saved.rows) {
            const key = market+'/'+topic, pages = batch.channelPages.get(key) ?? [];
            const index = pages.findIndex(p => p.response_key === page.response_key);
            if (index < 0) pages.push(page);
            else if (Date.parse(page.fetched_at)>Date.parse(pages[index].fetched_at)) pages[index] = page;
            batch.channelPages.set(key,pages);
          }
          report({status:'same_day_search_pages',count:[...batch.channelPages.values()].flat().filter(p=>p.endpoint==='/youtube/v3/search').length});
        } catch (error) {
          if (!['42883','42501'].includes(error.code)) throw error;
          report({status:'search_cache_unavailable',error:errorCode(error)});
        }
      }
      const registrations = createRegistrationReader(ids=>readRegistrationBatch(ids,env.YOUTUBE_API_KEY));
      collect = (job, settings) => fetchSnapshot(job, settings, undefined, batch, {registrations});
    }
    const jobs = markets.length ? [...dailyJobOrder(config.jobs,slot), ...await trackedJobs(db, markets)] : config.jobs;
    for (const job of jobs) {
      const days = job.platform === 'youtube' ? Math.min(30, config.retentionDays) : config.retentionDays;
      const log = { platform: job.platform, source: job.source, country: job.country, scheduled_for: slot.toISOString(),
        ...(job.source === topicSource && { category: job.key }) };
      const id = await claim(db, job, slot, days);
      if (!id) {
        counts.skipped++;
        report({ ...log, status: 'skipped_existing' });
        continue;
      }
      if (job.unsupported) {
        await mark(db, id, 'unsupported', 'unsupported_market');
        counts.unsupported++;
        report({ ...log, status: 'unsupported' });
        continue;
      }
      try {
        const missing = missingKeys(job, env);
        if (missing.length) throw Object.assign(new Error(), { code: 'missing_credentials' });
        const snapshot = job.source === trackedSource ? await searchSnapshot(job, readSearch) : await collect(job, env);
        if (job.source === topicSource || (job.source === 'most_popular' && job.limit === 1000)) {
          const videos = snapshot.items.filter(item => item.kind === 'video').map(item => ({
            rank: item.position, videoId: item.external_id, channelId: item.author_external_id,
            title: item.title, tags: item.attributes?.tags ?? [], chartOrigin: item.attributes?.chartOrigin,
          }));
          snapshot.youtubeKeywords = snapshot.topicSample && snapshot.topicSample.state !== 'qualified' ? [] : youtubeKeywordRows(videos, job.source);
        }
        const eligible = job.access === 'public' && (config.displaySources.includes(job.source) ||
          (job.source === topicSource && config.displaySources.includes('most_popular')));
        await saveSnapshot(db, id, snapshot, days, eligible);
        counts.succeeded++;
        const chart = job.source === 'most_popular' ? {
          target_videos: job.limit,
          collected_videos: snapshot.items.filter(item => item.kind === 'video').length,
          category_videos: snapshot.items.filter(item => item.attributes?.chartOrigin?.type === 'category').length,
          pages: snapshot.responses.length,
        } : job.source === topicSource ? { collected_videos: snapshot.items.filter(item => item.kind === 'video').length } : {};
        report({ ...log, status: 'succeeded', observed_at: snapshot.observedAt, items: snapshot.items.length, ...chart,
          ...(snapshot.channelSearchError && {channel_search_error:snapshot.channelSearchError}),
          ...(snapshot.topicSample && {sample:snapshot.topicSample}),
          ...(snapshot.youtubeKeywords && { collected_keywords: snapshot.youtubeKeywords.length }),
          ...(snapshot.trackedScore && { scored_videos: snapshot.trackedScore.sampleSize }) });
      } catch (error) {
        const code = errorCode(error);
        const status = code === 'unsupported_market' ? 'unsupported' : 'failed';
        await mark(db, id, status, code);
        counts[status]++;
        report({ ...log, status, error: code });
      }
    }
    if (markets.length) {
      const { rows } = await db.query('select everycoll.prepare_daily_briefings($1::timestamptz) as result', [slot.toISOString()]);
      report({ status: 'briefings_prepared', scheduled_for: slot.toISOString(), ...rows[0].result });
    }
    return counts;
  } finally {
    await db.query("select pg_advisory_unlock(hashtextextended('everycoll:daily-collector', 0))");
  }
}
