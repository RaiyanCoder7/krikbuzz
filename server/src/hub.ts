import http from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { getBallsSince } from './balls'; // you will need this in replayThenGoLive
import { pool } from './db';
import type { Ball } from './types';

export interface Client {
  ws: WebSocket;
  matchId: string;
  state: 'replaying' | 'live';
  /** Live balls that arrived while this client was still replaying history. */
  buffer: Ball[];
  /** Highest seq already written to this socket. Starts at the client's `since`. */
  lastSentSeq: number;
  alive: boolean;
}

const MAX_BUFFERED_BYTES = 1_000_000;

export class Hub {
  private wss = new WebSocketServer({ noServer: true });
  private rooms = new Map<string, Set<Client>>();
  private heartbeat: NodeJS.Timeout;

  constructor(server: http.Server) {
    server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '', 'http://localhost');
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => void this.onConnection(ws, url));
    });
    this.heartbeat = setInterval(() => this.sweep(), 15_000);
    this.heartbeat.unref();
  }

  /**
   * Fan out one ball. Called by the simulator AFTER the ball is committed.
   * Serialise once, send the same string to everyone (this is what keeps CPU flat as rooms grow).
   */
  broadcast(ball: Ball): void {
    const room = this.rooms.get(ball.matchId);
    if (!room) return;
    const payload = JSON.stringify({ type: 'ball', ...ball });
    for (const c of room) {
      if (c.state === 'replaying') {
        c.buffer.push(ball);
        continue;
      }
      if (ball.seq <= c.lastSentSeq) continue; // already delivered (e.g. via replay)
      this.sendPayload(c, payload, ball.seq);
    }
  }

    /** Send a non-ball message (chat, leaderboard) to every LIVE client in a match room. */
  broadcastJson(matchId: string, msg: object): void {
    const room = this.rooms.get(matchId);
    if (!room) return;
    const payload = JSON.stringify(msg);
    for (const c of room) {
      if (c.state === 'live' && c.ws.readyState === WebSocket.OPEN && c.ws.bufferedAmount <= MAX_BUFFERED_BYTES) {
        c.ws.send(payload);
      }
    }
  }

  close(): void {
    clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) for (const c of room) c.ws.terminate();
    this.wss.close();
  }

  // ---- connection lifecycle -------------------------------------------------------------

  private async onConnection(ws: WebSocket, url: URL): Promise<void> {
    ws.on('error', () => {}); // a socket error must never crash the process
    const matchId = url.searchParams.get('matchId');
    const since = Number(url.searchParams.get('since') ?? '0');
    if (!matchId || !Number.isInteger(since) || since < 0) {
      ws.close(1008, 'matchId required and since must be a non-negative integer');
      return;
    }
    try {
      const exists = await pool.query('SELECT 1 FROM matches WHERE id = $1', [matchId]);
      if (!exists.rowCount) {
        ws.close(1008, 'unknown match');
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return; // client left while we were checking

      const client: Client = { ws, matchId, state: 'replaying', buffer: [], lastSentSeq: since, alive: true };
      ws.on('pong', () => (client.alive = true));
      ws.on('close', () => this.leave(client));
      // Join the room BEFORE reading history, so no ball can fall between "read" and "subscribe".
      this.join(client);
      await this.replayThenGoLive(client, since);
    } catch (e) {
      console.error('ws connection failed', e);
      ws.close(1011, 'internal error');
    }
  }

  private join(c: Client): void {
    let room = this.rooms.get(c.matchId);
    if (!room) this.rooms.set(c.matchId, (room = new Set()));
    room.add(c);
  }

  private leave(c: Client): void {
    const room = this.rooms.get(c.matchId);
    room?.delete(c);
    if (room && room.size === 0) this.rooms.delete(c.matchId);
  }

  private sweep(): void {
    for (const room of this.rooms.values()) {
      for (const c of room) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        c.ws.ping();
      }
    }
  }

  // ---- sending helpers (use these in your replay code) ------------------------------------

  /** Send one ball and record it as delivered. */
  private sendBall(c: Client, ball: Ball): void {
    this.sendPayload(c, JSON.stringify({ type: 'ball', ...ball }), ball.seq);
  }

  private sendPayload(c: Client, payload: string, seq: number): void {
    if (c.ws.readyState !== WebSocket.OPEN) return;
    if (c.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      // Slow consumer: drop it rather than let it eat memory. It reconnects with since=lastSeq
      // and the replay path catches it up. That is the payoff of "DB is the source of truth".
      c.ws.terminate();
      return;
    }
    c.ws.send(payload);
    c.lastSentSeq = seq;
  }

  /** Non-ball messages (e.g. { type: 'caught_up', seq }). They do not move lastSentSeq. */
  private sendJson(c: Client, msg: object): void {
    if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(msg));
  }

  // ---- YOUR PART ----------------------------------------------------------------------------

  /**
   * Bring a freshly joined client up to date, then switch it to live delivery.
   *
   * On entry the client is already in the room with state === 'replaying', so every ball
   * broadcast from now on lands in client.buffer instead of being sent.
   *
   * Required guarantees (hub.test.ts checks them):
   *   1. Every ball with seq > since is delivered.
   *   2. In increasing seq order.
   *   3. No ball is delivered twice.
   *   4. Balls broadcast while the history query is running are not lost.
   *   5. At the end the client is 'live' and broadcast() sends to it directly.
   *
   * Think about: what is in the buffer relative to what the query returned? Which seqs overlap?
   * Is anything non-atomic between "I finished draining the buffer" and "I flipped to live"?
   * Optional: send { type: 'caught_up', seq } when done so the UI can drop its "catching up" state.
   * Also write 5 lines about this in ARCHITECTURE.md, in your own words.
   */
  private async replayThenGoLive(client: Client, since: number): Promise<void> {
    const missed = await getBallsSince(client.matchId, since);

    for (const ball of missed) this.sendBall(client, ball);

    for (const ball of client.buffer) {
      if (ball.seq > client.lastSentSeq) this.sendBall(client, ball);
    }

    client.buffer = [];
    client.state = 'live';
    this.sendJson(client, { type: 'caught_up', seq: client.lastSentSeq });
  }
}
