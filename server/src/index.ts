import http from 'http';
import { createApp } from './app';
import { seedAdmin } from './auth';
import { assertConfig, config } from './config';
import { pool } from './db';
import { Hub } from './hub';
import { migrate } from './migrate';
import { onBallCommitted, scoreAllMatches } from './predictions';
import { Simulator } from './simulator';

async function main() {
  assertConfig();
  await migrate();
  await seedAdmin();

  const server = http.createServer();
  const hub = new Hub(server);
  const publish = (matchId: string, msg: object) => hub.broadcastJson(matchId, msg);

  const simulators = new Map<string, Simulator>();
  const simulatorFor = (matchId: string): Simulator => {
    let s = simulators.get(matchId);
    if (!s) {
      s = new Simulator(
        matchId,
        (ball) => {
          hub.broadcast(ball); // 1) the feed first, always
          onBallCommitted(ball, publish).catch((e) => console.error('post-ball work failed', e)); // 2) then scoring
        },
        { intervalMs: config.ballIntervalMs, oversPerInnings: config.oversPerInnings },
      );
      simulators.set(matchId, s);
    }
    return s;
  };

  server.on('request', createApp({ simulate: (matchId) => simulatorFor(matchId).step(), publish }));
  server.listen(config.port, () => console.log(`API + WS listening on :${config.port}`));

  // Heal: score any over that finished while the server was down.
  scoreAllMatches(publish).catch((e) => console.error('boot scoring failed', e));

  // The always-live demo match: runs from boot, loops forever, survives restarts.
  if (config.runDemoSimulator) simulatorFor('demo').start();

  const shutdown = () => {
    simulators.forEach((s) => s.stop());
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
