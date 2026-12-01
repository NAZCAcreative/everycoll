import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Deliver large editions through Vercel's streaming response, respecting
// backpressure when a browser reads a 10,000-video chart.
export function sendBody(res, body) {
  const chunkSize = 64 * 1024;
  if (body == null || body.length <= chunkSize) return res.end(body);
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  function* chunks() {
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      yield bytes.subarray(offset, offset + chunkSize);
    }
  }
  return pipeline(Readable.from(chunks(), { objectMode: false }), res).catch(error => {
    if (!res.destroyed) res.destroy(error);
  });
}
