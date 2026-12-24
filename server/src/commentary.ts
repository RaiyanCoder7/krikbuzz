import { pool } from './db';
import { LlmClient } from './llm';
import { cleanLine, COMMENTARY_SYSTEM, factsOf, fallbackCommentary, isGrounded } from './commentaryText';
import { mapBall } from './balls';
import type { Ball } from './types';

export interface CommentaryDeps {
  llm: LlmClient;
  /** Persist the line. Resolves false if the ball already had commentary. */
  save: (ball: Ball, text: string) => Promise<boolean>;
  publish: (matchId: string, msg: object) => void;
  concurrency?: number;
  maxQueue?: number;
}

/**
 * Commentary runs beside the live feed, never in front of it: the ball is already stored and
 * broadcast before enqueue() is called, and enqueue() returns immediately.
 * Every ball ends up with a line. If the LLM is down, slow, over budget, or writes something
 * that fails the grounding check, a deterministic template built from the same ball row is used.
 */
export class CommentaryService {
  private queue: { ball: Ball; templateOnly: boolean }[] = [];
  private active = 0;

  constructor(private deps: CommentaryDeps) {}

  enqueue(ball: Ball, opts: { templateOnly?: boolean } = {}): void {
    const max = this.deps.maxQueue ?? 40;
    if (this.queue.length >= max) {
      // Falling behind: give the oldest waiting ball a template line now instead of growing the queue.
      const dropped = this.queue.shift()!;
      void this.finish(dropped.ball, fallbackCommentary(dropped.ball), 'template');
    }
    this.queue.push({ ball, templateOnly: !!opts.templateOnly });
    this.pump();
  }

  private pump(): void {
    const concurrency = this.deps.concurrency ?? 2;
    while (this.active < concurrency && this.queue.length) {
      const item = this.queue.shift()!;
      this.active++;
      this.process(item.ball, item.templateOnly)
        .catch((e) => console.error('commentary failed', e))
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }

  private async process(ball: Ball, templateOnly: boolean): Promise<void> {
    let text: string | null = null;
    let source: 'ai' | 'template' = 'template';
    if (!templateOnly && this.deps.llm.available()) {
      try {
        const raw = await this.deps.llm.complete({
          system: COMMENTARY_SYSTEM,
          user: JSON.stringify(factsOf(ball)),
          maxTokens: 120,
          priority: 'low',
          timeoutMs: 3500,
        });
        const line = cleanLine(raw);
        if (isGrounded(line, ball)) {
          text = line;
          source = 'ai';
        }
      } catch {
        /* fall through to the template */
      }
    }
    await this.finish(ball, text ?? fallbackCommentary(ball), text ? source : 'template');
  }

  private async finish(ball: Ball, text: string, source: 'ai' | 'template'): Promise<void> {
    if (await this.deps.save(ball, text)) {
      this.deps.publish(ball.matchId, { type: 'commentary', matchId: ball.matchId, seq: ball.seq, text, source });
    }
  }

  /** Resolves when nothing is queued or running (used by tests and graceful shutdown). */
  async idle(): Promise<void> {
    while (this.active > 0 || this.queue.length > 0) await new Promise((r) => setTimeout(r, 5));
  }
}

export async function saveCommentary(ball: Ball, text: string): Promise<boolean> {
  const r = await pool.query('UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2 AND commentary IS NULL', [
    ball.matchId, ball.seq, text,
  ]);
  return (r.rowCount ?? 0) > 0;
}

/** On boot: any recent ball left without a line (crash, restart) gets a template line. */
export async function backfillCommentary(service: CommentaryService): Promise<void> {
  const r = await pool.query('SELECT * FROM balls WHERE commentary IS NULL ORDER BY seq DESC LIMIT 100');
  for (const row of r.rows.reverse()) service.enqueue(mapBall(row), { templateOnly: true });
}
