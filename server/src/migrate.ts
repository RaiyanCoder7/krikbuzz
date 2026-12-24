import fs from 'fs';
import path from 'path';
import type { Pool, PoolClient } from 'pg';
import { assertConfig } from './config';
import { pool } from './db';

// Any constant works, as long as every process that migrates uses the same one.
const LOCK_KEY = 727_001;

/**
 * Run a step inside one transaction that holds a Postgres advisory lock.
 * Two processes migrating at the same time (parallel test files, or two server instances booting
 * together) queue up on the lock. The second one then sees the migration as already applied and
 * skips it, instead of both running CREATE TABLE at once.
 * The lock is transaction-level (xact), so it is released automatically on COMMIT/ROLLBACK and
 * also works behind a transaction-pooling proxy such as Neon's pooled connection string.
 */
async function withLock(db: Pool, step: (client: PoolClient) => Promise<void>): Promise<void> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
    await step(client);
    await client.query('COMMIT');
  } catch (e) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* the connection is already gone */
    }
    throw e;
  } finally {
    client.release();
  }
}

export async function migrate(db: Pool = pool): Promise<void> {
  await withLock(db, async (client) => {
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())',
    );
  });

  const dir = path.join(__dirname, '..', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  for (const file of files) {
    await withLock(db, async (client) => {
      // Checked AFTER taking the lock, so a concurrent migrator's work is visible here.
      const done = await client.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
      if (done.rowCount) return;
      await client.query(fs.readFileSync(path.join(dir, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      console.log(`applied ${file}`);
    });
  }
}

if (require.main === module) {
  assertConfig();
  migrate()
    .then(() => pool.end())
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}