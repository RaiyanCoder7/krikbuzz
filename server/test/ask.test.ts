import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { appendBall } from '../src/balls';
import { pool } from '../src/db';
import { migrate } from '../src/migrate';
import type { NewBall } from '../src/types';

const base: NewBall = {
  innings: 1, over: 0, ballInOver: 0, batter: 'Arjun Mehta', bowler: 'Jack Harrison', runsBat: 0, extras: 0,
  extraType: null, isLegal: true, wicket: false, wicketKind: null, dismissed: null,
};

describe.skipIf(!process.env.DATABASE_URL)('POST /api/matches/:id/ask (database)', () => {
  const app = createApp();
  const matchId = `ask_${Date.now()}`;
  const ask = async (question: string) => {
    const res = await request(app).post(`/api/matches/${matchId}/ask`).send({ question });
    expect(res.status).toBe(200);
    return res.body.answer as string;
  };

  beforeAll(async () => {
    await migrate();
    await pool.query("INSERT INTO matches (id, team_a, team_b) VALUES ($1, 'Xland', 'Yland')", [matchId]);
    // Arjun: 4, 6, 1 = 11 runs. Kabir: 2, wide, then dismissed. Vikram: 0, 3.
    const balls: Partial<NewBall>[] = [
      { runsBat: 4 }, { runsBat: 6 }, { runsBat: 1 },
      { batter: 'Kabir Rao', runsBat: 2 },
      { batter: 'Kabir Rao', extras: 1, extraType: 'wide', isLegal: false },
      { batter: 'Kabir Rao', wicket: true, wicketKind: 'bowled', dismissed: 'Kabir Rao' },
      { batter: 'Vikram Nair', bowler: 'Liam Cooper', runsBat: 0 },
      { batter: 'Vikram Nair', bowler: 'Liam Cooper', runsBat: 3 },
    ];
    for (const [i, b] of balls.entries()) await appendBall(matchId, { ...base, ballInOver: i, ...b });
  }, 60_000);
  afterAll(async () => {
    await pool.end();
  });

  it('answers the top scorer from stored data', async () => {
    const a = await ask('Who is the top scorer?');
    expect(a).toContain('Arjun Mehta');
    expect(a).toContain('11 runs');
  });

  it('answers wickets, score and a named player', async () => {
    expect(await ask('who has taken the most wickets?')).toContain('Jack Harrison has the most wickets with 1');
    const score = await ask("What's the score?");
    expect(score).toContain('Xland are 17/1 after 1.1 overs');
    expect(await ask('How many runs has Kabir Rao scored?')).toContain('2 runs off 2 balls');
  });

  it('refuses what the data cannot answer', async () => {
    for (const q of ['Who will win?', "What is Virat Kohli's career average?", 'How many runs has Kohli scored?']) {
      const a = await ask(q);
      expect(a).toMatch(/cannot|outside|no player|only report/i);
      expect(/\d/.test(a.split('I can tell you')[0])).toBe(false);
    }
  });

  it('validates input and unknown matches', async () => {
    expect((await request(app).post(`/api/matches/${matchId}/ask`).send({})).status).toBe(400);
    expect((await request(app).post('/api/matches/nope_nope/ask').send({ question: 'score?' })).status).toBe(404);
  });
});
