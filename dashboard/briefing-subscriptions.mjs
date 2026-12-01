import { createHash, randomBytes } from 'node:crypto';
import { privateStore } from './private-store.mjs';
import { clientAddress, readInput, respond, sameOrigin } from './private-http.mjs';
import { catalog } from './chart.mjs';
import { parseArchiveDate } from './archive-date.mjs';
import { categoryEvidenceVersion } from '../worker/regional-topics.mjs';
import { sampleVersion } from '../worker/topic-sample.mjs';
import { travelContentVersion } from '../worker/travel-relevance.mjs';

const countries = new Set(catalog.countries.map(c => c.code));
const topics = new Set(catalog.videoTopics.map(t => t.id));
const cookieName = 'everycoll_briefing';
const options = { countries:catalog.countries.map(({code,name}) => ({code,name})), topics:catalog.videoTopics };

function failure(code) { return Object.assign(new Error(code),{code}); }

export async function briefingStorage(action,handle,settings) {
  return privateStore('briefing',action,handle,settings);
}

export function validateSignup(data, create) {
  if (!data || !countries.has(data.country)) throw failure('country');
  if (!Array.isArray(data.topics) || !data.topics.length || data.topics.length > topics.size ||
      data.topics.some(id => !topics.has(id))) throw failure('topics');
  const preferences = {country:data.country,topics:[...new Set(data.topics)]};
  if (data.trackedTerms !== undefined) {
    if (!Array.isArray(data.trackedTerms) || data.trackedTerms.some(term => typeof term !== 'string' ||
        term.trim().length > 80 || !/[\p{L}\p{N}]/u.test(term) || /\p{Cc}/u.test(term))) throw failure('tracked_terms');
    const known = new Set();
    preferences.trackedTerms = data.trackedTerms.map(term => term.trim()).filter(term => {
      const key = term.toLowerCase();
      if (known.has(key)) return false;
      known.add(key);
      return true;
    });
  }
  if (!create) return preferences;
  const email = typeof data.email === 'string' ? data.email.trim().toLowerCase() : '';
  const [local,domain] = email.split('@');
  if (email.length > 254 || !local || local.length > 64 || !domain || !/^[^\s@<>\p{C}]+@[^\s@<>\p{C}]+$/u.test(email) ||
      !domain.includes('.') || domain.split('.').some(part => !/^[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u.test(part) || part.length > 63)) throw failure('email');
  if (data.consent !== true) throw failure('consent');
  return {...preferences,email,consent:true};
}

// Older materialized editions contain search and tag candidates. Keep private
// watch-list scores and issue dates even when a topic card needs reclassification.
function reviewedEdition(card) {
  const travelReviewed = card.topic !== 'travel' || card.sample?.contentReviewVersion === travelContentVersion;
  if (card.status !== 'succeeded' || (card.categoryEvidenceVersion === categoryEvidenceVersion && card.sample?.version===sampleVersion && travelReviewed)) return card;
  return { ...card, status: 'classification_pending', videos: [], keywords: [], videoCount: null, keywordCount: null,
    verifiedPreview:[],verifiedCount:null };
}

export function createBriefingHandler({storage=briefingStorage, readEdition,
  now=Date.now, publicOrigin=process.env.EVERYCOLL_PUBLIC_ORIGIN, readAccount, hosted=false} = {}) {
  const requests = new Map();
  const editions = new Map();
  async function edition(settings, preview = false) {
    const key = JSON.stringify([settings,preview]);
    const cached = editions.get(key);
    if (cached && now() < cached.expires) return cached.value;
    const entry = {expires:Infinity};
    const load = readEdition ? readEdition(settings,preview) : storage('preview',null,settings);
    entry.value = load.then(reviewedEdition).then(chart => {
      entry.expires = Math.min(now() + (chart.status === 'succeeded' ? 60_000 : 10_000), Date.parse(chart.validUntil) || Infinity);
      return chart;
    }).catch(error => { if (editions.get(key) === entry) editions.delete(key); throw error; });
    if (editions.size >= 240) editions.delete(editions.keys().next().value);
    editions.set(key,entry);
    return entry.value;
  }
  const expectedOrigin = publicOrigin ? new URL(publicOrigin).origin : null;
  return async (req,res,url) => {
    if (url.pathname === '/api/briefing/options') return req.method === 'GET' ? respond(res,200,options) :
      respond(res,405,{}, {Allow:'GET'});
    const method = req.method;
    if (!['GET','POST','PATCH','DELETE'].includes(method)) return respond(res,405,{}, {Allow:'GET, POST, PATCH, DELETE'});
    try {
      if (['/api/briefing/edition','/api/briefing/issues'].includes(url.pathname) && method !== 'GET')
        return respond(res,405,{}, {Allow:'GET'});
      if (url.pathname === '/api/briefing/edition') {
        const p = url.searchParams, country = p.get('country'), topic = p.get('topic');
        if (p.getAll('country').length !== 1 || !countries.has(country)) throw failure('country');
        if (p.getAll('topic').length !== 1 || !topics.has(topic)) throw failure('topics');
        const chart = await edition({country,topic,date:parseArchiveDate(p)},true);
        const ttl = Math.min(60,Math.floor((Date.parse(chart.validUntil)-now())/1000));
        const headers = hosted && chart.status === 'succeeded' && ttl > 0
          ? {'Vercel-CDN-Cache-Control':'public, s-maxage='+ttl} : {};
        return respond(res,200,{countries:options.countries,videoTopics:options.topics,chart},headers);
      }
      if (method !== 'GET') {
        if (!sameOrigin(req,expectedOrigin)) return respond(res,403,{error:'origin'});
        const at = now(), ip = clientAddress(req, hosted);
        for (const [key,entry] of requests) { if (entry.until > at) break; requests.delete(key); }
        if (!requests.has(ip)) {
          if (requests.size >= 4096) requests.delete(requests.keys().next().value);
          requests.set(ip,{until:at+60_000,count:0});
        }
        if (++requests.get(ip).count > 20) return respond(res,429,{error:'rate_limit'},{'Retry-After':'60'});
      }
      const value = (req.headers.cookie || '').split(';').map(pair => pair.trim())
        .find(pair => pair.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
      const account = readAccount ? await readAccount(req) : null;
      const actor = req.headers['x-everycoll-account'];
      if (actor !== undefined && actor !== (account?.id || 'guest'))
        return respond(res,409,{error:'different_account'});
      const known = !!account || /^[A-Za-z0-9_-]{43}$/.test(value || '');
      const secure = hosted || req.socket.encrypted || expectedOrigin?.startsWith('https://');
      const attributes = '; Path=/api/briefing; HttpOnly; SameSite=Strict' + (secure ? '; Secure' : '');
      if (method === 'DELETE' && !known) return respond(res,200,{cancelled:true});
      if (method === 'PATCH' && !known) return respond(res,404,{error:'missing'});
      const token = known ? value : randomBytes(32).toString('base64url');
      const handle = account?.briefingHandle ?? createHash('sha256').update(token).digest('hex');
      const headers = known ? {} : {'Set-Cookie':cookieName+'='+token+attributes+'; Max-Age=31536000'};
      if (url.pathname === '/api/briefing/issues') {
        const date = parseArchiveDate(url.searchParams);
        const history = known ? await storage('issues',handle,{date}) : {availableDates:[],issue:null};
        const issue = history.issue;
        if (!issue) return respond(res,200,history);
        const cards = await Promise.all(issue.topics.map(async original => {
          if (hosted) {
            const updated = await edition({country:issue.country,topic:original.topic,date:issue.archiveDate});
            if (updated.archiveDate === issue.archiveDate && Date.parse(updated.scheduledFor) === Date.parse(issue.scheduledFor))
              return updated;
            return {code:issue.country,topic:original.topic,archiveDate:issue.archiveDate,status:'missing',videos:[],keywords:[]};
          }
          const card = reviewedEdition(original);
          if (!readEdition || card.status !== 'classification_pending') return card;
          const updated = await edition({country:issue.country,topic:card.topic,date:issue.archiveDate}).catch(() => null);
          const sameSlot = updated && Date.parse(updated.scheduledFor) === Date.parse(issue.scheduledFor);
          return sameSlot && updated.code === issue.country && updated.topic === card.topic && updated.archiveDate === issue.archiveDate &&
            updated.status === 'succeeded' ? updated : card;
        }));
        return respond(res,200,{...history,issue:{...issue,topics:cards}});
      }
      if (method === 'GET') {
        const saved = known ? await storage('read',handle,{}) : {};
        return respond(res,200,{subscription:saved?.country ? saved : null},headers);
      }
      if (method === 'DELETE') {
        await storage('cancel',handle,{});
        return respond(res,200,{cancelled:true},account ? {} : {'Set-Cookie':cookieName+'='+attributes+'; Max-Age=0'});
      }
      const create = method === 'POST';
      const settings = validateSignup(await readInput(req),create);
      const result = await storage(create ? 'create' : 'update',handle,settings);
      if (result?.missing) return respond(res,404,{error:'missing'});
      return respond(res,create ? 202 : 200,{accepted:true},headers);
    } catch (error) {
      const status = {country:400,topics:400,email:400,consent:400,tracked_terms:400,invalid_date:400,invalid_request:400,too_large:413}[error.code];
      return respond(res,status || 503,{error:status ? error.code : 'unavailable'});
    }
  };
}
