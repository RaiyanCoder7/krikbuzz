import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db';
import { migrate } from '../src/migrate';
import { Simulator } from '../src/simulator';

describe.skipIf(!process.env.DATABASE_URL)('simulator lease (database)', () => {
  const matchId = `lease_${Date.now()}`;
  const make = () => new Simulator(matchId, () => {}, { intervalMs: 1000, oversPerInnings: 5 });
  const failure = (p: Promise<unknown>) => p.then(() => null, (e) => e as Error);

  beforeAll(async () => {
    await migrate();
    await pool.query("INSERT INTO matches (id, team_a, team_b) VALUES ($1, 'X', 'Y')", [matchId]);
  }, 60_000);
  afterAll(async () => {
    await pool.end();
  });

  it('lets only one instance generate balls for a match at a time', async () => {
    const a = make();
    const b = make();
    expect((await a.step()).seq).toBe(1);
    expect((await failure(b.step()))?.name).toBe('NotLeader');
    expect((await a.step()).seq).toBe(2); // the holder keeps going, numbering intact
  });

  it('lets another instance take over when the lease expires, continuing the same numbering', async () => {
    await pool.query("UPDATE matches SET sim_lease_until = now() - interval '1 second' WHERE id = $1", [matchId]);
    const b = make();
    expect((await b.step()).seq).toBe(3);
  });

  it('hands over immediately when the holder releases the lease (graceful shutdown)', async () => {
    const c = make();
    expect((await failure(c.step()))?.name).toBe('NotLeader'); // b still holds it
    const b2 = make();
    await pool.query("UPDATE matches SET sim_lease_until = now() - interval '1 second' WHERE id = $1", [matchId]);
    expect((await b2.step()).seq).toBe(4);
    await b2.release();
    expect((await c.step()).seq).toBe(5);
  });
});
