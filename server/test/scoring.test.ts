import { describe, expect, it } from 'vitest';
import { computeScore, oversDisplay, ScoringBall } from '../src/scoring';

const ball = (o: Partial<ScoringBall> = {}): ScoringBall => ({
  runsBat: 0, extras: 0, isLegal: true, wicket: false, ...o,
});

describe('computeScore', () => {
  it('handles an empty innings', () => {
    expect(computeScore([])).toEqual({ runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 });
  });

  it('counts a maiden over: 6 dots = 1.0 overs, 0 runs', () => {
    const s = computeScore(Array.from({ length: 6 }, () => ball()));
    expect(s).toMatchObject({ runs: 0, overs: '1.0', runRate: 0 });
  });

  it('a wide adds runs but is not a legal ball', () => {
    const s = computeScore([ball({ runsBat: 1 }), ball({ extras: 1, isLegal: false })]);
    expect(s.runs).toBe(2);
    expect(s.legalBalls).toBe(1);
    expect(s.overs).toBe('0.1');
  });

  it('a no-ball hit for four = 1 extra + 4 bat runs, not legal', () => {
    const s = computeScore([ball({ runsBat: 4, extras: 1, isLegal: false })]);
    expect(s.runs).toBe(5);
    expect(s.legalBalls).toBe(0);
    expect(s.overs).toBe('0.0');
  });

  it('byes and leg byes are legal balls and add runs', () => {
    const s = computeScore([ball({ extras: 2 }), ball({ extras: 1 })]);
    expect(s).toMatchObject({ runs: 3, legalBalls: 2 });
  });

  it('counts wickets', () => {
    const s = computeScore([ball({ wicket: true }), ball(), ball({ wicket: true })]);
    expect(s.wickets).toBe(2);
  });

  it('computes run rate per over to 2 decimals', () => {
    // 10 runs off 4 legal balls = 15.00 per over
    const s = computeScore([ball({ runsBat: 6 }), ball({ runsBat: 4 }), ball(), ball()]);
    expect(s.runRate).toBe(15);
    // 7 runs off 5 balls = 8.4
    const t = computeScore([ball({ runsBat: 4 }), ball({ runsBat: 3 }), ball(), ball(), ball()]);
    expect(t.runRate).toBe(8.4);
  });

  it('rolls over after 6 legal balls even with extras in between', () => {
    const balls = [
      ...Array.from({ length: 5 }, () => ball()),
      ball({ extras: 1, isLegal: false }),
      ball(),
    ];
    expect(computeScore(balls).overs).toBe('1.0');
  });
});

describe('oversDisplay', () => {
  it('formats overs.balls', () => {
    expect(oversDisplay(0)).toBe('0.0');
    expect(oversDisplay(23)).toBe('3.5');
    expect(oversDisplay(120)).toBe('20.0');
  });
});
