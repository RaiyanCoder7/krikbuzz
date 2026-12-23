import { Router } from 'express';
import { requireAuth } from './auth';
import { pool } from './db';
import { moderate } from './moderation';
import { SlidingWindowLimiter } from './ratelimit';
import type { Publish } from './predictions';

const MAX_LEN = 500;

export function createChatRouter(deps: { publish?: Publish } = {}): Router {
  const router = Router();
  const limiter = new SlidingWindowLimiter(5, 10_000); // 5 messages per 10 s per user

  // Order matters: cheap checks first, the (later LLM) moderation call last.
  // validate -> rate limit -> match exists -> moderate (422) -> store -> broadcast
  router.post('/:id/chat', requireAuth, async (req, res, next) => {
    try {
      const raw = req.body?.text;
      const text = typeof raw === 'string' ? raw.trim() : '';
      if (!text || text.length > MAX_LEN)
        return res.status(400).json({ error: `text is required (max ${MAX_LEN} characters)` });

      const rl = limiter.check(String(req.user!.id));
      if (!rl.allowed) {
        res.set('Retry-After', String(Math.ceil(rl.retryAfterMs / 1000)));
        return res.status(429).json({ error: 'rate_limited', retryAfterMs: rl.retryAfterMs });
      }

      const exists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [req.params.id]);
      if (!exists.rowCount) return res.status(404).json({ error: 'Match not found' });

      const verdict = await moderate(text);
      if (!verdict.allowed) return res.status(422).json({ error: 'message_blocked', reason: verdict.reason });

      const r = await pool.query(
        'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING id, created_at',
        [req.params.id, req.user!.id, text],
      );
      const message = {
        id: Number(r.rows[0].id),
        matchId: req.params.id,
        userId: req.user!.id,
        name: req.user!.name,
        text,
        createdAt: new Date(r.rows[0].created_at).toISOString(),
      };
      deps.publish?.(req.params.id, { type: 'chat', message });
      return res.status(201).json({ message });
    } catch (e) {
      next(e);
    }
  });

  // Last 50 messages, oldest first, so the UI can show history when a fan joins.
  router.get('/:id/chat', async (req, res, next) => {
    try {
      const r = await pool.query(
        `SELECT * FROM (
           SELECT c.id, c.match_id, c.user_id, u.name, c.text, c.created_at
             FROM chat_messages c JOIN users u ON u.id = c.user_id
            WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 50
         ) recent ORDER BY id ASC`,
        [req.params.id],
      );
      res.json({
        messages: r.rows.map((m) => ({
          id: Number(m.id), matchId: m.match_id, userId: m.user_id, name: m.name, text: m.text,
          createdAt: new Date(m.created_at).toISOString(),
        })),
      });
    } catch (e) {
      next(e);
    }
  });

  return router;
}
