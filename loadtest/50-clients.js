/*
 * Load + reconnect test: N clients on one match, every ball to every client.
 *
 *   cd loadtest && npm install
 *   WS_URL=ws://localhost:4000 node 50-clients.js
 *   WS_URL=wss://your-api.onrender.com node 50-clients.js
 *
 * Checks: no gaps, no duplicates, in order (also across a reconnect), and fan-out spread.
 * Spread = last online client's receipt time minus first client's, per live ball. It needs no clock sync.
 * Balls delivered by REPLAY (before the server's "caught_up" message) are counted for gaps and
 * duplicates but not for spread or latency, because a replayed ball is old by design.
 * "Latency" uses the DB created_at, so it includes clock skew and the DB write time.
 */
const WebSocket = require('ws');

const WS = process.env.WS_URL || 'ws://localhost:4000';
const HTTP = WS.replace(/^ws/, 'http');
const MATCH = process.env.MATCH_ID || 'demo';
const N = Number(process.env.CLIENTS || 50);
const DURATION_MS = Number(process.env.DURATION_SECONDS || 60) * 1000;
const RECONNECTERS = Number(process.env.RECONNECTERS || 5); // clients that drop mid-run and come back
const OFFLINE_MS = 6000; // long enough to miss 2+ balls
const MAX_SPREAD_MS = 1000;
const ONLINE = N - RECONNECTERS;

const clients = [];
const arrivals = new Map(); // seq -> { first, last, n }  (live deliveries only)
const latencies = [];

function onMessage(c, data) {
  const m = JSON.parse(data.toString());
  if (m.type === 'caught_up') { c.caughtUp = true; return; }
  if (m.type !== 'ball') return;
  const now = Date.now();
  if (m.seq <= c.lastSeq) { c.dups++; return; }
  if (m.seq > c.lastSeq + 1) c.gaps += m.seq - c.lastSeq - 1;
  c.lastSeq = m.seq;
  c.count++;

  if (!c.caughtUp) {
    if (c.reconnecting) c.replayedAfterReconnect++;
  } else {
    latencies.push(now - Date.parse(m.createdAt));
    const a = arrivals.get(m.seq) || { first: now, last: now, n: 0 };
    a.first = Math.min(a.first, now); a.last = Math.max(a.last, now); a.n++;
    arrivals.set(m.seq, a);
  }

  if (c.canReconnect && !c.reconnecting && c.count >= 3) {
    c.reconnecting = true;
    c.ws.terminate(); // simulate losing the network
    setTimeout(async () => { await connect(c, c.lastSeq); c.reconnected = true; }, OFFLINE_MS);
  }
}

function connect(c, since) {
  return new Promise((resolve) => {
    c.caughtUp = false;
    const ws = new WebSocket(`${WS}/ws?matchId=${MATCH}&since=${since}`);
    c.ws = ws;
    ws.on('open', resolve);
    ws.on('error', () => { c.errors++; resolve(); });
    ws.on('message', (d) => onMessage(c, d));
  });
}

(async () => {
  const list = await (await fetch(`${HTTP}/api/matches`)).json();
  const match = list.matches.find((m) => m.id === MATCH);
  if (!match) { console.error(`match ${MATCH} not found`); process.exit(2); }
  const startSeq = match.lastSeq;
  console.log(`Connecting ${N} clients to ${WS} (match ${MATCH}, starting after seq ${startSeq}) for ${DURATION_MS / 1000}s...`);

  for (let i = 0; i < N; i++) {
    clients.push({ id: i, ws: null, lastSeq: startSeq, count: 0, gaps: 0, dups: 0, errors: 0, caughtUp: false,
      canReconnect: i < RECONNECTERS, reconnecting: false, reconnected: false, replayedAfterReconnect: 0 });
  }
  await Promise.all(clients.map((c) => connect(c, startSeq)));
  const open = clients.filter((c) => c.ws && c.ws.readyState === WebSocket.OPEN).length;
  console.log(`${open}/${N} connected. Listening...`);

  await new Promise((r) => setTimeout(r, DURATION_MS));
  clients.forEach((c) => c.ws && c.ws.terminate());

  const pct = (arr, p) => (arr.length ? arr.slice().sort((a, b) => a - b)[Math.min(arr.length - 1, Math.floor(arr.length * p))] : NaN);
  const live = [...arrivals.values()].filter((a) => a.n >= ONLINE);
  const spreads = live.map((a) => a.last - a.first);
  const gaps = clients.reduce((s, c) => s + c.gaps, 0);
  const dups = clients.reduce((s, c) => s + c.dups, 0);
  const silent = clients.filter((c) => c.count === 0).length;
  const replayed = clients.reduce((s, c) => s + c.replayedAfterReconnect, 0);
  const reconnectOk = clients.filter((c) => c.canReconnect).every((c) => c.reconnected && c.gaps === 0 && c.replayedAfterReconnect > 0);

  console.log('\n--- result ---');
  console.log(`live balls seen: ${arrivals.size}, delivered live to all online clients (${ONLINE}+): ${live.length}`);
  console.log(`gaps: ${gaps}, duplicates/out-of-order: ${dups}, silent clients: ${silent}`);
  console.log(`fan-out spread ms (live balls)  p50=${pct(spreads, 0.5)} p95=${pct(spreads, 0.95)} max=${spreads.length ? Math.max(...spreads) : NaN}`);
  console.log(`latency vs DB created_at ms (live balls, includes clock skew + DB write) p50=${pct(latencies, 0.5)} p95=${pct(latencies, 0.95)} max=${latencies.length ? Math.max(...latencies) : NaN}`);
  console.log(`balls replayed to the ${RECONNECTERS} reconnecting clients: ${replayed}`);
  console.log(`reconnect clients replayed with no gaps: ${reconnectOk ? 'yes' : 'NO'}`);

  const failures = [];
  if (open < N) failures.push('not all clients connected');
  if (gaps) failures.push('gaps');
  if (dups) failures.push('duplicates or out-of-order');
  if (silent) failures.push('silent clients');
  if (!live.length) failures.push('no live ball reached all online clients (run longer?)');
  if (spreads.length && Math.max(...spreads) > MAX_SPREAD_MS) failures.push(`spread over ${MAX_SPREAD_MS}ms`);
  if (RECONNECTERS && !reconnectOk) failures.push('reconnect replay');
  console.log(failures.length ? `\nFAIL: ${failures.join(', ')}` : '\nPASS');
  process.exit(failures.length ? 1 : 0);
})();