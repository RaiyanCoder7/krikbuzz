import { pool } from './db';

/**
 * The demo match never ends, so without a limit it would store ~34,000 balls a day and a
 * `GET /balls?since=0` would grow without bound. Keep only the latest `keep` balls of a match.
 * seq keeps increasing (it is never reused), so clients and replay are unaffected: a client that
 * is further behind than the retained window just gets everything that still exists.
 */
export async function pruneBalls(matchId: string, keep: number): Promise<number> {
  const r = await pool.query(
    'DELETE FROM balls WHERE match_id = $1 AND seq <= (SELECT last_seq - $2::int FROM matches WHERE id = $1)',
    [matchId, keep],
  );
  return r.rowCount ?? 0;
}

export function startRetention(matchId: string, keep: number, everyMs = 10 * 60_000): NodeJS.Timeout {
  const run = () =>
    pruneBalls(matchId, keep)
      .then((n) => n > 0 && console.log(`retention: removed ${n} old balls from ${matchId}`))
      .catch((e) => console.error('retention failed', e));
  void run();
  const timer = setInterval(run, everyMs);
  timer.unref();
  return timer;
}
