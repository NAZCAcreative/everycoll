import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { seoulDay } from './archive-date.mjs';
import { channelSearchVersion } from '../worker/channel-topics.mjs';

const retention = 7 * 86_400_000;
const filename = /^(\d{4}-\d{2}-\d{2})-([A-Z]{2})\.json$/;

// A whole observed market is replaced atomically. Days and markets never share rows.
export function localTopicArchive(directory, now = Date.now) {
  async function dates(code) {
    let files;
    try { files = await readdir(directory); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    const cutoff = seoulDay(new Date(now() - retention).toISOString());
    const days = [];
    for (const file of files) {
      const match = filename.exec(file);
      if (!match) continue;
      if (match[1] <= cutoff) await unlink(path.join(directory,file)).catch(error => { if (error.code !== 'ENOENT') throw error; });
      else if (match[2] === code) days.push(match[1]);
    }
    return days.sort().reverse();
  }
  async function read(code, day) {
    const name = day + '-' + code + '.json';
    if (!filename.test(name)) return null;
    try {
      const data = JSON.parse(await readFile(path.join(directory,name),'utf8'));
      return data.version === 1 && data.code === code && data.archiveDate === day && Date.parse(data.validUntil) > now() &&
        Array.isArray(data.charts) && data.charts.every(c => c.code === code && (!c.observedAt || seoulDay(c.observedAt) === day)) ? data : null;
    } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return null; throw error; }
  }
  async function save(code, charts, channelPages) {
    const successful = charts.filter(c => c.status === 'succeeded');
    if (!successful.some(c => c.videos.length)) return false;
    const observed = Math.max(...successful.map(c => Date.parse(c.observedAt)));
    if (!Number.isFinite(observed)) return false;
    const archiveDate = seoulDay(new Date(observed).toISOString());
    if (charts.some(c => c.code !== code || (c.observedAt && seoulDay(c.observedAt) !== archiveDate) ||
      c.videos.some(v => v.observedAt && seoulDay(v.observedAt) !== archiveDate))) return false;
    const name = archiveDate + '-' + code + '.json';
    if (!filename.test(name)) return false;
    const ready = successful.filter(c => !c.channelSearchUnavailable).length;
    const previous = await read(code,archiveDate);
    if (previous?.searchVersion === channelSearchVersion && previous.ready >= ready) return false;
    await mkdir(directory,{recursive:true});
    const target = path.join(directory,name), temp = target + '.' + randomUUID() + '.tmp';
    const data = {version:1,searchVersion:channelSearchVersion,code,archiveDate,ready,observedAt:new Date(observed).toISOString(),
      validUntil:new Date(Date.parse(archiveDate + 'T00:00:00+09:00') + retention).toISOString(),charts,channelPages:Object.fromEntries(channelPages)};
    try {
      await writeFile(temp,JSON.stringify(data),{flag:'wx'});
      await rename(temp,target);
    } finally { await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    return true;
  }
  return {dates,read,save};
}
