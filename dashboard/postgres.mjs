import pg from 'pg';
import { rootCertificates } from 'node:tls';

const pools = new Map();

export function dashboardDatabase(url) {
  if (!url) throw Object.assign(new Error('Dashboard database is not configured'), { code: 'rankings_unavailable' });
  if (!pools.has(url)) {
    const connection = new URL(url);
    const ca = process.env.EVERYCOLL_DATABASE_CA;
    let ssl;
    if (ca && !connection.searchParams.has('sslrootcert')) {
      connection.searchParams.delete('sslmode');
      ssl = {ca:[...rootCertificates, ca], rejectUnauthorized:true};
    }
    pools.set(url, new pg.Pool({
      connectionString: connection.href, ssl, max: 4, connectionTimeoutMillis: 30000, idleTimeoutMillis: 30000,
      query_timeout: 45000, application_name: 'everycoll-dashboard',
    }));
  }
  return pools.get(url);
}
