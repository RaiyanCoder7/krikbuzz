import { randomUUID } from 'crypto';
import { appendBall, mapBall } from './balls';
import { pool } from './db';
import { applyBall, initialState, isInningsOver, nextDelivery, SimState } from './engine';
import type { Ball } from './types';

export interface SimulatorOptions {
  intervalMs: number;
  oversPerInnings: number;
  rng?: () => number;
}

/** Another server instance holds the lease for this match, so this one must not generate balls. */
export class NotLeader extends Error {
  constructor() {
    super('another server instance is driving this match');
    this.name = 'NotLeader';
  }
}

const LEASE_SECONDS = 10;

/** Rebuild state from the balls table so a restart continues the same innings with the same seq. */
async function loadState(matchId: string, oversPerInnings: number): Promise<SimState> {
  const r = await pool.query(
    `SELECT * FROM balls WHERE match_id = $1
       AND innings = (SELECT COALESCE(MAX(innings), 1) FROM balls WHERE match_id = $1)
     ORDER BY seq ASC`,
    [matchId],
  );
  const balls = r.rows.map(mapBall);
  let s = initialState(balls.length ? balls[0].innings : 1);
  for (const b of balls) s = applyBall(s, b);
  return isInningsOver(s, oversPerInnings) ? initialState(s.innings + 1) : s;
}

export class Simulator {
  private state: SimState | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private owner = randomUUID(); // identifies this server instance in the lease
  private isLeader = false;

  constructor(
    readonly matchId: string,
    private onBall: (ball: Ball) => void,
    private opts: SimulatorOptions,
  ) {}

  /**
   * Only one instance may generate balls for a match. Two would each keep their own idea of the
   * over and the innings and scramble the numbering. That happens when you run the server locally
   * against the same database as production, and briefly on every deploy (old and new overlap).
   * The lease is renewed on every step; if its holder dies it expires and another instance takes over.
   */
  private async acquireLease(): Promise<boolean> {
    const r = await pool.query(
      `UPDATE matches SET sim_owner = $2, sim_lease_until = now() + make_interval(secs => $3)
        WHERE id = $1 AND (sim_owner IS NULL OR sim_owner = $2 OR sim_lease_until IS NULL OR sim_lease_until < now())`,
      [this.matchId, this.owner, LEASE_SECONDS],
    );
    return (r.rowCount ?? 0) > 0;
  }

  /** Hand the match over immediately on a graceful shutdown (so a deploy has no gap). */
  async release(): Promise<void> {
    this.stop();
    await pool
      .query('UPDATE matches SET sim_lease_until = now() WHERE id = $1 AND sim_owner = $2', [this.matchId, this.owner])
      .catch(() => undefined);
  }

  /**
   * Produce exactly one delivery. All callers (the timer and POST /simulate) go through one
   * promise chain, so two deliveries can never be generated from the same state.
   */
  step(): Promise<Ball> {
    const p = this.queue.then(() => this.doStep());
    this.queue = p.catch(() => undefined);
    return p;
  }

  private async doStep(): Promise<Ball> {
    if (!(await this.acquireLease())) {
      if (this.isLeader) console.warn(`simulator ${this.matchId}: lost the lease, another instance is driving the match`);
      this.isLeader = false;
      this.state = null;
      throw new NotLeader();
    }
    if (!this.isLeader) {
      console.log(`simulator ${this.matchId}: this instance now drives the match`);
      this.isLeader = true;
      this.state = null; // always rebuild from the database when taking over
    }
    try {
      if (!this.state) this.state = await loadState(this.matchId, this.opts.oversPerInnings);
      const delivery = nextDelivery(this.state, this.opts.rng);
      // 1) persist (gets its seq inside one statement) ...
      const ball = await appendBall(this.matchId, delivery);
      this.state = applyBall(this.state, ball);
      if (isInningsOver(this.state, this.opts.oversPerInnings)) {
        this.state = initialState(this.state.innings + 1);
        await pool.query('UPDATE matches SET current_innings = $2 WHERE id = $1', [this.matchId, this.state.innings]);
      }
      // 2) ... and only then fan out. The DB is always ahead of the sockets.
      this.onBall(ball);
      return ball;
    } catch (e) {
      // A failed write may still have reached the database (a reset after the commit). Do not trust
      // the in-memory state any more: rebuild it from the stored balls on the next step.
      this.state = null;
      throw e;
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      const t0 = Date.now();
      try {
        await this.step();
      } catch (e) {
        if (!(e instanceof NotLeader)) console.error(`simulator ${this.matchId}: step failed`, (e as Error).message);
      }
      if (!this.running) return;
      // Subtract the time the step took so the cadence stays at intervalMs, not intervalMs + DB latency.
      this.timer = setTimeout(loop, Math.max(0, this.opts.intervalMs - (Date.now() - t0)));
    };
    void loop();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
  }
}
