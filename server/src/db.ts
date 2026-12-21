import { Pool } from 'pg';
import { config } from './config';

// Pool is lazy: nothing connects until the first query, so importing this is safe in tests.
export const pool = new Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
});
