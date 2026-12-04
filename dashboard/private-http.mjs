export function requestError(code) { return Object.assign(new Error(code), { code }); }

export async function readInput(req, limit = 4096) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw requestError('invalid_request');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw requestError('too_large');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw requestError('invalid_request'); }
}

export function sameOrigin(req, expected) {
  let origin;
  try { origin = new URL(req.headers.origin); } catch { return false; }
  return ['http:', 'https:'].includes(origin.protocol) && req.headers['sec-fetch-site'] !== 'cross-site' &&
    (expected ? origin.origin === expected : origin.host === req.headers.host);
}

export function clientAddress(req, hosted) {
  return (hosted && req.headers['x-vercel-forwarded-for']?.split(',')[0].trim()) || req.socket?.remoteAddress || 'local';
}

export function respond(res, status, data, headers = {}) {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',...headers});
  res.end(JSON.stringify(data));
}
