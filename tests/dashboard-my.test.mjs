import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as settle } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const [html, script] = await Promise.all(['my.html', 'my.js'].map(file =>
  readFile(new URL('../dashboard/public/' + file, import.meta.url), 'utf8')));
const options = {
  countries: [{code:'KR', name:'한국'}, {code:'US', name:'미국'}],
  topics: [{id:'gaming', label:'게임'}],
};
const interests = {countries:['KR', 'US'], topics:['gaming'], terms:[]};
const response = body => ({ok:true, json:async () => body});

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.hidden = this.disabled = false;
    this.value = '';
  }
  append(...nodes) {
    for (const node of nodes) if (node instanceof Element) node.parent = this;
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  get textContent() { return this.children.map(node => typeof node === 'string' ? node : node.textContent).join(''); }
  set textContent(text) { this.replaceChildren(text); }
  remove() { this.parent.children = this.parent.children.filter(node => node !== this); }
  focus() {}
  contains(node) { return this === node || this.children.some(child => child instanceof Element && child.contains(node)); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  querySelectorAll(selector) {
    const selectors = selector.split(/,\s*/);
    return this.children.filter(node => node instanceof Element).flatMap(node => {
      const matches = selectors.includes(node.tag) || selectors.includes('#' + node.getAttribute('id')) ||
        (selectors.includes(':checked') && node.checked);
      return [...(matches ? [node] : []), ...node.querySelectorAll(selector)];
    });
  }
}

// Use the real page's controls, labels and initial visibility when running its browser script.
function pageElements() {
  const ids = new Map(), stack = [new Element('body')];
  for (const [token] of html.match(/<main\b[\s\S]*?<\/main>/)[0].matchAll(/<\/?[^>]+>|[^<]+/g)) {
    if (token.startsWith('</')) { stack.pop(); continue; }
    if (!token.startsWith('<')) { stack.at(-1).append(token); continue; }
    const [, tag] = /^<([\w-]+)/.exec(token);
    const node = new Element(tag);
    for (const [, name, value] of token.slice(tag.length + 1, -1).matchAll(/([\w-]+)(?:="([^"]*)")?/g)) {
      node.setAttribute(name, value ?? '');
    }
    node.hidden = node.attributes.has('hidden');
    node.disabled = node.attributes.has('disabled');
    if (node.attributes.has('id')) ids.set(node.getAttribute('id'), node);
    stack.at(-1).append(node);
    if (!['input', 'img', 'br', 'hr'].includes(tag)) stack.push(node);
  }
  return ids;
}

async function openPage(stored = null) {
  const ids = pageElements(), saves = [], feed = [], discovery = [];
  const get = id => ids.get(id);
  const window = {
    addEventListener() {},
    EverycollCandidates: {
      button(video) {
        const button = new Element('button');
        button.dataset.candidateId = video.videoId;
        return button;
      }
    },
    EverycollAccount: {
      current: async () => ({id:'member'}),
      memberRequest(action, method, body, owner) {
        assert.equal(action, 'interests');
        assert.equal(owner, 'member');
        if (method === 'GET') return Promise.resolve({interests:stored});
        assert.equal(method, 'PUT');
        const pending = Promise.withResolvers();
        saves.push({...pending, body:structuredClone(body)});
        return pending.promise;
      },
    },
  };
  const fetch = (path, init) => {
    if (path === '/api/briefing/options') return Promise.resolve(response(options));
    const pending = Promise.withResolvers();
    const requests = path.startsWith('/api/discovery') ? discovery : feed;
    requests.push({...pending, url:new URL(path, 'https://example.test'), signal:init?.signal});
    return pending.promise;
  };
  runInNewContext(script, {window, document:{getElementById:get, createElement:tag => new Element(tag)},
    fetch, URLSearchParams, AbortController, AbortSignal, setTimeout, clearTimeout});
  await settle();
  return {get, saves, feed, discovery};
}

function pick(container, value) {
  const input = container.querySelectorAll('input').find(node => node.value === value);
  input.checked = true;
  container.onchange({target:input});
}

test('a new member sees the reason to choose interests, can retry a failed save and gets a feed only after completion', async () => {
  const {get, saves, feed} = await openPage();
  const intro = get('interestIntro'), form = get('interestForm'), complete = get('completeInterests');
  assert.equal(intro.hidden, false);
  assert.match(intro.textContent, /국가/);
  assert.match(intro.textContent, /분야/);
  assert.equal(form.hidden, true);
  assert.equal(get('myFeed').hidden, true);
  get('startInterests').onclick();
  assert.equal(form.hidden, false);
  assert.match(complete.textContent, /설정 완료/);
  const submit = () => form.onsubmit({preventDefault() {}});
  await submit();
  assert.equal(saves.length, 0);
  assert.equal(get('interestError').hidden, false);

  pick(get('countryChoices'), 'KR');
  pick(get('topicChoices'), 'gaming');
  const first = submit();
  assert.equal(complete.disabled, true);
  assert.match(complete.textContent, /저장 중/);
  assert.equal(get('termInput').disabled, true);
  await submit();
  assert.equal(saves.length, 1);
  assert.equal(feed.length, 0);
  saves[0].reject(new Error('offline'));
  await first;
  assert.equal(complete.disabled, false);
  assert.equal(get('termInput').disabled, false);
  assert.equal(form.hidden, false);
  assert.equal(get('countryChoices').querySelectorAll(':checked')[0].value, 'KR');
  const second = submit();
  assert.deepEqual(saves[1].body, {countries:['KR'], topics:['gaming'], terms:[]});
  saves[1].resolve({});
  await settle();
  assert.equal(form.hidden, true);
  assert.equal(get('myFeed').hidden, false);
  assert.equal(get('saveConfirmation').hidden, false);
  assert.match(get('saveConfirmation').textContent, /저장/);
  assert.equal(feed.length, 1);
  feed[0].resolve(response({chart:{keywords:[{term:'새 게임'}]}}));
  await second;
  await settle();
  assert.match(get('topicCards').textContent, /새 게임/);
  assert.equal(get('myReload').disabled, false);
});

test('returning members see progress, retain the latest country after a slow request, and can reload failed content', async () => {
  const {get, saves, feed, discovery} = await openPage(interests);
  assert.equal(discovery.length, 0);
  const reload = get('myReload'), status = get('myFeedStatus');
  assert.equal(get('interestIntro').hidden, true);
  assert.equal(get('myFeed').hidden, false);
  assert.equal(reload.disabled, true);
  assert.equal(status.dataset.state, 'loading');
  assert.match(status.textContent, /한국/);
  assert.equal(feed[0].url.searchParams.get('country'), 'KR');

  get('countryTabs').querySelectorAll('button')[1].onclick();
  assert.equal(feed[0].signal.aborted, true);
  assert.equal(feed[1].url.searchParams.get('country'), 'US');
  feed[1].reject(new Error('offline'));
  await settle();
  assert.equal(reload.disabled, false);
  assert.equal(status.dataset.state, 'error');
  assert.match(reload.textContent + status.textContent, /다시|재시도/);
  const failedStatus = status.textContent;
  feed[0].resolve(response({chart:{keywords:[{term:'stale result'}]}}));
  await settle();
  assert.equal(status.textContent, failedStatus);
  assert.doesNotMatch(get('topicCards').textContent, /stale result/);

  reload.onclick();
  assert.equal(reload.disabled, true);
  assert.equal(feed[2].url.searchParams.get('country'), 'US');
  feed[2].resolve(response({chart:{keywords:[{term:'다시 찾은 결과'}]}}));
  await settle();
  assert.equal(reload.disabled, false);
  assert.equal(status.dataset.state, 'ready');
  assert.match(get('topicCards').textContent, /다시 찾은 결과/);
  get('editInterests').onclick();
  assert.equal(get('interestForm').hidden, false);
  get('cancelInterests').onclick();
  assert.equal(get('interestForm').hidden, true);
  assert.equal(get('myFeed').hidden, false);
  assert.equal(feed.length, 3);
  assert.equal(saves.length, 0);
});

test('the first visit shows one measured video with a link, save control, active markets and actual observation window', async () => {
  const {get, discovery} = await openPage();
  const measured = {id:'AAAAAAAAAAA', title:'한국 게임 영상', markets:['KR','RU'], evidence:{market:'KR'},
    from:'2026-12-05T00:00:00Z', to:'2026-12-05T03:00:00Z', increase:'3860'};
  discovery[0].resolve(response({rising:[
    {...measured, id:'BBBBBBBBBBB', title:'일시 중지 국가의 영상', markets:['RU'], evidence:{market:'RU'}}, measured,
    {...measured, id:'CCCCCCCCCCC', title:'두 번째 영상'}
  ]}));
  await settle();
  const list = get('firstVideoList');
  assert.equal(list.children.length, 1);
  assert.match(get('firstVideoReason').textContent, /시간당 조회수 증가량이 상위 10%/);
  assert.match(list.textContent, /한국 수집 목록에서 발견/);
  assert.match(list.textContent, /영상 전체 조회수 \+3,860회/);
  assert.match(list.textContent, /09:00.*12:00.*한국시간/);
  assert.doesNotMatch(list.textContent, /RU|일시 중지|두 번째/);
  assert.equal(list.querySelectorAll('a')[1].href, 'https://www.youtube.com/watch?v=AAAAAAAAAAA');
  assert.equal(list.querySelectorAll('button')[0].dataset.candidateId, measured.id);
});

test('a single observation can fill the first visit without a gain, and the form stays available if discovery fails', async () => {
  const {get, discovery} = await openPage();
  discovery[0].resolve(response({rising:[], pending:[]}));
  await settle();
  assert.ok(discovery[1].url.searchParams.get('date'));
  discovery[1].resolve(response({pending:[{id:'BBBBBBBBBBB', title:'새로 관측한 영상', at:'2026-12-05T04:00:00Z',
    views:'0', evidence:{market:'US'}}]}));
  await settle();
  assert.match(get('firstVideoList').textContent, /미국 수집 목록에서 발견 · 영상 전체 조회수 0회/);
  assert.doesNotMatch(get('firstVideoReason').textContent, /상위 10%/);

  const failed = await openPage();
  failed.get('startInterests').onclick();
  failed.discovery[0].reject(new Error('timeout'));
  await settle();
  assert.equal(failed.get('interestForm').hidden, false);
  assert.equal(failed.get('firstVideoList').children.length, 0);
});

test('a completed topic renders while its keyword search is pending, and the feed distinguishes a partial failure from empty results', async () => {
  const {get, feed} = await openPage({...interests, terms:['주제']});
  const reload = get('myReload'), status = get('myFeedStatus');
  feed[0].resolve(response({chart:{keywords:[{term:'한국 게임'}]}}));
  await settle();
  assert.match(get('topicCards').textContent, /한국 게임/);
  assert.equal(status.dataset.state, 'loading');
  assert.equal(reload.disabled, true);
  feed[1].reject(new Error('offline'));
  await settle();
  assert.equal(status.dataset.state, 'partial');
  assert.equal(reload.disabled, false);
  reload.onclick();
  feed[2].resolve(response({chart:{status:'succeeded', keywords:[]}}));
  feed[3].resolve(response({country:{videos:[], pageInfo:{total:0}}}));
  await settle();
  assert.equal(status.dataset.state, 'empty');
  assert.equal(reload.disabled, false);
});
