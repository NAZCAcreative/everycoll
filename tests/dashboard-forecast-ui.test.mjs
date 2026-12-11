import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setImmediate as settle} from 'node:timers/promises';
import {runInNewContext} from 'node:vm';

const script = await readFile(new URL('../dashboard/public/briefing-forecast.js', import.meta.url), 'utf8');
const tabs = await readFile(new URL('../dashboard/public/briefing-tabs.js', import.meta.url), 'utf8');
const page = await readFile(new URL('../dashboard/public/briefing.html', import.meta.url), 'utf8');

class Element {
  children = [];
  dataset = {};
  style = {setProperty() {}};
  focus() {}
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(key, value) { this[key] = value; }
  set textContent(text) { this.replaceChildren(String(text)); }
  get textContent() { return this.children.map(node => typeof node === 'string' ? node : node.textContent).join(' '); }
}

async function open() {
  const elements = new Map([...page.matchAll(/id="(forecast\w+)"/g)].map(([, id]) => [id, new Element()]));
  const get = id => elements.get(id), requests = [];
  const response = body => ({ok:true, json:async () => body});
  const fetch = path => {
    if (path === '/api/briefing/options') return Promise.resolve(response({countries:[{code:'KR', name:'한국'}, {code:'JP', name:'일본'}]}));
    const request = Promise.withResolvers();
    requests.push({path, fail:request.reject, reply:data => request.resolve(response(data))});
    return request.promise;
  };
  elements.set('forecast', new Element());
  runInNewContext(tabs + '\n' + script, {document:{getElementById:get, querySelectorAll:() => [], createElement:() => new Element()}, fetch, URLSearchParams,
    AbortController, AbortSignal, setTimeout, clearTimeout});
  await settle();
  return {get, requests};
}

const prospective = {day:'2026-12-04', method:'prospective', size:3, hits:2, baselineHits:1, baselineSize:3, newHits:1, newTotal:2};
const backtest = {day:'2026-12-03', method:'backtest', size:5, hits:1, baselineHits:2, baselineSize:5, newHits:0, newTotal:0};
const report = {country:'KR', method:'prospective', baseDay:'2026-12-04', targetDay:'2026-12-05', score:null,
  terms:[{term:'새 주제', position:1, todayRank:22}], history:[backtest, prospective],
  overall:{prospective:{...prospective, hits:8, size:10}, backtest}};

test('forecast performance keeps issuance types and denominators separate, including daily drilldown', async () => {
  const {get, requests} = await open();
  requests[0].reply(report);
  await settle();
  const table = get('forecastFigures');
  assert.match(table.children[0].textContent, /사전 발행 66.7% 2 \/ 3 33.3% 1 \/ 3 50% 1 \/ 2/);
  assert.match(table.children[1].textContent, /과거 재현 20% 1 \/ 5 40% 2 \/ 5 — 새 진입 없음/);
  get('forecastScope').value = 'overall';
  get('forecastScope').onchange();
  assert.match(table.children[0].textContent, /80% 8 \/ 10/);
  assert.match(get('forecastAxis').textContent, /한국/);
  const day = get('forecastDays').children[1];
  assert.match(day['aria-label'], /사전 발행 · 2 \/ 3/);
  day.onclick();
  assert.ok(requests[1].path.includes('date=2026-12-04'));
  requests[1].reply({...report, score:prospective, targetDay:prospective.day, baseDay:backtest.day,
    terms:[{...report.terms[0], actualRank:10}]});
  await settle();
  assert.match(get('forecastList').textContent, /신규 진입 적중/);
  assert.match(get('forecastNote').textContent, /예측 적중 2 \/ 3개/);
  assert.equal(get('forecastBack').hidden, false);
});

test('changing country clears every result and rejects late responses; empty and retry states retain no earlier country', async () => {
  const {get, requests} = await open();
  requests[0].reply(report);
  await settle();
  get('forecastDays').children[0].onclick();
  const picker = get('forecastCountry');
  picker.value = 'JP';
  picker.onchange();
  assert.equal(get('forecastBody').hidden, true);
  assert.equal(get('forecastFigures').children.length, 0);
  requests[2].reply({country:'JP', targetDay:null});
  requests[1].reply(report);
  await settle();
  assert.match(get('forecastNote').textContent, /아직 공개된 예측이 없습니다/);
  assert.equal(get('forecastDays').children.length, 0);
  assert.equal(get('forecastBack').hidden, true);
  picker.onchange();
  requests[3].fail(new Error('offline'));
  await settle();
  assert.equal(get('forecastRetry').hidden, false);
  get('forecastRetry').onclick();
  requests[4].reply({...report, country:'JP'});
  await settle();
  assert.equal(get('forecastBody').hidden, false);
  assert.match(get('forecastNote').textContent, /일본/);
});
