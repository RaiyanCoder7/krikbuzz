import { Router } from 'express';
import { getBallsSince } from './balls';
import { requireAuth, requireRole } from './auth';
import { pool } from './db';

export const matchesRouter = Router();

matchesRouter.get('/', async (_req, res, next) => {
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

matchesRouter.get('/:id/balls', async (req, res, next) => {
  try {
    const raw = req.query.since ?? '0';
    const since = Number(raw);
    if (!Number.isInteger(since) || since < 0)
      return res.status(400).json({ error: 'since must be a non-negative integer' });
    const exists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [req.params.id]);
    if (!exists.rowCount) return res.status(404).json({ error: 'Match not found' });
    res.json({ balls: await getBallsSince(req.params.id, since) });
  } catch (e) {
    next(e);
  }
});

// Role check is live from Day 1; the real behaviour (drive the simulator) lands on Day 2.
matchesRouter.post('/:id/simulate', requireAuth, requireRole('admin'), (_req, res) => {
  res.status(501).json({ error: 'Not implemented yet' });
});
