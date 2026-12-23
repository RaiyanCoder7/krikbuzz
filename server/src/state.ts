import { Router } from 'express';
import { mapBall } from './balls';
import { config } from './config';
import { pool } from './db';
import { computeScore } from './scoring';

export function createStateRouter(): Router {
  const router = Router();

  // Scoreboard for the current innings plus which over fans can still predict.
  router.get('/:id/state', async (req, res, next) => {
    try {
      const m = await pool.query('SELECT current_innings, last_seq FROM matches WHERE id = $1', [req.params.id]);
      if (!m.rowCount) return res.status(404).json({ error: 'Match not found' });
      const innings: number = m.rows[0].current_innings;
      const r = await pool.query('SELECT * FROM balls WHERE match_id = $1 AND innings = $2 ORDER BY seq', [
        req.params.id, innings,
      ]);
      const balls = r.rows.map(mapBall);
      const maxOver = balls.reduce((mx, b) => Math.max(mx, b.over), -1);
      res.json({
        matchId: req.params.id,
        innings,
        lastSeq: m.rows[0].last_seq,
        score: computeScore(balls),
        nextOpenOver: maxOver + 1 < config.oversPerInnings ? maxOver + 1 : null,
      });
    } catch (e) {
      next(e);
    }
  });

  return router;
}
