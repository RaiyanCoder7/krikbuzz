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
  // One statement = one round trip. It is atomic (all or nothing), and the UPDATE locks the
  // match row, so concurrent writers queue up and seq stays gapless and increasing.
  const r = await db.query(
    `WITH s AS (
       UPDATE matches SET last_seq = last_seq + 1 WHERE id = $1 RETURNING last_seq
     )
     INSERT INTO balls (match_id, seq, innings, over, ball_in_over, batter, bowler,
                        runs_bat, extras, extra_type, is_legal, wicket, wicket_kind, dismissed)
     SELECT $1::text, s.last_seq, $2::int, $3::int, $4::int, $5::text, $6::text,
            $7::int, $8::int, $9::text, $10::boolean, $11::boolean, $12::text, $13::text
     FROM s
     RETURNING *`,
    [matchId, b.innings, b.over, b.ballInOver, b.batter, b.bowler, b.runsBat, b.extras,
      b.extraType, b.isLegal, b.wicket, b.wicketKind, b.dismissed],
  );
  if (!r.rowCount) throw new Error(`match ${matchId} not found`);
  return mapBall(r.rows[0]);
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
