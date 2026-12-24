import { Router } from 'express';
import { mapBall } from './balls';
import { pool } from './db';
import { LlmClient, parseJsonObject } from './llm';
import { getLlm } from './llmClient';
import type { Publish } from './predictions';
import { computeInningsFacts, fallbackSummary, SUMMARY_SYSTEM, validateSummary } from './summaryFacts';
import type { Ball } from './types';

/**
 * Generate and store the AI summary (3 highlights) for a finished innings, once.
 * Never throws into the feed: an LLM failure or an ungrounded answer falls back to the template,
 * so every finished innings gets a summary. The primary key makes a second attempt a no-op.
 */
export async function ensureSummary(matchId: string, innings: number, publish: Publish, llm: LlmClient = getLlm()): Promise<boolean> {
  const exists = await pool.query('SELECT 1 FROM innings_summaries WHERE match_id = $1 AND innings = $2', [matchId, innings]);
  if (exists.rowCount) return false;

  const m = await pool.query('SELECT team_a, team_b FROM matches WHERE id = $1', [matchId]);
  if (!m.rowCount) return false;
  const r = await pool.query('SELECT * FROM balls WHERE match_id = $1 AND innings = $2 ORDER BY seq', [matchId, innings]);
  const balls: Ball[] = r.rows.map(mapBall);
  if (!balls.length) return false;

  const facts = computeInningsFacts(balls, innings, innings % 2 === 1 ? m.rows[0].team_a : m.rows[0].team_b);
  let text = fallbackSummary(facts);
  let source: 'ai' | 'template' = 'template';
  if (llm.available()) {
    try {
      const raw = await llm.complete({ system: SUMMARY_SYSTEM, user: JSON.stringify(facts), json: true, maxTokens: 400, priority: 'high', timeoutMs: 8000 });
      const checked = validateSummary(parseJsonObject(raw), facts);
      if (checked) {
        text = checked;
        source = 'ai';
      }
    } catch {
      /* keep the template */
    }
  }

  const ins = await pool.query(
    `INSERT INTO innings_summaries (match_id, innings, summary, highlights, source) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (match_id, innings) DO NOTHING RETURNING innings`,
    [matchId, innings, text.summary, JSON.stringify(text.highlights), source],
  );
  if (!ins.rowCount) return false;
  publish(matchId, { type: 'innings_summary', matchId, innings, summary: text.summary, highlights: text.highlights, source });
  return true;
}

/**
 * Called after every ball. An innings can only end on the 6th legal ball of an over or on a wicket,
 * so only then do we look; the simulator has already moved current_innings on by this point.
 */
export async function maybeSummarize(ball: Ball, publish: Publish): Promise<void> {
  if (!((ball.isLegal && ball.ballInOver === 5) || ball.wicket)) return;
  const m = await pool.query('SELECT current_innings FROM matches WHERE id = $1', [ball.matchId]);
  if (m.rowCount && m.rows[0].current_innings > ball.innings) await ensureSummary(ball.matchId, ball.innings, publish);
}

export function createSummaryRouter(): Router {
  const router = Router();

  const present = (s: { innings: number; summary: string; highlights: string[]; source: string; created_at: Date }) => ({
    innings: s.innings, summary: s.summary, highlights: s.highlights, source: s.source, createdAt: new Date(s.created_at).toISOString(),
  });

  router.get('/:id/summaries', async (req, res, next) => {
    try {
      const r = await pool.query('SELECT * FROM innings_summaries WHERE match_id = $1 ORDER BY innings DESC LIMIT 10', [req.params.id]);
      res.json({ summaries: r.rows.map(present) });
    } catch (e) {
      next(e);
    }
  });

  router.get('/:id/innings/:n/summary', async (req, res, next) => {
    try {
      const n = Number(req.params.n);
      if (!Number.isInteger(n) || n < 1) return res.status(400).json({ error: 'innings must be a positive integer' });
      const r = await pool.query('SELECT * FROM innings_summaries WHERE match_id = $1 AND innings = $2', [req.params.id, n]);
      if (!r.rowCount) return res.status(404).json({ error: 'not_ready', message: 'That innings has not finished yet' });
      res.json({ summary: present(r.rows[0]) });
    } catch (e) {
      next(e);
    }
  });

  return router;
}
