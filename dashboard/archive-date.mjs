export function parseArchiveDate(params, name = 'date') {
  const values = params.getAll(name);
  if (!values.length) return null;
  const [value] = values;
  const time = Date.parse(value + 'T00:00:00Z');
  if (values.length !== 1 || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')
    || !Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw Object.assign(new Error('invalid_date'), { code: 'invalid_date' });
  }
  return value;
}

// Snapshots written before the archive calendar only have observation timestamps.
export function seoulDay(timestamp) {
  const time = Date.parse(timestamp);
  return Number.isFinite(time) ? new Date(time + 9 * 3_600_000).toISOString().slice(0, 10) : null;
}
