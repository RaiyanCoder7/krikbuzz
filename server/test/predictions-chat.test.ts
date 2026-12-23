import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { appendBall } from '../src/balls';
import { pool } from '../src/db';
import { migrate } from '../src/migrate';
import { scoreCompletedOvers } from '../src/predictions';
import type { NewBall } from '../src/types';

const BALL: NewBall = {
  innings: 1, over: 0, ballInOver: 0, batter: 'A', bowler: 'B', runsBat: 1, extras: 0,
  extraType: null, isLegal: true, wicket: false, wicketKind: null, dismissed: null,
};

describe.skipIf(!process.env.DATABASE_URL)('predictions, leaderboard and chat (database)', () => {
  const app = createApp();
  const matchId = `pc_${Date.now()}`;
  const stamp = Date.now();
  const tokens: Record<string, string> = {};

  const signup = async (key: string) => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email: `${key}_${stamp}@example.com`, password: 'password123', name: key });
    expect(res.status).toBe(201);
    tokens[key] = res.body.token;
  };
  const predict = (key: string, body: object) =>
    request(app).post(`/api/matches/${matchId}/predictions`).set('Authorization', `Bearer ${tokens[key]}`).send(body);
  const chat = (key: string, text: string) =>
    request(app).post(`/api/matches/${matchId}/chat`).set('Authorization', `Bearer ${tokens[key]}`).send({ text });

  beforeAll(async () => {
    await migrate();
    await pool.query("INSERT INTO matches (id, team_a, team_b) VALUES ($1, 'X', 'Y')", [matchId]);
    for (const k of ['alice', 'bob', 'carol', 'spammer', 'rude']) await signup(k);
  }, 60_000);
  afterAll(async () => {
    await pool.end();
  });

  it('requires a login and a valid body', async () => {
    const noAuth = await request(app).post(`/api/matches/${matchId}/predictions`).send({ innings: 1, over: 0, bucket: '0-5' });
    expect(noAuth.status).toBe(401);
    expect((await predict('alice', { innings: 1, over: 0, bucket: '7-9' })).status).toBe(400);
    expect((await predict('alice', { innings: 1, bucket: '0-5' })).status).toBe(400);
  });

  it('accepts one prediction per fan per over and rejects a second (409)', async () => {
    expect((await predict('alice', { innings: 1, over: 0, bucket: '6-10' })).status).toBe(201);
    expect((await predict('carol', { innings: 1, over: 0, bucket: '0-5' })).status).toBe(201);
    const again = await predict('alice', { innings: 1, over: 0, bucket: '11+' });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('already_predicted');
  });

  it('locks an over once its first ball is stored, but later overs stay open', async () => {
    await appendBall(matchId, BALL); // over 0 starts
    const late = await predict('bob', { innings: 1, over: 0, bucket: '6-10' });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe('over_locked');
    expect((await predict('bob', { innings: 1, over: 1, bucket: '0-5' })).status).toBe(201);
  });

  it('scores after the over ends: 10 exact, 3 neighbour, only finished overs', async () => {
    expect(await scoreCompletedOvers(matchId)).toBe(0); // over 0 has only 1 legal ball so far
    for (let i = 1; i < 6; i++) await appendBall(matchId, { ...BALL, ballInOver: i }); // 6 runs in total -> '6-10'
    expect(await scoreCompletedOvers(matchId)).toBe(2); // alice + carol; bob's over 1 not finished
    expect(await scoreCompletedOvers(matchId)).toBe(0); // idempotent

    const lb = await request(app).get(`/api/matches/${matchId}/leaderboard`);
    expect(lb.status).toBe(200);
    expect(lb.body.leaderboard.map((e: { name: string; points: number; rank: number }) => [e.rank, e.name, e.points])).toEqual([
      [1, 'alice', 10],
      [2, 'carol', 3],
    ]);
  });

  it('exposes the match state with the next open over', async () => {
    const res = await request(app).get(`/api/matches/${matchId}/state`);
    expect(res.status).toBe(200);
    expect(res.body.score).toMatchObject({ runs: 6, overs: '1.0', wickets: 0 });
    expect(res.body.nextOpenOver).toBe(1);
  });

  it('stores chat, then rate limits the 6th message in 10s with 429', async () => {
    for (let i = 0; i < 5; i++) expect((await chat('spammer', `message ${i}`)).status).toBe(201);
    const sixth = await chat('spammer', 'message 5');
    expect(sixth.status).toBe(429);
    expect(sixth.headers['retry-after']).toBeTruthy();
    const history = await request(app).get(`/api/matches/${matchId}/chat`);
    expect(history.body.messages.length).toBe(5);
  });

  it('blocks abusive chat with 422 and does not store it', async () => {
    const res = await chat('rude', 'you are a bastard');
    expect(res.status).toBe(422);
    const history = await request(app).get(`/api/matches/${matchId}/chat`);
    expect(history.body.messages.some((m: { text: string }) => m.text.includes('bastard'))).toBe(false);
  });
});
