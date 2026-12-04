import assert from 'node:assert/strict';
import test from 'node:test';
import { createChannelStatsReader } from '../dashboard/channel-stats.mjs';

const id = i => 'UC' + String(i).padStart(22, '0');
const readKey = async () => 'test-key';
const startedAt = Date.parse('2026-11-29T00:00:00Z');

function publicItems(ids) {
  return ids.map(id => ({ id, statistics: { hiddenSubscriberCount: false, subscriberCount: '12300' } }));
}

test('fetches distinct channel IDs in batches of 50 and preserves public zero, hidden and unavailable counts', async () => {
  const ids = Array.from({ length: 102 }, (_, index) => id(index));
  const batches = [];
  const read = createChannelStatsReader({ readKey, now: () => startedAt, transport: async (url, options) => {
    assert.equal(url.origin + url.pathname, 'https://www.googleapis.com/youtube/v3/channels');
    assert.equal(url.searchParams.get('part'), 'statistics');
    assert.equal(url.searchParams.get('maxResults'), '50');
    assert.equal(url.searchParams.has('key'), false);
    assert.equal(options.headers['X-Goog-Api-Key'], 'test-key');
    const batch = url.searchParams.get('id').split(',');
    batches.push(batch);
    const items = publicItems(batch);
    for (const item of items) {
      if (item.id === id(0)) item.statistics.subscriberCount = '0';
      if (item.id === id(1)) item.statistics.hiddenSubscriberCount = true;
      if (item.id === id(2)) delete item.statistics.subscriberCount;
    }
    return Response.json({ items: items.filter(item => item.id !== id(3)) });
  } });
  const stats = await read([...ids, ids[0], '', null]);
  assert.deepEqual(batches.map(batch => batch.length), [50, 50, 2]);
  assert.deepEqual([...stats.keys()], ids);
  assert.deepEqual([0, 1, 2, 3, 4].map(i => [stats.get(id(i)).status, stats.get(id(i)).count]), [
    ['public', 0], ['hidden', null], ['unavailable', null], ['unavailable', null], ['public', 12300],
  ]);
  assert.equal(stats.get(id(4)).observedAt, new Date(startedAt).toISOString());
});

test('overlapping requests share in-flight work and keep each channel’s original observation timestamp for 24 hours', async () => {
  const gate = Promise.withResolvers();
  const calls = [];
  let now = startedAt;
  const read = createChannelStatsReader({ readKey, now: () => now, transport: async url => {
    const batch = url.searchParams.get('id').split(',');
    calls.push(batch);
    if (batch.includes(id(1))) await gate.promise;
    return Response.json({ items: publicItems(batch) });
  } });
  const first = read([id(1), id(2)]);
  const second = read([id(2), id(3)]);
  gate.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(calls, [[id(1), id(2)], [id(3)]]);
  assert.deepEqual(a.get(id(2)), b.get(id(2)));
  now += 86_400_000 - 1;
  assert.equal((await read([id(2)])).get(id(2)).observedAt, new Date(startedAt).toISOString());
  assert.equal(calls.length, 2);
  now++;
  assert.equal((await read([id(2)])).get(id(2)).observedAt, new Date(now).toISOString());
  assert.equal(calls.length, 3);
});

test('failures are sanitized and retryable, including malformed pages; invalid IDs need no credentials', async () => {
  let step = 0;
  const read = createChannelStatsReader({ readKey, transport: async () => {
    step++;
    // A network fault is attempted three times before it is reported.
    if (step <= 3) throw new Error('private upstream details');
    if (step === 4) return Response.json({ error: { errors: [{ reason: 'quotaExceeded' }] } }, { status: 403 });
    if (step === 5) return Response.json({ items: [{ id: id(1), statistics: { subscriberCount: '' } }] });
    if (step === 6) return Response.json({ items: [publicItems([id(1)])[0]], nextPageToken: 'next' });
    if (step === 7) return Response.json({});
    return Response.json({ items: publicItems([id(1), id(2)]) });
  } });
  for (const code of ['source_network', 'source_quota', 'source_response_shape', 'source_response_shape']) {
    await assert.rejects(read([id(1), id(2)]), { message: code, code });
  }
  assert.equal((await read([id(1), id(2)])).get(id(1)).count, 12300);
  let keyReads = 0;
  const unconfigured = createChannelStatsReader({ readKey: () => { keyReads++; }, transport: () => assert.fail() });
  assert.deepEqual(await unconfigured([null, 'channel name']), new Map());
  assert.equal(keyReads, 0);
  await assert.rejects(unconfigured([id(1)]), { code: 'missing_credentials' });
});
