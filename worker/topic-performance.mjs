function count(value) {
  return (typeof value === 'string' && /^\d+$/.test(value)) || (Number.isSafeInteger(value) && value >= 0)
    ? BigInt(value) : null;
}

// Preserve source order for ties and place unavailable counters last.
export function compareViews(left, right) {
  const a = count(left), b = count(right);
  if (a === b) return 0;
  return b === null || (a !== null && a > b) ? -1 : 1;
}

export function viewGrowth(current, previous, observedAt) {
  if (!previous) return null;
  const a = count(previous.views), b = count(current.views);
  const end = Date.parse(current.observedAt ?? observedAt), start = Date.parse(previous.observedAt);
  const interval = end - start;
  const seoulDay = time => Math.floor((time + 9 * 3600000) / 86400000);
  if (a === null || b === null || !Number.isFinite(interval) || seoulDay(end) - seoulDay(start) !== 1 ||
    interval < 12 * 3600000 || interval > 36 * 3600000) return null;
  const delta = b - a;
  const perDay = delta > 0n ? String((delta * 86400000n + BigInt(Math.floor(interval / 2))) / BigInt(interval)) : null;
  return {from:previous.observedAt,to:new Date(end).toISOString(),increase:String(delta),perDay};
}
