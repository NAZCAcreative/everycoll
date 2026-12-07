import { createHash, randomBytes } from 'node:crypto';
import { privateStore } from './private-store.mjs';
import { createGoogleLogin } from './google-login.mjs';
import { clientAddress, readInput, requestError, respond, sameOrigin } from './private-http.mjs';
import { catalog } from './chart.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const sessionName = 'everycoll_session';
const sessionSeconds = 30 * 86400;
const videoId = /^[A-Za-z0-9_-]{11}$/;
const status = { invalid_request:400, invalid_entry:400, too_large:413,
  signed_out:401, different_account:409, rate_limit:429, blocked:403 };

function cookieHash(req) {
  const value = (req.headers.cookie || '').split(';').map(part => part.trim())
    .find(part => part.startsWith(sessionName+'='))?.slice(sessionName.length+1);
  return /^[\w-]{43}$/.test(value || '') ? hash(value) : null;
}
function publicUser(row) { return row ? { id:row.id, username:row.username, ...(row.isAdmin === true && {admin:true}) } : null; }
function changes(data, edit = false) {
  if (!videoId.test(typeof data.videoId === 'string' ? data.videoId : '')) throw requestError('invalid_entry');
  const result = {videoId:data.videoId};
  if (!edit) return result;
  if (Object.hasOwn(data,'note')) {
    if (typeof data.note !== 'string' || data.note.includes('\0') || data.note.length > 8192) throw requestError('invalid_entry');
    result.note = data.note;
  }
  if (Object.hasOwn(data,'used')) {
    if (typeof data.used !== 'boolean') throw requestError('invalid_entry');
    result.used = data.used;
  }
  if (!Object.hasOwn(result,'note') && !Object.hasOwn(result,'used')) throw requestError('invalid_entry');
  return result;
}
const countryCodes = new Set(catalog.countries.map(country => country.code));
const topicIds = new Set(catalog.videoTopics.map(topic => topic.id));
// A member's own page shows only these choices, in the order they were picked.
function interests(data) {
  const picked = (list, known, limit) => {
    if (!Array.isArray(list) || !list.length || list.length > limit || new Set(list).size !== list.length ||
      list.some(value => !known.has(value))) throw requestError('invalid_entry');
    return list;
  };
  const terms = data.terms ?? [];
  if (!Array.isArray(terms) || terms.length > 10 || terms.some(term => typeof term !== 'string' || !term.trim() ||
    term.trim().length > 40 || !/[\p{L}\p{N}]/u.test(term) || /\p{Cc}/u.test(term))) throw requestError('invalid_entry');
  const seen = new Set();
  return {countries:picked(data.countries, countryCodes, 3), topics:picked(data.topics, topicIds, 5),
    terms:terms.map(term => term.trim()).filter(term => !seen.has(term.toLowerCase()) && seen.add(term.toLowerCase()))};
}
function importEntries(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 50) throw requestError('invalid_entry');
  return entries.map(entry => {
    if (!entry || !Number.isSafeInteger(entry.savedAt) || entry.savedAt < 0 || typeof entry.note !== 'string' ||
      typeof entry.used !== 'boolean') throw requestError('invalid_entry');
    return {...changes(entry,true), savedAt:entry.savedAt};
  });
}

// The menus whose use is counted: the main menu, each page's opening and the tabs inside the pages.
const menus = new Set(['nav-videos','nav-keywords','nav-briefing','nav-my','nav-candidates','nav-admin','nav-account','nav-subscribe',
  'open-studio','open-briefing','open-my','open-admin','studio-videos','studio-topics','studio-cases',
  'studio-keywords-recommended','studio-keywords-collected','studio-keywords-topics','brief-discovery','brief-forecast','brief-preview',
  'admin-overview','admin-collection','admin-members','admin-stats','admin-system']);

// Activity is recorded in the same store as the accounts; a caller that supplies its own
// account store and no activity store records none.
export function createAccounts({storage, activity,
  now = Date.now, publicOrigin = process.env.EVERYCOLL_PUBLIC_ORIGIN, hosted = false, google,
  adminEmails = process.env.EVERYCOLL_ADMIN_EMAILS} = {}) {
  // Google-verified addresses that administer the service, separated by commas.
  activity ??= storage ? null : (action, token, data) => privateStore('activity',action,token,data);
  storage ??= (action, token, data) => privateStore('account',action,token,data);
  const admins = new Set((adminEmails || '').split(',').map(email => email.trim().toLowerCase()).filter(Boolean));
  const members = new Map();
  const expectedOrigin = publicOrigin ? new URL(publicOrigin).origin : null;
  const googleLogin = createGoogleLogin(google, {expectedOrigin, hosted, now});
  const attempts = new Map();
  function take(key, limit) {
    const time = now();
    for (const [key, window] of attempts) {
      if (window.until > time) break;
      attempts.delete(key);
    }
    let window = attempts.get(key);
    if (!window) {
      if (attempts.size >= 10000) throw requestError('rate_limit');
      window = { count:0, until:time+600000 };
      attempts.set(key,window);
    }
    if (++window.count > limit) throw requestError('rate_limit');
  }
  async function session(req) {
    const token = cookieHash(req);
    if (!token) return null;
    const row = await storage('session',token,{});
    if (row?.error === 'signed_out') return null;
    if (!row?.id || !row.username || !row.briefingHandle) throw requestError('unavailable');
    return row;
  }
  // Every guarded page and data request checks the session, so a confirmed
  // member is reused for a minute. Signing out here ends the reuse at once.
  async function member(req) {
    const token = cookieHash(req);
    if (!token) return null;
    const known = members.get(token);
    if (known && known.until > now()) return known.row;
    members.delete(token);
    const row = await session(req);
    if (row) {
      if (members.size >= 5000) members.delete(members.keys().next().value);
      members.set(token, {row, until:now() + 60_000});
    }
    return row;
  }
  function cookie(req, token='') {
    const secure = hosted || req.socket?.encrypted || expectedOrigin?.startsWith('https://');
    return {'Set-Cookie':sessionName+'='+token+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+
      (token ? sessionSeconds : 0)+(secure ? '; Secure' : '')};
  }
  function checked(result) {
    if (!result || result.error) throw requestError(result?.error || 'unavailable');
    return result;
  }
  async function handle(req,res,url) {
    const action = url.pathname.slice('/api/account/'.length);
    // Google is the only sign-in method; password accounts are no longer served.
    const methods = {session:['GET'],logout:['POST'],
      'google/start':['GET'],'google/callback':['GET'],
      candidates:['GET','POST','PATCH','DELETE'],'candidates/import':['POST'],interests:['GET','PUT'],activity:['POST']};
    const allowed = Object.hasOwn(methods,action) && methods[action];
    if (!allowed) return respond(res,404,{error:'not_found'});
    if (!allowed.includes(req.method)) return respond(res,405,{error:'method'},{Allow:allowed.join(', ')});
    if (req.method !== 'GET' && !sameOrigin(req,expectedOrigin)) return respond(res,403,{error:'origin'});
    const oldToken = cookieHash(req);
    try {
      if (action === 'session') {
        const owner = await session(req);
        return respond(res,200,{user:publicUser(owner), ...(googleLogin.enabled(req) && {googleSignIn:true})});
      }
      if (action.startsWith('google/')) {
        take('ip/'+action+'/'+clientAddress(req, hosted), 75);
        return await googleLogin.handle(req, res, url, oldToken, async (subject, email) => {
          const token = randomBytes(32).toString('base64url');
          const owner = checked(await storage('google_login', hash(token), {
            subject, previousToken:oldToken, briefingHandle:randomBytes(32).toString('hex'),
            // Without a configured list the role stays as the database holds it.
            ...(admins.size > 0 && {admin:Boolean(email) && admins.has(email)}),
          }));
          if (oldToken) members.delete(oldToken);
          if (!owner.id || !owner.username) throw requestError('unavailable');
          // The address is kept for administrators to tell members apart; signing in does not depend on it.
          if (email && activity) await Promise.resolve().then(() => activity('email', hash(token), {email})).catch(() => {});
          return cookie(req, token)['Set-Cookie'];
        });
      }
      if (action === 'logout') {
        if (oldToken) {
          checked(await storage('logout',oldToken,{actor:req.headers['x-everycoll-account']}));
          members.delete(oldToken);
        }
        return respond(res,200,{user:null},cookie(req));
      }
      if (!oldToken) throw requestError('signed_out');
      const actor = req.headers['x-everycoll-account'];
      if (typeof actor !== 'string' || !/^[0-9a-f-]{36}$/.test(actor)) throw requestError('different_account');
      if (action === 'activity') {
        const data = await readInput(req, 1024);
        if (!data || typeof data.menu !== 'string' || !menus.has(data.menu)) throw requestError('invalid_entry');
        take('activity/'+oldToken, 600);
        if (activity) checked(await activity('click', oldToken, {menu:data.menu}));
        return respond(res,200,{ok:true});
      }
      const op = action === 'interests' ? (req.method === 'GET' ? 'interests' : 'save_interests') :
        action.endsWith('/import') ? 'import' : ({GET:'candidates',POST:'add',PATCH:'edit',DELETE:'remove'})[req.method];
      let fields = {};
      if (op === 'save_interests') {
        const data = await readInput(req);
        if (!data || typeof data !== 'object') throw requestError('invalid_entry');
        fields = {interests:interests(data)};
      } else if (op !== 'candidates' && op !== 'interests') {
        const data = await readInput(req,op === 'import' ? 256*1024 : 64*1024);
        if (!data || typeof data !== 'object') throw requestError('invalid_entry');
        fields = op === 'import' ? {entries:importEntries(data.entries)} : changes(data,op==='edit');
      }
      return respond(res,200,checked(await storage(op,oldToken,{...fields,actor})));
    } catch (error) {
      const code = Object.hasOwn(status,error.code) ? error.code : 'unavailable';
      if (code === 'rate_limit' && action.startsWith('google/')) return googleLogin.rateLimited(res,url);
      const headers = code==='rate_limit' ? {'Retry-After':'600'} : {};
      return respond(res,status[code] || 503,{error:code},headers);
    }
  }
  return {handle, session, member, token:cookieHash, forget:() => members.clear()};
}
