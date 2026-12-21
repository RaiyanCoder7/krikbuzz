import { describe, expect, it } from 'vitest';
import { applyBall, initialState, isInningsOver, nextDelivery, RunBall } from '../src/engine';
import { computeScore } from '../src/scoring';

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const OVERS = 5;
const ball = (o: Partial<RunBall> = {}): RunBall => ({
  runsBat: 0, extras: 0, extraType: null, isLegal: true, wicket: false, ...o,
});

describe('delivery invariants over many simulated innings', () => {
  it('keeps every delivery consistent with the scoring rules', () => {
    const rng = mulberry32(42);
    let s = initialState(1);
    let inningsBalls: ReturnType<typeof nextDelivery>[] = [];
    let completed = 0;

    for (let i = 0; i < 5000; i++) {
      const d = nextDelivery(s, rng);
      // slot numbering matches the state before the ball
      expect(d.over).toBe(Math.floor(s.legalBalls / 6));
      expect(d.ballInOver).toBe(s.legalBalls % 6);
      expect(d.innings).toBe(s.innings);
      // wides and no-balls are never legal and always carry an extra
      if (d.extraType === 'wide' || d.extraType === 'noball') {
        expect(d.isLegal).toBe(false);
        expect(d.extras).toBeGreaterThanOrEqual(1);
      } else {
        expect(d.isLegal).toBe(true);
      }
      if (d.wicket) {
        expect(d.dismissed).toBeTruthy();
        expect(d.isLegal).toBe(true);
      }

      inningsBalls.push(d);
      s = applyBall(s, d);
      if (isInningsOver(s, OVERS)) {
        const score = computeScore(inningsBalls);
        expect(score.legalBalls).toBeLessThanOrEqual(OVERS * 6);
        expect(score.wickets).toBeLessThanOrEqual(10);
        completed += 1;
        inningsBalls = [];
        s = initialState(s.innings + 1);
      }
    }
    expect(completed).toBeGreaterThan(50);
  });

  it('is deterministic for a given seed', () => {
    const run = () => {
      const rng = mulberry32(7);
      let s = initialState(1);
      const out = [];
      for (let i = 0; i < 50; i++) {
        const d = nextDelivery(s, rng);
        out.push(d);
        s = applyBall(s, d);
      }
      return out;
    };
    expect(run()).toEqual(run());
  });
});

describe('applyBall', () => {
  it('counts only legal balls', () => {
    let s = initialState(1);
    s = applyBall(s, ball({ extras: 1, extraType: 'wide', isLegal: false }));
    expect(s.legalBalls).toBe(0);
    s = applyBall(s, ball());
    expect(s.legalBalls).toBe(1);
  });

  it('swaps strike on odd runs and at the end of an over', () => {
    let s = initialState(1); // striker 0, non-striker 1
    s = applyBall(s, ball({ runsBat: 1 }));
    expect([s.striker, s.nonStriker]).toEqual([1, 0]);
    s = applyBall(s, ball({ runsBat: 2 }));
    expect([s.striker, s.nonStriker]).toEqual([1, 0]);
    for (let i = 0; i < 4; i++) s = applyBall(s, ball()); // completes the over (6 legal)
    expect(s.legalBalls).toBe(6);
    expect([s.striker, s.nonStriker]).toEqual([0, 1]);
  });

  it('brings in the next batter on a wicket', () => {
    const s = applyBall(initialState(1), ball({ wicket: true }));
    expect(s.wickets).toBe(1);
    expect(s.striker).toBe(2);
    expect(s.nextBatter).toBe(3);
  });

  it('ends the innings at the over limit or 10 wickets', () => {
    let s = initialState(1);
    for (let i = 0; i < OVERS * 6; i++) s = applyBall(s, ball());
    expect(isInningsOver(s, OVERS)).toBe(true);
    let t = initialState(1);
    for (let i = 0; i < 10; i++) t = applyBall(t, ball({ wicket: true }));
    expect(isInningsOver(t, OVERS)).toBe(true);
  });
});
