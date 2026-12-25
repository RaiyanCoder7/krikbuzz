import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import { createAskRouter } from './ask';
import { authRouter } from './auth';
import { createChatRouter } from './chat';
import { createMatchesRouter, MatchesDeps } from './matches';
import { createPredictionsRouter, Publish } from './predictions';
import { createStateRouter } from './state';
import { createSummaryRouter } from './summary';

export interface AppDeps extends MatchesDeps {
  /** Push a non-ball message (chat, leaderboard) to the fans of a match. Wired in index.ts. */
  publish?: Publish;
}

export function createApp(deps: AppDeps = {}) {
  const app = express();
  // Behind Render's proxy: use the real client IP (needed for the per-IP rate limit on /ask).
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '10kb' }));

  // The API is called from a separate origin (static frontend), so allow it.
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
  app.use('/api/auth', authRouter);
  app.use('/api/matches', createMatchesRouter(deps));
  app.use('/api/matches', createStateRouter());
  app.use('/api/matches', createPredictionsRouter());
  app.use('/api/matches', createChatRouter({ publish: deps.publish }));
  app.use('/api/matches', createAskRouter());
  app.use('/api/matches', createSummaryRouter());

  // The web UI. Same origin as the API and the WebSocket, so there is nothing to configure.
  app.use(
    express.static(path.join(__dirname, '..', 'public'), {
      setHeaders: (res, file) => {
        if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: Error & { type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
