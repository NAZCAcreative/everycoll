import { createHmac, timingSafeEqual } from 'node:crypto';
import * as oidc from 'openid-client';

const callbackPath = '/api/account/google/callback';
const lifetime = 600;
const googleServer = {
  issuer: 'https://accounts.google.com',
  authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
  token_endpoint: 'https://oauth2.googleapis.com/token',
  jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs',
};

function returnPage(value) {
  if (!value?.startsWith('/') || value.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(value) || Buffer.byteLength(value) > 1200) return '/studio';
  const url = new URL(value, 'https://everycoll.invalid');
  if (!['/', '/studio', '/studio/', '/briefing', '/briefing/', '/briefing.html', '/index.html', '/admin', '/admin/', '/my', '/my/'].includes(url.pathname)) return '/studio';
  // A sign-in that started from the entry page opens the page it was guarding.
  if (url.pathname === '/') return returnPage(url.searchParams.get('next'));
  if (url.searchParams.has('googleError')) url.searchParams.delete('googleError');
  if (url.hash === '#login') url.hash = '';
  const path = url.pathname + url.search + url.hash;
  return path.length <= 1200 ? path : '/studio';
}

function redirect(res, location, cookies = []) {
  res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
    ...(cookies.length && { 'Set-Cookie': cookies }) });
  res.end();
}

function failure(res, path, reason, clear) {
  const url = new URL(path, 'https://everycoll.invalid');
  url.searchParams.set('googleError', reason);
  redirect(res, url.pathname + url.search + url.hash, clear ? [clear] : []);
}

export function createGoogleLogin({ clientId = process.env.EVERYCOLL_GOOGLE_CLIENT_ID,
  clientSecret = process.env.EVERYCOLL_GOOGLE_CLIENT_SECRET, fetch: request } = {},
  { expectedOrigin, hosted, now }) {
  const config = clientId && clientSecret ? new oidc.Configuration(googleServer, clientId, clientSecret) : null;
  if (config) {
    config.timeout = 10;
    if (request) config[oidc.customFetch] = request;
    oidc.enableNonRepudiationChecks(config);
  }

  function origin(req) {
    if (!config) return null;
    if (expectedOrigin) {
      const url = new URL(expectedOrigin);
      if (url.host !== req.headers.host?.toLowerCase()) return null;
      if (url.protocol === 'https:') return url.origin;
      if (url.protocol !== 'http:') return null;
    }
    const host = req.headers.host || '';
    return !hosted && /^(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host) ? 'http://' + host : null;
  }

  function signature(payload) {
    return createHmac('sha256', clientSecret).update('everycoll/google-flow/v1\0').update(payload).digest('base64url');
  }

  function readFlow(req, name) {
    const cookie = (req.headers.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(name + '='));
    if (!cookie || cookie.length > 4096) return null;
    const [encoded, mac, extra] = cookie.slice(name.length + 1).split('.');
    if (extra !== undefined || !/^[\w-]{43}$/.test(mac || '') ||
        !timingSafeEqual(Buffer.from(mac), Buffer.from(signature(encoded)))) return null;
    try {
      const flow = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      return flow.expires > now() ? flow : null;
    } catch { return null; }
  }

  async function handle(req, res, url, previousToken, signIn) {
    const base = origin(req);
    const start = url.pathname === '/api/account/google/start';
    let destination = start ? returnPage(url.searchParams.get('returnTo')) : '/studio';
    if (!base) return failure(res, destination, 'unavailable');
    const secure = base.startsWith('https:');
    const name = (secure ? '__Host-' : '') + 'everycoll_google_flow';
    const attributes = '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '');
    const clear = name + '=; Max-Age=0' + attributes;
    const redirectUri = base + callbackPath;
    if (start) {
      const flow = { state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier(),
        expires: now() + lifetime * 1000, destination, previousToken, redirectUri };
      const authUrl = oidc.buildAuthorizationUrl(config, { response_type: 'code', scope: 'openid email profile',
        redirect_uri: redirectUri, state: flow.state, nonce: flow.nonce, prompt: 'select_account',
        code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier), code_challenge_method: 'S256' });
      const encoded = Buffer.from(JSON.stringify(flow)).toString('base64url');
      return redirect(res, authUrl.href, [name + '=' + encoded + '.' + signature(encoded) + '; Max-Age=' + lifetime + attributes]);
    }

    const flow = readFlow(req, name);
    if (!flow || flow.redirectUri !== redirectUri || url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== flow.state) {
      // Reasons are logged without codes, tokens or secrets so a hosted failure can be diagnosed.
      console.error('Google sign-in failed', flow ? 'state_mismatch' : 'flow_cookie_missing');
      return failure(res, '/studio', 'failed');
    }
    destination = flow.destination;
    if (previousToken !== flow.previousToken) return failure(res, destination, 'account', clear);
    if (url.searchParams.has('error')) {
      const reason = url.searchParams.get('error');
      if (reason !== 'access_denied') console.error('Google sign-in failed', /^[a-z_]{1,40}$/.test(reason) ? 'provider_' + reason : 'provider_error');
      return failure(res, destination, url.searchParams.get('error') === 'access_denied' ? 'cancelled' : 'failed', clear);
    }
    let subject, email = null;
    try {
      const tokens = await oidc.authorizationCodeGrant(config, new URL(redirectUri + url.search), {
        pkceCodeVerifier: flow.verifier, expectedState: flow.state, expectedNonce: flow.nonce, idTokenExpected: true,
      });
      const claims = tokens.claims();
      subject = claims?.sub;
      if (typeof subject !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(subject)) throw new Error('Invalid subject');
      // Only an address Google has verified can match the administrator list.
      if (claims.email_verified === true && typeof claims.email === 'string') email = claims.email.trim().toLowerCase();
    } catch (error) {
      const reason = [error.error, error.code, error.name].find(value => /^[\w-]{1,60}$/.test(value ?? ''));
      console.error('Google sign-in failed', reason ?? 'token_exchange');
      return failure(res, destination, 'failed', clear);
    }
    try {
      const sessionCookie = await signIn(subject, email);
      redirect(res, destination, [clear, sessionCookie]);
    } catch (error) {
      console.error('Google sign-in storage failed', /^[\w-]{1,60}$/.test(error.code ?? '') ? error.code : 'unavailable');
      failure(res, destination, error.code === 'blocked' ? 'blocked' : 'unavailable', clear);
    }
  }
  function rateLimited(res, url) {
    failure(res, returnPage(url.searchParams.get('returnTo')), 'rate_limit');
  }
  return { enabled: req => Boolean(origin(req)), handle, rateLimited };
}
