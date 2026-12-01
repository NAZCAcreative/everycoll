import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { getLiveKey } from './live-credentials.mjs';
import { listYouTubeItems } from '../worker/youtube-api.mjs';
import { formatMetadata, videoFormat } from '../worker/youtube-format.mjs';

const week = 7 * 86_400_000;
const idPattern = /^[A-Za-z0-9_-]{11}$/;

async function readDetails(ids, key, includeTopics) {
  return listYouTubeItems('videos', { id: ids.join(','), part: 'contentDetails,player' + (includeTopics ? ',snippet,topicDetails' : ''), maxWidth: 640,
    fields: 'items(id,contentDetails/duration,player(embedWidth,embedHeight)' + (includeTopics ? ',snippet/title,topicDetails' : '') + ')' },
  key, fetch, AbortSignal.timeout(5000));
}

// The archived title, genre, rank and metrics retain their original observation.
// Supplemental public metadata carries a separate lookup time.
export function createArchiveFormatReader({ cacheFile, readKey = getLiveKey, read = readDetails, now = Date.now, includeTopics = false } = {}) {
  const known = new Map(), pending = new Map();
  const lanes = [Promise.resolve(), Promise.resolve()];
  let nextLane = 0, retryAt = 0, opening, writing = Promise.resolve(), dirty = false;
  function fresh(entry) {
    return entry && Number.isFinite(entry.checkedAt) && entry.checkedAt <= now() && entry.checkedAt + week > now();
  }
  async function open() {
    if (!cacheFile) return;
    try {
      for (const [id, entry] of JSON.parse(await readFile(cacheFile, 'utf8'))) {
        if (idPattern.test(id) && fresh(entry)) known.set(id, entry);
        else dirty = true;
      }
    } catch { /* A missing local cache is populated from public video details. */ }
  }
  function save() {
    if (!cacheFile || !dirty) return writing;
    dirty = false;
    writing = writing.then(async () => {
      const temporary = cacheFile + '.' + randomUUID() + '.tmp';
      try {
        for (const [id, entry] of known) if (!fresh(entry)) known.delete(id);
        await writeFile(temporary, JSON.stringify([...known]), { flag: 'wx' });
        await rename(temporary, cacheFile);
      } catch {
        dirty = true;
        await unlink(temporary).catch(() => {});
      }
    });
    return writing;
  }
  async function lookup(ids) {
    if (now() < retryAt) return;
    try {
      const key = await readKey();
      if (!key) { retryAt = now() + 60_000; return; }
      const items = await read(ids, key, includeTopics);
      const byId = new Map(items.map(item => [item.id, { ...formatMetadata(item),
        ...(includeTopics && { topicTitle: item.snippet?.title, topicDetails: item.topicDetails ?? {} }) }]));
      const checkedAt = now();
      for (const id of ids) known.set(id, { ...byId.get(id), checkedAt, ...(includeTopics && { topicsRead: true }) });
      dirty = true;
    } catch (error) {
      retryAt = now() + (error.code === 'source_quota' ? 15 * 60_000 : 60_000);
    }
  }
  return async function enrich(videos) {
    await (opening ??= open());
    const ids = new Set();
    for (const video of videos) {
      if (!idPattern.test(video.videoId)) continue;
      const needsFormat = !(video.duration && video.embedWidth && video.embedHeight) && videoFormat(video).id !== 'video';
      if (needsFormat || (includeTopics && !video.topicDetails)) ids.add(video.videoId);
    }
    if (!ids.size) return videos;
    const missing = [...ids].filter(id => {
      const entry = known.get(id);
      return (!fresh(entry) || (includeTopics && !entry.topicsRead)) && !pending.has(id);
    });
    if (now() >= retryAt) for (let i = 0; i < missing.length; i += 50) {
      const group = missing.slice(i, i + 50);
      const lane = nextLane++ % lanes.length;
      const task = lanes[lane].then(() => lookup(group)).finally(() => { for (const id of group) pending.delete(id); });
      lanes[lane] = task;
      for (const id of group) pending.set(id, task);
    }
    await Promise.all(new Set([...ids].map(id => pending.get(id)).filter(Boolean)));
    await save();
    return videos.map(video => {
      if (!ids.has(video.videoId)) return video;
      const entry = known.get(video.videoId);
      if (!fresh(entry) || (video.duration && entry.duration && video.duration !== entry.duration)) return video;
      const checkedAt = new Date(entry.checkedAt).toISOString();
      const sameTitle = typeof video.title === 'string' && typeof entry.topicTitle === 'string' &&
        video.title.normalize('NFC').trim() === entry.topicTitle.normalize('NFC').trim();
      const topic = includeTopics && !video.topicDetails && entry.topicDetails && sameTitle
        ? { topicDetails: entry.topicDetails, topicCheckedAt: checkedAt } : {};
      const addDuration = !video.duration && entry.duration;
      const addFrame = entry.duration && !(video.embedWidth && video.embedHeight) && entry.embedWidth && entry.embedHeight;
      if (!addDuration && !addFrame) return topic.topicDetails ? { ...video, ...topic } : video;
      return { ...video, ...topic, ...(addDuration && { duration: entry.duration }),
        ...(addFrame && { embedWidth: entry.embedWidth, embedHeight: entry.embedHeight }), formatCheckedAt: checkedAt };
    });
  };
}
