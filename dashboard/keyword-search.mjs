import { getLiveKey } from './live-credentials.mjs';
import { createKeywordSearchReader as reader } from '../worker/youtube-query.mjs';

export function createKeywordSearchReader({ readKey = getLiveKey, ...options } = {}) {
  return reader({ readKey, ...options });
}
