import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';

const app = createApp();

describe('GET /api/health', () => {
  it('returns ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('input validation (no database needed)', () => {
  it('rejects bad signup bodies with 400', async () => {
    const res = await request(app).post('/api/auth/signup').send({ email: 'nope', password: 'x', name: '' });
    expect(res.status).toBe(400);
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await request(app).post('/api/auth/login').set('content-type', 'application/json').send('{bad');
    expect(res.status).toBe(400);
  });

  it('rejects admin routes without a token with 401', async () => {
    const res = await request(app).post('/api/matches/demo/simulate');
    expect(res.status).toBe(401);
  });
});

// These need a real Postgres: DATABASE_URL=... npm test
describe.skipIf(!process.env.DATABASE_URL)('auth and roles (database)', () => {
  const email = `fan_${Date.now()}@example.com`;
  let token = '';

  beforeAll(async () => {
    const { migrate } = await import('../src/migrate');
    await migrate();
  });
  afterAll(async () => {
    const { pool } = await import('../src/db');
    await pool.end();
  });

  it('signs up and returns a token and a fan user', async () => {
    const res = await request(app).post('/api/auth/signup').send({ email, password: 'password123', name: 'Test Fan' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('fan');
    expect(res.body.token).toBeTruthy();
    token = res.body.token;
  });

  it('ignores a role sent in the signup body', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email: `sneaky_${Date.now()}@example.com`, password: 'password123', name: 'Sneaky', role: 'admin' });
    expect(res.body.user.role).toBe('fan');
  });

  it('rejects a duplicate email with 409', async () => {
    const res = await request(app).post('/api/auth/signup').send({ email, password: 'password123', name: 'Again' });
    expect(res.status).toBe(409);
  });

  it('logs in, and rejects a wrong password with 401', async () => {
    const ok = await request(app).post('/api/auth/login').send({ email, password: 'password123' });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();
    const bad = await request(app).post('/api/auth/login').send({ email, password: 'wrong-password' });
    expect(bad.status).toBe(401);
  });

  it('forbids a fan from the admin-only simulate endpoint (403)', async () => {
    const res = await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(403);
  });

  it('lists matches and returns balls since a seq', async () => {
    const list = await request(app).get('/api/matches');
    expect(list.body.matches.some((m: { id: string }) => m.id === 'demo')).toBe(true);
    const balls = await request(app).get('/api/matches/demo/balls?since=0');
    expect(balls.status).toBe(200);
    expect(Array.isArray(balls.body.balls)).toBe(true);
    const bad = await request(app).get('/api/matches/demo/balls?since=abc');
    expect(bad.status).toBe(400);
  });
});
