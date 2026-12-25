import { Router } from 'express';
import { mapBall } from './balls';
import { config } from './config';
import { pool } from './db';
import { computeScore } from './scoring';

export function createStateRouter(): Router {
  const router = Router();

  // Scoreboard for the current innings plus which over fans can still predict.
  // ONE statement, so lastSeq and the balls come from the same snapshot. A client that applies
  // later balls on top of this (seq > lastSeq) can never double count or miss one.
  router.get('/:id/state', async (req, res, next) => {
    try {
      const r = await pool.query(
        `WITH m AS (SELECT current_innings, last_seq FROM matches WHERE id = $1)
         SELECT m.current_innings, m.last_seq, b.*
           FROM m LEFT JOIN balls b ON b.match_id = $1 AND b.innings = m.current_innings
          ORDER BY b.seq`,
        [req.params.id],
      );
      if (!r.rowCount) return res.status(404).json({ error: 'Match not found' });
      const innings: number = r.rows[0].current_innings;
      const balls = r.rows.filter((row) => row.seq !== null).map(mapBall);
      const maxOver = balls.reduce((mx, b) => Math.max(mx, b.over), -1);
      res.json({
        matchId: req.params.id,
        innings,
        lastSeq: r.rows[0].last_seq,
        score: computeScore(balls),
        oversPerInnings: config.oversPerInnings,
        nextOpenOver: maxOver + 1 < config.oversPerInnings ? maxOver + 1 : null,
      });
    } catch (e) {
      next(e);
    }
  });

  return router;
}
