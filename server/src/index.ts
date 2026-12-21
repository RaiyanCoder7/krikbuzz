import http from 'http';
import { createApp } from './app';
import { seedAdmin } from './auth';
import { assertConfig, config } from './config';
import { pool } from './db';
import { Hub } from './hub';
import { migrate } from './migrate';
import { Simulator } from './simulator';

async function main() {
  assertConfig();
  await migrate();
  await seedAdmin();

  const server = http.createServer();
  const hub = new Hub(server);

  const simulators = new Map<string, Simulator>();
  const simulatorFor = (matchId: string): Simulator => {
    let s = simulators.get(matchId);
    if (!s) {
      s = new Simulator(matchId, (ball) => hub.broadcast(ball), {
        intervalMs: config.ballIntervalMs,
        oversPerInnings: config.oversPerInnings,
      });
      simulators.set(matchId, s);
    }
    return s;
  };

  server.on('request', createApp({ simulate: (matchId) => simulatorFor(matchId).step() }));
  server.listen(config.port, () => console.log(`API + WS listening on :${config.port}`));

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
