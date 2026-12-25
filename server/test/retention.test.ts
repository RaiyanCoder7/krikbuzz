import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendBall, getBallsSince } from '../src/balls';
import { pool } from '../src/db';
import { migrate } from '../src/migrate';
import { pruneBalls } from '../src/retention';
import type { NewBall } from '../src/types';

const BALL: NewBall = {
  innings: 1, over: 0, ballInOver: 0, batter: 'A', bowler: 'B', runsBat: 1, extras: 0,
  extraType: null, isLegal: true, wicket: false, wicketKind: null, dismissed: null,
};

describe.skipIf(!process.env.DATABASE_URL)('pruneBalls (database)', () => {
  const matchId = `ret_${Date.now()}`;
  beforeAll(async () => {
    await migrate();
    await pool.query("INSERT INTO matches (id, team_a, team_b) VALUES ($1, 'X', 'Y')", [matchId]);
    for (let i = 0; i < 6; i++) await appendBall(matchId, BALL);
  }, 60_000);
  afterAll(async () => {
    await pool.end();
  });

  it('keeps only the latest N balls and never reuses seq numbers', async () => {
    expect(await pruneBalls(matchId, 2)).toBe(4);
    expect((await getBallsSince(matchId, 0)).map((b) => b.seq)).toEqual([5, 6]);
    expect(await pruneBalls(matchId, 2)).toBe(0); // idempotent
    const next = await appendBall(matchId, BALL);
    expect(next.seq).toBe(7);
  });
});
