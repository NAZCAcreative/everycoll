import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { privateStore } from './private-store.mjs';
import { createGoogleLogin } from './google-login.mjs';
import { clientAddress, readInput, requestError, respond, sameOrigin } from './private-http.mjs';

const derive = promisify(scrypt);
const hash = text => createHash('sha256').update(text).digest('hex');
const sessionName = 'everycoll_session';
const sessionSeconds = 30 * 86400;
const videoId = /^[A-Za-z0-9_-]{11}$/;
const dummyVerifier = 's1$' + randomBytes(16).toString('hex') + '$' + '0'.repeat(64);
const status = { invalid_request:400, username:400, password:400, invalid_entry:400, too_large:413,
  invalid_login:401, invalid_recovery:400, signed_out:401, different_account:409, username_taken:409, rate_limit:429 };

function cookieHash(req) {
  const value = (req.headers.cookie || '').split(';').map(part => part.trim())
    .find(part => part.startsWith(sessionName+'='))?.slice(sessionName.length+1);
  return /^[\w-]{43}$/.test(value || '') ? hash(value) : null;
}
function publicUser(row) { return row ? { id:row.id, username:row.username } : null; }
function credentials(data, create) {
  const username = typeof data.username === 'string' ? data.username.trim().normalize('NFKC').toLowerCase() : '';
  const password = typeof data.password === 'string' ? data.password.normalize('NFC') : '';
  if (!/^[a-z0-9가-힣_]{3,30}$/u.test(username)) throw requestError(create ? 'username' : 'invalid_login');
  const length = [...password].length;
  if (length < (create ? 15 : 1) || length > 128) throw requestError(create ? 'password' : 'invalid_login');
  return { username, password };
}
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
function importEntries(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 50) throw requestError('invalid_entry');
  return entries.map(entry => {
    if (!entry || !Number.isSafeInteger(entry.savedAt) || entry.savedAt < 0 || typeof entry.note !== 'string' ||
      typeof entry.used !== 'boolean') throw requestError('invalid_entry');
    return {...changes(entry,true), savedAt:entry.savedAt};
  });
}

export function createAccounts({storage = (action, token, data) => privateStore('account',action,token,data),
  now = Date.now, publicOrigin = process.env.EVERYCOLL_PUBLIC_ORIGIN, hosted = false, google} = {}) {
  const expectedOrigin = publicOrigin ? new URL(publicOrigin).origin : null;
  const googleLogin = createGoogleLogin(google, {expectedOrigin, hosted, now});
  const attempts = new Map();
  let deriving = 0;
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
  async function passwordKey(password, salt) {
    if (deriving >= 4) throw requestError('rate_limit');
    deriving++;
    try { return await derive(password,Buffer.from(salt,'hex'),32,{N:32768,r:8,p:3,maxmem:64*1024*1024}); }
    finally { deriving--; }
  }
  async function session(req) {
    const token = cookieHash(req);
    if (!token) return null;
    const row = await storage('session',token,{});
    if (row?.error === 'signed_out') return null;
    if (!row?.id || !row.username || !row.briefingHandle) throw requestError('unavailable');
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
    const methods = {session:['GET'],signup:['POST'],login:['POST'],recover:['POST'],logout:['POST'],
      'google/start':['GET'],'google/callback':['GET'],
      candidates:['GET','POST','PATCH','DELETE'],'candidates/import':['POST']};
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
        return await googleLogin.handle(req, res, url, oldToken, async subject => {
          const token = randomBytes(32).toString('base64url');
          const owner = checked(await storage('google_login', hash(token), {
            subject, previousToken:oldToken, briefingHandle:randomBytes(32).toString('hex'),
          }));
          if (!owner.id || !owner.username) throw requestError('unavailable');
          return cookie(req, token)['Set-Cookie'];
        });
      }
      if (action === 'logout') {
        if (oldToken) checked(await storage('logout',oldToken,{actor:req.headers['x-everycoll-account']}));
        return respond(res,200,{user:null},cookie(req));
      }
      if (action.startsWith('candidates')) {
        if (!oldToken) throw requestError('signed_out');
        const actor = req.headers['x-everycoll-account'];
        if (typeof actor !== 'string' || !/^[0-9a-f-]{36}$/.test(actor)) throw requestError('different_account');
        const op = action.endsWith('/import') ? 'import' : ({GET:'candidates',POST:'add',PATCH:'edit',DELETE:'remove'})[req.method];
        let fields = {};
        if (op !== 'candidates') {
          const data = await readInput(req,op === 'import' ? 256*1024 : 64*1024);
          if (!data || typeof data !== 'object') throw requestError('invalid_entry');
          fields = op === 'import' ? {entries:importEntries(data.entries)} : changes(data,op==='edit');
        }
        return respond(res,200,checked(await storage(op,oldToken,{...fields,actor})));
      }
      const ip = clientAddress(req, hosted);
      take('ip/'+action+'/'+ip,action === 'signup' ? 12 : 75);
      const data = await readInput(req);
      if (!data || typeof data !== 'object') throw requestError('invalid_request');
      const {username,password} = credentials(data,action!=='login');
      take('name/'+action+'/'+username,15);
      const token = randomBytes(32).toString('base64url');
      const fields = {username,previousToken:oldToken};
      let recoveryCode;
      if (action === 'login') {
        const stored = await storage('lookup',null,{username});
        const [,salt,digest] = (stored?.verifier || dummyVerifier).split('$');
        const actual = await passwordKey(password,salt);
        if (!timingSafeEqual(actual,Buffer.from(digest,'hex')) || !stored?.verifier) throw requestError('invalid_login');
        fields.verifier = stored.verifier;
      } else {
        if (action === 'recover') {
          const recovery = typeof data.recoveryCode === 'string' ? data.recoveryCode.replace(/[\s-]/g,'').toUpperCase() : '';
          if (!/^[0-9A-F]{32}$/.test(recovery)) throw requestError('invalid_recovery');
          fields.recoveryHash = hash('recovery/'+recovery);
        } else {
          fields.briefingHandle = randomBytes(32).toString('hex');
        }
        const salt = randomBytes(16).toString('hex');
        fields.verifier = 's1$'+salt+'$'+(await passwordKey(password,salt)).toString('hex');
        const recovery = randomBytes(16).toString('hex').toUpperCase();
        fields.newRecoveryHash = hash('recovery/'+recovery);
        recoveryCode = recovery.match(/.{4}/g).join('-');
      }
      const owner = checked(await storage(action==='signup' ? 'register' : action,hash(token),fields));
      return respond(res,action==='signup'?201:200,{user:publicUser(owner),...(recoveryCode && {recoveryCode})},cookie(req,token));
    } catch (error) {
      const code = Object.hasOwn(status,error.code) ? error.code : 'unavailable';
      if (code === 'rate_limit' && action.startsWith('google/')) return googleLogin.rateLimited(res,url);
      const headers = code==='rate_limit' ? {'Retry-After':'600'} : {};
      return respond(res,status[code] || 503,{error:code},headers);
    }
  }
  return {handle,session};
}
