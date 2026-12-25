import { Router } from 'express';
import { getBallsSince } from './balls';
import { requireAuth, requireRole } from './auth';
import { pool } from './db';
import type { Ball } from './types';

export interface MatchesDeps {
  /** Generate and publish exactly one delivery for the match. Wired in index.ts. */
  simulate?: (matchId: string) => Promise<Ball>;
}

export function createMatchesRouter(deps: MatchesDeps = {}): Router {
  const router = Router();

  router.get('/', async (_req, res, next) => {
    try {
      const r = await pool.query(
        'SELECT id, team_a, team_b, status, current_innings, last_seq FROM matches ORDER BY created_at',
      );
      res.json({
        matches: r.rows.map((m) => ({
          id: m.id,
          teamA: m.team_a,
          teamB: m.team_b,
          status: m.status,
          currentInnings: m.current_innings,
          lastSeq: m.last_seq,
        })),
      });
    } catch (e) {
      next(e);
    }
  });

  router.get('/:id/balls', async (req, res, next) => {
    try {
      const since = Number(req.query.since ?? '0');
      if (!Number.isInteger(since) || since < 0)
        return res.status(400).json({ error: 'since must be a non-negative integer' });
      const exists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [req.params.id]);
      if (!exists.rowCount) return res.status(404).json({ error: 'Match not found' });
      res.json({ balls: await getBallsSince(req.params.id, since) });
    } catch (e) {
      next(e);
    }
  });

  // Admin only. Forces extra deliveries now (body: { "balls": 1..12 }, default 1) in addition to
  // the automatic loop. The same path as the timer, so seq order and fan-out are identical.
  router.post('/:id/simulate', requireAuth, requireRole('admin'), async (req, res, next) => {
    try {
      const n = req.body?.balls === undefined ? 1 : Number(req.body.balls);
      if (!Number.isInteger(n) || n < 1 || n > 12) return res.status(400).json({ error: 'balls must be 1-12' });
      const exists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [req.params.id]);
      if (!exists.rowCount) return res.status(404).json({ error: 'Match not found' });
      if (!deps.simulate) return res.status(501).json({ error: 'Simulator not available' });
      const balls: Ball[] = [];
      for (let i = 0; i < n; i++) balls.push(await deps.simulate(req.params.id));
      res.json({ balls });
    } catch (e) {
      if ((e as Error).name === 'NotLeader')
        return res.status(409).json({ error: 'not_leader', message: 'Another server instance is driving this match right now' });
      next(e);
    }
  });

  return router;
}
