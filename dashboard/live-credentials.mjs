import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const helper = fileURLToPath(new URL('./live-credentials.ps1', import.meta.url));
const projectEnv = new URL('../.env.local', import.meta.url);
let savedKey;
let pendingRead;

function candidate(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z0-9_-]{16,256}$/.test(key) ? key : undefined;
}

function storagePath() {
  return process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'everycoll-youtube-key.txt') : undefined;
}

function failure(code) {
  return Object.assign(new Error(code), { code });
}

// Both directions use anonymous pipes. Only the operation and script path
// appear in the child process's command line.
function protectData(operation, input) {
  return new Promise((resolve, reject) => {
    const child = execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, operation,
    ], { windowsHide: true, timeout: 10000, maxBuffer: 16 * 1024 }, (error, output) => {
      if (error) reject(failure('live_key_protection_failed'));
      else resolve(output.trim());
    });
    child.stdin.on('error', () => reject(failure('live_key_protection_failed')));
    child.stdin.end(input, 'utf8');
  });
}

async function readConfiguredKey() {
  if (process.env.VERCEL === '1') return candidate(process.env.YOUTUBE_API_KEY);
  const destination = storagePath();
  if (destination) {
    try {
      const encrypted = await readFile(destination, 'utf8');
      const key = candidate(await protectData('Open', encrypted));
      if (key) return savedKey ??= key;
    } catch {
      // No usable key for this Windows account. Try the deployment settings.
    }
  }
  const environmentKey = candidate(process.env.YOUTUBE_API_KEY);
  if (environmentKey) return savedKey ?? environmentKey;
  try {
    const { YOUTUBE_API_KEY } = parseEnv(await readFile(projectEnv, 'utf8'));
    return savedKey ?? candidate(YOUTUBE_API_KEY);
  } catch {
    return savedKey;
  }
}

export async function getLiveKey() {
  if (savedKey) return savedKey;
  pendingRead ??= readConfiguredKey().finally(() => { pendingRead = undefined; });
  return pendingRead;
}

// The calling route validates the candidate against YouTube before saving it.
export async function setLiveKey(value) {
  const key = candidate(value);
  if (!key) throw failure('live_key_invalid');
  if (process.platform === 'win32') {
    const destination = storagePath();
    if (!destination) throw failure('live_key_save_failed');
    const temporary = destination + '.' + randomUUID() + '.tmp';
    try {
      const encrypted = await protectData('Seal', key);
      if (!encrypted) throw failure('live_key_save_failed');
      await writeFile(temporary, encrypted, { flag: 'wx', mode: 0o600 });
      await rename(temporary, destination);
    } catch {
      throw failure('live_key_save_failed');
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  savedKey = key;
}
