import { Pool } from 'pg';
import { config } from './config';

// Pool is lazy: nothing connects until the first query, so importing this is safe in tests.
export const pool = new Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  max: 10,
  connectionTimeoutMillis: 5000, // fail fast instead of hanging forever when the database is unreachable
  idleTimeoutMillis: 30_000,
  keepAlive: true,
});

// An idle connection can be dropped at any time (database restart, network blip, proxy timeout).
// pg reports that as an 'error' event on the pool, and an event with no listener CRASHES the process.
// Log it and carry on: the pool discards the dead connection and opens a new one on the next query.
pool.on('error', (err) => {
  console.error('[db] idle connection error (continuing):', err.message);
});
