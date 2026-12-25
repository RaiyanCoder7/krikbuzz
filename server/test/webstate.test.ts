import { describe, expect, it } from 'vitest';
import { applyBall, applyCommentary, applyServerState, ballLabel, createState, overs, runRate } from '../public/state.js';
import { applyBall as serverApply, initialState, isInningsOver, nextDelivery } from '../src/engine';
import { computeScore } from '../src/scoring';

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A realistic stream of balls from the real simulator engine.
function stream(count: number, seed = 5) {
  const rng = mulberry32(seed);
  let s = initialState(1);
  const out: any[] = [];
  for (let seq = 1; seq <= count; seq++) {
    const d = nextDelivery(s, rng);
    out.push({ ...d, seq, matchId: 'm', commentary: null, createdAt: new Date().toISOString() });
    s = serverApply(s, d);
    if (isInningsOver(s, 5)) s = initialState(s.innings + 1);
  }
  return out;
}

describe('client scoreboard matches the server scoring function, ball by ball', () => {
  it('agrees after every ball across several innings', () => {
    const balls = stream(400);
    const st = createState();
    let inningsBalls: any[] = [];
    let innings = 1;
    for (const b of balls) {
      if (b.innings !== innings) { innings = b.innings; inningsBalls = []; }
      inningsBalls.push(b);
      applyBall(st, b);
      const want = computeScore(inningsBalls);
      expect(st.score).toEqual({ runs: want.runs, wickets: want.wickets, legalBalls: want.legalBalls });
      expect(overs(st.score.legalBalls)).toBe(want.overs);
      expect(runRate(st.score.runs, st.score.legalBalls)).toBe(want.runRate);
    }
  });
});

describe('applyBall', () => {
  it('ignores a ball it has already seen (no double counting, no duplicate in the feed)', () => {
    const [b1, b2] = stream(2);
    const st = createState();
    applyBall(st, b1); applyBall(st, b2); applyBall(st, b1); applyBall(st, b2);
    expect(st.feed.map((b: any) => b.seq)).toEqual([2, 1]);
    expect(st.score.runs).toBe(b1.runsBat + b1.extras + b2.runsBat + b2.extras);
  });

  it('survives a reconnect replay that overlaps what it already has', () => {
    const balls = stream(12);
    const st = createState();
    for (const b of balls.slice(0, 8)) applyBall(st, b);
    for (const b of balls.slice(5)) applyBall(st, b); // server replays from an earlier point
    expect(st.feed.map((b: any) => b.seq)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    const want = computeScore(balls);
    expect(st.score.runs).toBe(want.runs);
    expect(st.lastSeq).toBe(12);
  });

  it('keeps the feed ordered newest first even if balls arrive out of order', () => {
    const balls = stream(5);
    const st = createState();
    for (const i of [0, 2, 1, 4, 3]) applyBall(st, balls[i]);
    expect(st.feed.map((b: any) => b.seq)).toEqual([5, 4, 3, 2, 1]);
  });

  it('caps the feed at 100 balls', () => {
    const st = createState();
    for (const b of stream(150)) applyBall(st, b);
    expect(st.feed).toHaveLength(100);
    expect(st.feed[0].seq).toBe(150);
  });
});

describe('applyServerState + history', () => {
  it('only adds balls newer than the snapshot to the score, but shows all of them in the feed', () => {
    const balls = stream(20);
    const upTo10 = computeScore(balls.slice(0, 10));
    const st = createState();
    applyServerState(st, { innings: 1, lastSeq: 10, oversPerInnings: 5, nextOpenOver: 2, score: { runs: upTo10.runs, wickets: upTo10.wickets, legalBalls: upTo10.legalBalls } });
    for (const b of balls.slice(5, 13)) applyBall(st, b); // history 6..13
    const want = computeScore(balls.slice(0, 13));
    expect(st.score).toEqual({ runs: want.runs, wickets: want.wickets, legalBalls: want.legalBalls });
    expect(st.feed).toHaveLength(8);
    expect(st.lastSeq).toBe(13);
  });
});

describe('overs, innings and predictions', () => {
  it('opens the next over for prediction as balls arrive', () => {
    const st = createState();
    const balls = stream(8);
    applyBall(st, balls[0]);
    expect(st.nextOpenOver).toBe(1); // over 0 is in progress, over 1 is open
    for (const b of balls.slice(1)) applyBall(st, b);
    expect(st.nextOpenOver).toBe(balls[7].over + 1);
  });

  it('ends an innings after the over limit, opens predictions for the next one, then resets the score', () => {
    const st = createState();
    const balls = stream(200);
    const last = balls.findIndex((b) => b.innings === 2) - 1;
    const events: any[] = [];
    for (const b of balls.slice(0, last + 1)) events.push(...applyBall(st, b));
    expect(st.inningsComplete).toBe(true);
    expect(st.predictInnings).toBe(2);
    expect(st.nextOpenOver).toBe(0);
    expect(events.some((e) => e.type === 'innings_end')).toBe(true);
    applyBall(st, balls[last + 1]);
    expect(st.innings).toBe(2);
    expect(st.inningsComplete).toBe(false);
    expect(st.score.legalBalls).toBe(balls[last + 1].isLegal ? 1 : 0);
  });

  it('reports wickets and the end of an over for screen readers', () => {
    const st = createState();
    const events: any[] = [];
    for (const b of stream(60)) events.push(...applyBall(st, b));
    expect(events.some((e) => e.type === 'wicket' && /Wicket!/.test(e.text))).toBe(true);
    expect(events.some((e) => e.type === 'over' && /End of over/.test(e.text))).toBe(true);
  });
});

describe('applyCommentary', () => {
  it('attaches a line to a known ball and ignores unknown ones', () => {
    const st = createState();
    applyBall(st, stream(1)[0]);
    expect(applyCommentary(st, { seq: 1, text: 'Nice shot.', source: 'ai' })).toBe(true);
    expect(st.feed[0].commentary).toBe('Nice shot.');
    expect(applyCommentary(st, { seq: 99, text: 'x', source: 'ai' })).toBe(false);
  });
});

describe('ballLabel', () => {
  const b = (o: object) => ({ runsBat: 0, extras: 0, extraType: null, wicket: false, ...o });
  it('labels every kind of delivery', () => {
    expect(ballLabel(b({}))).toMatchObject({ short: '•', kind: 'dot' });
    expect(ballLabel(b({ runsBat: 1 }))).toMatchObject({ short: '1', long: '1 run' });
    expect(ballLabel(b({ runsBat: 4 }))).toMatchObject({ short: '4', kind: 'four' });
    expect(ballLabel(b({ runsBat: 6 }))).toMatchObject({ short: '6', kind: 'six' });
    expect(ballLabel(b({ extras: 1, extraType: 'wide' }))).toMatchObject({ short: 'Wd', kind: 'extra' });
    expect(ballLabel(b({ runsBat: 4, extras: 1, extraType: 'noball' }))).toMatchObject({ short: 'Nb+4' });
    expect(ballLabel(b({ extras: 2, extraType: 'bye' }))).toMatchObject({ short: '2B', long: '2 byes' });
    expect(ballLabel(b({ wicket: true }))).toMatchObject({ short: 'W', kind: 'wicket' });
  });
});
