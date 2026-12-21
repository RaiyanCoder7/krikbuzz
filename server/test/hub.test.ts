import http from 'http';
import { AddressInfo } from 'net';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendBall } from '../src/balls';
import { pool } from '../src/db';
import { Hub } from '../src/hub';
import { migrate } from '../src/migrate';
import type { Ball, NewBall } from '../src/types';

const NEW_BALL: NewBall = {
  innings: 1, over: 0, ballInOver: 0, batter: 'A', bowler: 'B', runsBat: 1, extras: 0,
  extraType: null, isLegal: true, wicket: false, wicketKind: null, dismissed: null,
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** Collect ball seqs from a WebSocket until `untilSeq` arrives. */
function collect(url: string, untilSeq: number, ms = 20_000): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const seqs: number[] = [];
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`timeout: got ${seqs.length} balls, last seq ${seqs[seqs.length - 1]}`));
    }, ms);
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.type !== 'ball') return;
      seqs.push(m.seq);
      if (m.seq >= untilSeq) {
        clearTimeout(timer);
        ws.close();
        resolve(seqs);
      }
    });
    ws.on('close', (code) => {
      if (code === 1011) {
        clearTimeout(timer);
        reject(new Error('server closed with 1011: replayThenGoLive threw (not implemented yet?)'));
      }
    });
    ws.on('error', reject);
  });
}

describe.skipIf(!process.env.DATABASE_URL)('WebSocket hub: reconnect replay', () => {
  let server: http.Server;
  let hub: Hub;
  let base: string;

  const newMatch = async () => {
    const id = `t_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    await pool.query("INSERT INTO matches (id, team_a, team_b) VALUES ($1, 'X', 'Y')", [id]);
    return id;
  };

  beforeAll(async () => {
    await migrate();
    server = http.createServer();
    hub = new Hub(server);
    await new Promise<void>((r) => server.listen(0, r));
    base = `ws://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    hub.close();
    server.close();
    await pool.end();
  });

  it('sends the missed balls in order, then continues live', async () => {
    const id = await newMatch();
    for (let i = 0; i < 10; i++) await appendBall(id, NEW_BALL);
    const received = collect(`${base}/ws?matchId=${id}&since=3`, 12);
    await sleep(300);
    for (let i = 0; i < 2; i++) hub.broadcast((await appendBall(id, NEW_BALL)) as Ball);
    expect(await received).toEqual(range(4, 12));
  });

  it('loses nothing and duplicates nothing when balls arrive during replay', async () => {
    const id = await newMatch();
    for (let i = 0; i < 10; i++) await appendBall(id, NEW_BALL); // history: seq 1..30
    const received = collect(`${base}/ws?matchId=${id}&since=0`, 30);
    const live = (async () => {
      for (let i = 0; i < 20; i++) {
        hub.broadcast(await appendBall(id, NEW_BALL)); // seq 31..70, racing the replay
        await sleep(5);
      }
    })();
    const [seqs] = await Promise.all([received, live]);
    expect(seqs).toEqual(range(1, 30));
  }, 30_000);

  it('rejects bad parameters and unknown matches', async () => {
    const closeCode = (url: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(url);
        ws.on('close', (c) => resolve(c));
        ws.on('error', () => {});
      });
    expect(await closeCode(`${base}/ws?since=0`)).toBe(1008);
    expect(await closeCode(`${base}/ws?matchId=demo&since=abc`)).toBe(1008);
    expect(await closeCode(`${base}/ws?matchId=nope_nope&since=0`)).toBe(1008);
  });
});
