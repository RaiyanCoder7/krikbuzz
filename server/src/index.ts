import http from 'http';
import { createApp } from './app';
import { seedAdmin } from './auth';
import { backfillCommentary, CommentaryService, saveCommentary } from './commentary';
import { assertConfig, config } from './config';
import { pool } from './db';
import { Hub } from './hub';
import { getLlm } from './llmClient';
import { migrate } from './migrate';
import { onBallCommitted, scoreAllMatches } from './predictions';
import { startRetention } from './retention';
import { Simulator } from './simulator';
import { maybeSummarize } from './summary';

async function main() {
  assertConfig();
  await migrate();
  await seedAdmin();
  console.log(getLlm().available() ? 'LLM: configured' : 'LLM: not configured, using templates and local rules');

  const server = http.createServer();
  const hub = new Hub(server);
  const publish = (matchId: string, msg: object) => hub.broadcastJson(matchId, msg);
  const commentary = new CommentaryService({ llm: getLlm(), save: saveCommentary, publish });

  const simulators = new Map<string, Simulator>();
  const simulatorFor = (matchId: string): Simulator => {
    let s = simulators.get(matchId);
    if (!s) {
      s = new Simulator(
        matchId,
        (ball) => {
          hub.broadcast(ball); // 1) the feed first, always
          // 2) everything else runs beside it and can never delay it
          onBallCommitted(ball, publish).catch((e) => console.error('scoring failed', e));
          commentary.enqueue(ball);
          maybeSummarize(ball, publish).catch((e) => console.error('summary failed', e));
        },
        { intervalMs: config.ballIntervalMs, oversPerInnings: config.oversPerInnings },
      );
      simulators.set(matchId, s);
    }
    return s;
  };

  server.on('request', createApp({ simulate: (matchId) => simulatorFor(matchId).step(), publish }));
  server.listen(config.port, () => console.log(`API + WS listening on :${config.port}`));

  // Heal after a restart: unscored overs, and balls that never got a commentary line.
  scoreAllMatches(publish).catch((e) => console.error('boot scoring failed', e));
  backfillCommentary(commentary).catch((e) => console.error('commentary backfill failed', e));

  // The always-live demo match: runs from boot, loops forever, survives restarts.
  if (config.runDemoSimulator) {
    simulatorFor('demo').start();
    startRetention('demo', config.retentionBalls);
  }

  const shutdown = async () => {
    // hand the match to the next instance right away, so a deploy leaves no gap in the feed
    await Promise.all([...simulators.values()].map((s) => s.release()));
    hub.close();
    server.close(() => pool.end().finally(() => process.exit(0)));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
