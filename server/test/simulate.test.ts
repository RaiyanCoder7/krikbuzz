import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedAdmin } from '../src/auth';
import { createApp } from '../src/app';
import { pool } from '../src/db';
import { migrate } from '../src/migrate';
import { Simulator } from '../src/simulator';

const haveDb = !!process.env.DATABASE_URL;
const haveAdmin = !!process.env.ADMIN_EMAIL && !!process.env.ADMIN_PASSWORD;

describe.skipIf(!haveDb || !haveAdmin)('POST /api/matches/:id/simulate (admin)', () => {
  const matchId = `sim_${Date.now()}`;
  const sim = new Simulator(matchId, () => {}, { intervalMs: 1000, oversPerInnings: 5 });
  const app = createApp({ simulate: () => sim.step() });
  let adminToken = '';

  beforeAll(async () => {
    await migrate();
    await seedAdmin();
    await pool.query("INSERT INTO matches (id, team_a, team_b) VALUES ($1, 'X', 'Y')", [matchId]);
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
    adminToken = res.body.token;
  });
  afterAll(async () => {
    await pool.end();
  });

  it('lets an admin generate balls with consecutive seq numbers', async () => {
    const res = await request(app)
      .post(`/api/matches/${matchId}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ balls: 3 });
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3]);
    const list = await request(app).get(`/api/matches/${matchId}/balls?since=1`);
    expect(list.body.balls.map((b: { seq: number }) => b.seq)).toEqual([2, 3]);
  });

  it('validates the request', async () => {
    const res = await request(app)
      .post(`/api/matches/${matchId}/simulate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ balls: 99 });
    expect(res.status).toBe(400);
    const missing = await request(app)
      .post('/api/matches/no_such_match/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({});
    expect(missing.status).toBe(404);
  });
});
