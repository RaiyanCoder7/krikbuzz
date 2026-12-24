import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { appendBall } from '../src/balls';
import { pool } from '../src/db';
import { allowedNumbers, numbersGrounded } from '../src/grounding';
import type { LlmClient } from '../src/llm';
import { migrate } from '../src/migrate';
import { computeInningsFacts, fallbackSummary, validateSummary } from '../src/summaryFacts';
import { ensureSummary } from '../src/summary';
import type { Ball, NewBall } from '../src/types';

const NB = (o: Partial<NewBall>): NewBall => ({
  innings: 1, over: 0, ballInOver: 0, batter: 'Arjun Mehta', bowler: 'Jack Harrison', runsBat: 0, extras: 0,
  extraType: null, isLegal: true, wicket: false, wicketKind: null, dismissed: null, ...o,
});

// over 0: 4, 6, 0, wicket(Arjun), 1, wide, 2 (six legal balls, 14 runs)  over 1: 1, 0
const SCRIPT = (innings: number): NewBall[] => [
  NB({ innings, runsBat: 4 }), NB({ innings, runsBat: 6 }), NB({ innings }),
  NB({ innings, wicket: true, wicketKind: 'bowled', dismissed: 'Arjun Mehta' }),
  NB({ innings, batter: 'Kabir Rao', runsBat: 1 }),
  NB({ innings, batter: 'Kabir Rao', extras: 1, extraType: 'wide', isLegal: false }),
  NB({ innings, batter: 'Kabir Rao', runsBat: 2 }),
  NB({ innings, over: 1, batter: 'Kabir Rao', bowler: 'Liam Cooper', runsBat: 1 }),
  NB({ innings, over: 1, batter: 'Kabir Rao', bowler: 'Liam Cooper' }),
];

const toBall = (b: NewBall, seq: number): Ball => ({ ...b, seq, matchId: 'm', commentary: null, createdAt: new Date().toISOString() });
const facts = () => computeInningsFacts(SCRIPT(1).map((b, i) => toBall(b, i + 1)), 1, 'India');

describe('computeInningsFacts', () => {
  it('derives every number from the balls', () => {
    const f = facts();
    expect(f).toMatchObject({ runs: 15, wickets: 1, overs: '1.2', runRate: 11.25, extras: 1, fours: 1, sixes: 1 });
    expect(f.topScorer).toEqual({ name: 'Arjun Mehta', runs: 10, fours: 1, sixes: 1 });
    expect(f.bestBowler).toEqual({ name: 'Jack Harrison', wickets: 1, runsConceded: 14 });
    expect(f.bestOver).toEqual({ over: 1, runs: 14 });
  });
});

describe('fallbackSummary', () => {
  it('has a summary and exactly 3 highlights, all grounded in the facts', () => {
    const f = facts();
    const s = fallbackSummary(f);
    expect(s.summary).toBe('India finished innings 1 on 15/1 in 1.2 overs.');
    expect(s.highlights).toHaveLength(3);
    const allowed = allowedNumbers(f);
    for (const t of [s.summary, ...s.highlights]) expect(numbersGrounded(t, allowed)).toBe(true);
  });
});

describe('validateSummary', () => {
  const f = facts();
  const good = { summary: 'India made 15/1 in 1.2 overs.', highlights: ['Arjun Mehta hit 10 runs.', 'Jack Harrison took 1 wicket.', 'Over 1 produced 14 runs.'] };
  it('accepts a faithful summary', () => {
    expect(validateSummary(good, f)).toEqual(good);
  });
  it('rejects invented numbers, foreign players, wrong shape and non-objects', () => {
    expect(validateSummary({ ...good, summary: 'India made 99/1.' }, f)).toBe(null);
    expect(validateSummary({ ...good, highlights: ['Liam Cooper took 2 wickets.', 'a', 'b'] }, f)).toBe(null);
    expect(validateSummary({ ...good, highlights: ['only one'] }, f)).toBe(null);
    expect(validateSummary(null, f)).toBe(null);
  });
});

describe.skipIf(!process.env.DATABASE_URL)('ensureSummary and the summary endpoint (database)', () => {
  const app = createApp();
  const matchId = `sum_${Date.now()}`;
  const published: object[] = [];
  const publish = (_m: string, msg: object) => published.push(msg);
  const llm = (reply: string): LlmClient => ({ available: () => true, complete: async () => reply });

  beforeAll(async () => {
    await migrate();
    await pool.query("INSERT INTO matches (id, team_a, team_b) VALUES ($1, 'Xland', 'Yland')", [matchId]);
    for (const innings of [1, 2]) for (const b of SCRIPT(innings)) await appendBall(matchId, b);
  }, 60_000);
  afterAll(async () => {
    await pool.end();
  });

  it('stores an AI summary when the model output is grounded, once', async () => {
    const good = JSON.stringify({ summary: 'Xland made 15/1 in 1.2 overs.', highlights: ['Arjun Mehta hit 10 runs.', 'Jack Harrison took 1 wicket.', 'Over 1 produced 14 runs.'] });
    expect(await ensureSummary(matchId, 1, publish, llm(good))).toBe(true);
    expect(await ensureSummary(matchId, 1, publish, llm(good))).toBe(false); // idempotent
    const res = await request(app).get(`/api/matches/${matchId}/innings/1/summary`);
    expect(res.status).toBe(200);
    expect(res.body.summary.source).toBe('ai');
    expect(res.body.summary.highlights).toHaveLength(3);
    expect(published).toHaveLength(1);
  });

  it('falls back to the template when the model invents a number', async () => {
    const bad = JSON.stringify({ summary: 'Yland made 999/1.', highlights: ['a 5', 'b 6', 'c 7'] });
    expect(await ensureSummary(matchId, 2, publish, llm(bad))).toBe(true);
    const res = await request(app).get(`/api/matches/${matchId}/innings/2/summary`);
    expect(res.body.summary.source).toBe('template');
    expect(res.body.summary.highlights).toHaveLength(3);
  });

  it('returns 404 not_ready for an innings that has not finished', async () => {
    const res = await request(app).get(`/api/matches/${matchId}/innings/9/summary`);
    expect(res.status).toBe(404);
  });
});
