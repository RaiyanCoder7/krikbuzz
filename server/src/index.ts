import http from 'http';
import { createApp } from './app';
import { seedAdmin } from './auth';
import { assertConfig, config } from './config';
import { migrate } from './migrate';

async function main() {
  assertConfig();
  await migrate();
  await seedAdmin();
  // Plain http.Server on purpose: on Day 2 the WebSocket hub attaches to this same server.
  const server = http.createServer(createApp());
  server.listen(config.port, () => console.log(`API listening on :${config.port}`));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
