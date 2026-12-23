import { Router } from 'express';
import { requireAuth } from './auth';
import { config } from './config';
import { pool } from './db';
import { Bucket, BUCKETS, pointsFor } from './bucket';

export type Publish = (matchId: string, msg: object) => void;

function toInt(v: unknown): number | null {
  if (typeof v === 'number' && Number.isInteger(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return null;
}

export function createPredictionsRouter(): Router {
  const router = Router();

  /**
   * Predict the runs bucket for an over. Allowed only while that over has not started.
   * The lock is a database fact: "no ball exists with over >= this one in this innings".
   * SELECT ... FOR SHARE on the match row makes the check and the insert atomic against
   * ball writes: appendBall's UPDATE on the same row has to wait until this transaction ends,
   * so a prediction can never slip in after the first ball of the over was stored.
   */
  router.post('/:id/predictions', requireAuth, async (req, res, next) => {
    const innings = toInt(req.body?.innings);
    const over = toInt(req.body?.over);
    const bucket = req.body?.bucket;
    if (innings === null || innings < 1 || over === null || !BUCKETS.includes(bucket))
      return res.status(400).json({ error: 'innings (>=1), over (>=0) and bucket (0-5, 6-10, 11+) are required' });
    if (over >= config.oversPerInnings)
      return res.status(400).json({ error: `over must be below ${config.oversPerInnings}` });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const m = await client.query('SELECT current_innings FROM matches WHERE id = $1 FOR SHARE', [req.params.id]);
      if (!m.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Match not found' });
      }
      if (m.rows[0].current_innings !== innings) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'innings_not_open', currentInnings: m.rows[0].current_innings });
      }
      const started = await client.query(
        'SELECT 1 FROM balls WHERE match_id = $1 AND innings = $2 AND "over" >= $3 LIMIT 1',
        [req.params.id, innings, over],
      );
      if (started.rowCount) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'over_locked', message: 'That over has already started' });
      }
      try {
        const ins = await client.query(
          `INSERT INTO predictions (user_id, match_id, innings, "over", bucket)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [req.user!.id, req.params.id, innings, over, bucket],
        );
        await client.query('COMMIT');
        return res.status(201).json({
          prediction: { id: ins.rows[0].id, matchId: req.params.id, innings, over, bucket },
        });
      } catch (e) {
        await client.query('ROLLBACK');
        if ((e as { code?: string }).code === '23505')
          return res.status(409).json({ error: 'already_predicted', message: 'You already predicted this over' });
        throw e;
      }
    } catch (e) {
      try { await client.query('ROLLBACK'); } catch { /* already rolled back */ }
      next(e);
    } finally {
      client.release();
    }
  });

  router.get('/:id/predictions/mine', requireAuth, async (req, res, next) => {
    try {
      const r = await pool.query(
        `SELECT id, innings, "over", bucket, points, scored_at FROM predictions
          WHERE match_id = $1 AND user_id = $2 ORDER BY innings DESC, "over" DESC LIMIT 100`,
        [req.params.id, req.user!.id],
      );
      res.json({
        predictions: r.rows.map((p) => ({
          id: p.id, innings: p.innings, over: p.over, bucket: p.bucket, points: p.points, scored: p.scored_at !== null,
        })),
      });
    } catch (e) {
      next(e);
    }
  });

  router.get('/:id/leaderboard', async (req, res, next) => {
    try {
      const exists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [req.params.id]);
      if (!exists.rowCount) return res.status(404).json({ error: 'Match not found' });
      res.json({ leaderboard: await getLeaderboard(req.params.id) });
    } catch (e) {
      next(e);
    }
  });

  return router;
}

/**
 * Score every prediction whose over has finished (6 legal balls). Idempotent: only rows with
 * scored_at IS NULL are touched, so it is safe to call after every over AND on boot to heal
 * a crash between "ball stored" and "over scored". Points come from pointsFor() in one place.
 */
export async function scoreCompletedOvers(matchId: string): Promise<number> {
  const done = await pool.query(
    `SELECT b.innings, b."over", SUM(b.runs_bat + b.extras)::int AS runs
       FROM balls b
       JOIN (SELECT DISTINCT innings, "over" FROM predictions WHERE match_id = $1 AND scored_at IS NULL) u
         ON u.innings = b.innings AND u."over" = b."over"
      WHERE b.match_id = $1
      GROUP BY b.innings, b."over"
     HAVING COUNT(*) FILTER (WHERE b.is_legal) >= 6`,
    [matchId],
  );
  let scored = 0;
  for (const row of done.rows) {
    const [p0, p1, p2] = BUCKETS.map((k: Bucket) => pointsFor(k, row.runs));
    const r = await pool.query(
      `UPDATE predictions
          SET points = CASE bucket WHEN '0-5' THEN $4::int WHEN '6-10' THEN $5::int ELSE $6::int END,
              scored_at = now()
        WHERE match_id = $1 AND innings = $2 AND "over" = $3 AND scored_at IS NULL`,
      [matchId, row.innings, row.over, p0, p1, p2],
    );
    scored += r.rowCount ?? 0;
  }
  return scored;
}

export async function getLeaderboard(matchId: string, limit = 50) {
  const r = await pool.query(
    `SELECT u.id, u.name, SUM(p.points)::int AS points, COUNT(*)::int AS predictions,
            COUNT(*) FILTER (WHERE p.points = 10)::int AS correct
       FROM predictions p JOIN users u ON u.id = p.user_id
      WHERE p.match_id = $1 AND p.scored_at IS NOT NULL
      GROUP BY u.id, u.name
      ORDER BY points DESC, correct DESC, u.name ASC
      LIMIT $2`,
    [matchId, limit],
  );
  return r.rows.map((row, i) => ({
    rank: i + 1, userId: row.id, name: row.name, points: row.points,
    predictions: row.predictions, correct: row.correct,
  }));
}

/**
 * Runs after a ball is stored AND broadcast, never before: scoring must not delay the feed.
 * ballInOver === 5 on a legal ball is the 6th legal ball, i.e. the over just ended.
 */
export async function onBallCommitted(ball: { matchId: string; isLegal: boolean; ballInOver: number }, publish: Publish) {
  if (!ball.isLegal || ball.ballInOver !== 5) return;
  const scored = await scoreCompletedOvers(ball.matchId);
  if (scored > 0) {
    publish(ball.matchId, { type: 'leaderboard', matchId: ball.matchId, entries: await getLeaderboard(ball.matchId, 20) });
  }
}

export async function scoreAllMatches(publish: Publish): Promise<void> {
  const ms = await pool.query('SELECT id FROM matches');
  for (const m of ms.rows) {
    if ((await scoreCompletedOvers(m.id)) > 0)
      publish(m.id, { type: 'leaderboard', matchId: m.id, entries: await getLeaderboard(m.id, 20) });
  }
}
