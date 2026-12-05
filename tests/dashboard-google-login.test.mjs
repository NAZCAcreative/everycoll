import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { createAccounts } from '../dashboard/accounts.mjs';

const origin = 'https://everycoll.test';
const issuer = 'https://accounts.google.com';
const authorizeUrl = issuer+'/o/oauth2/v2/auth';
const tokenUrl = 'https://oauth2.googleapis.com/token';
const keysUrl = 'https://www.googleapis.com/oauth2/v3/certs';
const clientId = 'test-client-id';
const clientSecret = 'test-client-secret';
const subject = '123456789012345678901';
const owner = {id:'a1234567-0000-4000-8000-012345678901', username:'구글_12345678'};
const callbackPath = '/api/account/google/callback';
const returnTo = '/studio?country=US&view=keywords#preview';
const {privateKey, publicKey} = generateKeyPairSync('rsa', {modulusLength:2048});
const jwk = {...publicKey.export({format:'jwk'}), kid:'test-key', alg:'RS256', use:'sig'};
const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');

function provider() {
  const state = {requests:[], claims:{}, authorization:null};
  async function fetchImpl(input, init) {
    const url = new URL(input).href;
    if (url === keysUrl) return Response.json({keys:[jwk]});
    if (url !== tokenUrl) throw new Error('Unexpected provider endpoint '+url);
    const params = new URLSearchParams(init.body);
    state.requests.push(params);
    const now = Math.floor(Date.now()/1000);
    const claims = {iss:issuer, aud:clientId, sub:subject, iat:now, exp:now+300,
      nonce:state.authorization.get('nonce'), ...state.claims};
    const payload = encode({alg:'RS256',kid:jwk.kid})+'.'+encode(claims);
    const signature = sign('RSA-SHA256',Buffer.from(payload),privateKey);
    if (state.badSignature) signature[0] ^= 1;
    return Response.json({access_token:'test-access-token', token_type:'Bearer', id_token:payload+'.'+signature.toString('base64url')});
  }
  return {state, fetchImpl};
}

function fixture({now = Date.now, secret = clientSecret, hosted = false} = {}) {
  const {state, fetchImpl} = provider();
  const sessions = new Map();
  const logins = [];
  async function storage(action, token, fields) {
    if (action === 'session') return sessions.get(token) || {error:'signed_out'};
    if (action !== 'google_login') throw new Error('Unexpected account action '+action);
    logins.push(fields);
    sessions.set(token, {...owner,briefingHandle:fields.briefingHandle});
    return owner;
  }
  const accounts = createAccounts({publicOrigin:origin,storage,now,hosted,google:{clientId,clientSecret:secret,fetch:fetchImpl}});
  async function request(path, cookie) {
    const url = new URL(path, origin);
    const req = {url:url.pathname+url.search, method:'GET', headers:{host:url.host,cookie}, socket:{encrypted:true}};
    const result = {cookies:[]};
    const res = {
      writeHead(status, headers) {
        result.status = status;
        for (const [key, value] of Object.entries(headers)) {
          if (key.toLowerCase() === 'set-cookie') result.cookies = [value].flat();
          if (key.toLowerCase() === 'location') result.location = new URL(value,origin);
        }
      },
      end(body) { if (body && !result.location) result.data = JSON.parse(body); }
    };
    await accounts.handle(req,res,url);
    return result;
  }
  async function start(target = returnTo) {
    const result = await request('/api/account/google/start?' + new URLSearchParams({returnTo:target}));
    assert.ok([302,303].includes(result.status));
    assert.equal(result.location.origin+result.location.pathname,authorizeUrl);
    state.authorization = result.location.searchParams;
    assert.equal(result.cookies.length,1);
    const cookie = result.cookies[0].split(';')[0];
    return {cookie, params:state.authorization, cookieHeader:result.cookies[0]};
  }
  function callback(flow, params = {}, cookie = flow.cookie) {
    const query = new URLSearchParams({code:'test-authorization-code',state:flow.params.get('state'),...params});
    if (query.has('error')) query.delete('code');
    return request(callbackPath+'?'+query,cookie);
  }
  return {request,start,callback,state,sessions,logins};
}

test('Google sign-in completes the code flow and opens the original dashboard with an account session', async () => {
  const app = fixture();
  assert.deepEqual((await app.request('/api/account/session')).data,{user:null,googleSignIn:true});
  const flow = await app.start();
  const {params} = flow;
  assert.equal(params.get('client_id'),clientId);
  assert.equal(params.get('response_type'),'code');
  assert.equal(params.get('redirect_uri'),origin+callbackPath);
  assert.deepEqual(params.get('scope').split(' ').sort(),['email','openid','profile']);
  assert.ok(params.get('state'));
  assert.ok(params.get('nonce'));
  assert.equal(params.get('code_challenge_method'),'S256');
  for (const attr of ['HttpOnly','Secure','SameSite=Lax']) assert.ok(flow.cookieHeader.includes(attr));

  const response = await app.callback(flow);
  assert.equal(response.location.href,origin+returnTo);
  assert.equal(app.state.requests.length,1);
  const tokenRequest = app.state.requests[0];
  assert.equal(tokenRequest.get('client_id'),clientId);
  assert.equal(tokenRequest.get('client_secret'),clientSecret);
  assert.equal(tokenRequest.get('grant_type'),'authorization_code');
  assert.equal(tokenRequest.get('code'),'test-authorization-code');
  assert.equal(tokenRequest.get('redirect_uri'),origin+callbackPath);
  const challenge = createHash('sha256').update(tokenRequest.get('code_verifier')).digest('base64url');
  assert.equal(challenge,params.get('code_challenge'));
  assert.equal(app.logins.length,1);
  assert.equal(app.logins[0].subject,subject);
  assert.ok(!Object.hasOwn(app.logins[0],'admin'));
  const session = response.cookies.find(cookie => cookie.startsWith('everycoll_session='));
  assert.ok(session);
  const cleared = response.cookies.find(cookie => cookie.startsWith(flow.cookie.split('=')[0]+'='));
  assert.match(cleared,/Max-Age=0/i);
  assert.deepEqual((await app.request('/api/account/session',session.split(';')[0])).data,{user:owner,googleSignIn:true});
});

test('cancelling Google sign-in returns to the originating page and reports the dismissal', async () => {
  const app = fixture();
  const flow = await app.start();
  const {location} = await app.callback(flow,{error:'access_denied'});
  assert.equal(location.searchParams.get('googleError'),'cancelled');
  location.searchParams.delete('googleError');
  assert.equal(location.href,origin+returnTo);
  assert.equal(app.state.requests.length,0);
  assert.equal(app.logins.length,0);
});

test('Google sign-in rejects callbacks after the browser changes accounts', async () => {
  const app = fixture();
  const flow = await app.start();
  const token = Buffer.alloc(32,4).toString('base64url');
  app.sessions.set(createHash('sha256').update(token).digest('hex'),{...owner,briefingHandle:'b'.repeat(64)});
  const result = await app.callback(flow,{},flow.cookie+'; everycoll_session='+token);
  assert.equal(result.location.searchParams.get('googleError'),'account');
  assert.equal(app.logins.length,0);
  assert.ok(!result.cookies.some(cookie => cookie.startsWith('everycoll_session=')));
});

test('Google sign-in keeps an external return address off the redirect', async () => {
  const app = fixture();
  const flow = await app.start('https://other.test/briefing');
  const response = await app.callback(flow);
  assert.equal(response.location.href,origin+'/studio');
});

test('signing in from the entry page opens the member page it was guarding', async () => {
  const app = fixture();
  assert.equal((await app.callback(await app.start('/#login'))).location.href, origin+'/studio');
  const flow = await app.start('/?next=' + encodeURIComponent('/admin'));
  assert.equal((await app.callback(flow)).location.href, origin+'/admin');
  assert.equal((await app.callback(await app.start('/my'))).location.href, origin+'/my');
});

test('Google sign-in stays disabled without credentials and on an unconfigured host', async () => {
  for (const [app, url] of [[fixture({secret:''}),origin],[fixture({hosted:true}),'https://preview.test']]) {
    assert.deepEqual((await app.request(url+'/api/account/session')).data,{user:null});
    const start = await app.request(url+'/api/account/google/start');
    assert.equal(start.location.searchParams.get('googleError'),'unavailable');
    assert.equal(start.cookies.length,0);
  }
});

test('Google sign-in rejects an expired browser flow before exchanging the code', async () => {
  let now = Date.now();
  const app = fixture({now:() => now});
  const flow = await app.start();
  now += 11*60*1000;
  const result = await app.callback(flow);
  assert.equal(result.location.searchParams.get('googleError'),'failed');
  assert.equal(app.state.requests.length,0);
  assert.equal(app.logins.length,0);
});

test('Google sign-in requires the original browser flow and the validated Google identity', async t => {
  for (const variant of ['state','cookie','nonce','audience','issuer','expiry','signature']) {
    await t.test(variant,async () => {
      const app = fixture();
      const flow = await app.start();
      const query = variant === 'state' ? {state:'different-state'} : {};
      const cookie = variant === 'cookie' ? flow.cookie.split('=')[0]+'=different-cookie' : flow.cookie;
      if (variant === 'nonce') app.state.claims.nonce = 'different-nonce';
      if (variant === 'audience') app.state.claims.aud = 'another-client-id';
      if (variant === 'issuer') app.state.claims.iss = 'https://other.test';
      if (variant === 'expiry') app.state.claims.exp = Math.floor(Date.now()/1000)-300;
      if (variant === 'signature') app.state.badSignature = true;
      const response = await app.callback(flow,query,cookie);
      assert.equal(response.location.origin,origin);
      assert.equal(response.location.searchParams.get('googleError'),'failed');
      assert.equal(app.logins.length,0);
      assert.ok(!response.cookies.some(value => value.startsWith('everycoll_session=')));
    });
  }
});

test('only a Google-verified address on the administrator list signs in as an administrator', async () => {
  for (const [claims, expected] of [[{email:'Owner@Example.test',email_verified:true},true],
    [{email:'owner@example.test',email_verified:false},false], [{email:'other@example.test',email_verified:true},false], [{},false]]) {
    const {state, fetchImpl} = provider();
    const logins = [];
    const accounts = createAccounts({publicOrigin:origin, adminEmails:' owner@example.test, second@example.test ',
      google:{clientId,clientSecret,fetch:fetchImpl}, storage:async (action, token, fields) => { logins.push(fields); return owner; }});
    const call = async (path, cookie) => {
      const url = new URL(path, origin), result = {};
      await accounts.handle({url:url.pathname+url.search, method:'GET', headers:{host:url.host,cookie}, socket:{encrypted:true}},
        {writeHead(status, headers) { Object.assign(result, {location:new URL(headers.Location,origin), cookies:[headers['Set-Cookie']].flat()}); }, end() {}}, url);
      return result;
    };
    const started = await call('/api/account/google/start');
    state.authorization = started.location.searchParams;
    state.claims = claims;
    await call(callbackPath+'?'+new URLSearchParams({code:'code',state:state.authorization.get('state')}), started.cookies[0].split(';')[0]);
    assert.equal(logins.length, 1);
    assert.equal(logins[0].admin, expected);
    assert.ok(!JSON.stringify(logins[0]).includes('example.test'));
  }
});

test('a blocked member returns to the entry page with the reason', async () => {
  const {state, fetchImpl} = provider();
  const accounts = createAccounts({publicOrigin:origin, google:{clientId,clientSecret,fetch:fetchImpl},
    storage:async () => ({error:'blocked'})});
  const call = async (path, cookie) => {
    const url = new URL(path, origin), result = {};
    await accounts.handle({url:url.pathname+url.search, method:'GET', headers:{host:url.host,cookie}, socket:{encrypted:true}},
      {writeHead(status, headers) { Object.assign(result, {location:new URL(headers.Location,origin), cookies:[headers['Set-Cookie']].flat()}); }, end() {}}, url);
    return result;
  };
  const started = await call('/api/account/google/start');
  state.authorization = started.location.searchParams;
  const done = await call(callbackPath+'?'+new URLSearchParams({code:'code',state:state.authorization.get('state')}), started.cookies[0].split(';')[0]);
  assert.equal(done.location.searchParams.get('googleError'), 'blocked');
  assert.ok(!done.cookies.some(cookie => cookie?.startsWith('everycoll_session=')));
});