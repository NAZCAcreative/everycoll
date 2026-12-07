import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const page = await readFile(new URL('../dashboard/public/briefing.html', import.meta.url), 'utf8');

test('the briefing is three tabs, each opening a part that waits behind a sketch until it is complete', () => {
  const tabs = [...page.matchAll(/<button type="button" role="tab" id="(\w+)" data-brief-tab="(\w+)" aria-controls="(\w+)" aria-selected="(true|false)"/g)];
  assert.deepEqual(tabs.map(tab => tab[2]), ['discovery', 'forecast', 'preview']);
  assert.deepEqual(tabs.map(tab => tab[4]), ['true', 'false', 'false']);
  for (const [, id, name, controls] of tabs) {
    assert.equal(controls, name);
    const start = page.indexOf('<section class="brief-');
    const opening = page.slice(start).match(new RegExp('<section class="[^"]*brief-panel" id="' + name + '" role="tabpanel" aria-labelledby="' + id + '" aria-busy="true"( hidden)?>'));
    assert.ok(opening, name);
    // Only the first part is open before the script runs.
    assert.equal(Boolean(opening[1]), name !== 'discovery');
    const from = page.indexOf(opening[0]), next = page.indexOf('role="tabpanel"', from + opening[0].length);
    const part = page.slice(from, next < 0 ? page.length : next);
    assert.equal(part.split('class="panel-wait"').length, 2, name + ' sketch');
    assert.match(part, /class="[^"]*panel-body"/, name + ' body');
  }
  assert.ok(page.indexOf('/briefing-tabs.js') < page.indexOf('/briefing.js'));
});
