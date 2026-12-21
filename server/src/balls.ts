import type { Pool } from 'pg';
import { pool } from './db';
import type { Ball, NewBall } from './types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function mapBall(r: any): Ball {
  return {
    seq: r.seq,
    matchId: r.match_id,
    innings: r.innings,
    over: r.over,
    ballInOver: r.ball_in_over,
    batter: r.batter,
    bowler: r.bowler,
    runsBat: r.runs_bat,
    extras: r.extras,
    extraType: r.extra_type,
    isLegal: r.is_legal,
    wicket: r.wicket,
    wicketKind: r.wicket_kind,
    dismissed: r.dismissed,
    commentary: r.commentary,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/**
 * Store one delivery and allocate its seq.
 * The UPDATE on matches takes a row lock, so concurrent writers queue up and
 * seq stays gapless and strictly increasing. The caller broadcasts AFTER this resolves
 * (i.e. after COMMIT), so the DB is always ahead of the socket.
 */
export async function appendBall(matchId: string, b: NewBall, db: Pool = pool): Promise<Ball> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const upd = await client.query(
      'UPDATE matches SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq',
      [matchId],
    );
    if (!upd.rowCount) throw new Error(`match ${matchId} not found`);
    const seq: number = upd.rows[0].last_seq;
    const ins = await client.query(
      `INSERT INTO balls (match_id, seq, innings, over, ball_in_over, batter, bowler,
         runs_bat, extras, extra_type, is_legal, wicket, wicket_kind, dismissed)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [matchId, seq, b.innings, b.over, b.ballInOver, b.batter, b.bowler, b.runsBat, b.extras,
        b.extraType, b.isLegal, b.wicket, b.wicketKind, b.dismissed],
    );
    await client.query('COMMIT');
    return mapBall(ins.rows[0]);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

/**
 * Every ball with seq > since, oldest first. Used by GET /balls?since= and, on Day 2,
 * by the WebSocket replay on reconnect.
 */
export async function getBallsSince(matchId: string, since: number, db: Pool = pool): Promise<Ball[]> {
  const r = await db.query('SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC', [
    matchId,
    since,
  ]);
  return r.rows.map(mapBall);
}
