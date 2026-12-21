import type { Ball } from './types';

export type ScoringBall = Pick<Ball, 'runsBat' | 'extras' | 'isLegal' | 'wicket'>;

export interface Score {
  runs: number;
  wickets: number;
  legalBalls: number;
  /** "3.4" means 3 overs and 4 balls. Only legal deliveries count. */
  overs: string;
  /** Runs per over, 2 decimals. 0 until the first legal ball. */
  runRate: number;
}

export function oversDisplay(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

/**
 * The single source of truth for the scoreboard. The UI and the AI "Ask the match"
 * facts both come from here, so a number can never disagree with the scorecard.
 * Pass the balls of ONE innings.
 */
export function computeScore(balls: ScoringBall[]): Score {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  for (const b of balls) {
    runs += b.runsBat + b.extras;
    if (b.wicket) wickets += 1;
    if (b.isLegal) legalBalls += 1;
  }
  const runRate = legalBalls === 0 ? 0 : Math.round(((runs * 6) / legalBalls) * 100) / 100;
  return { runs, wickets, legalBalls, overs: oversDisplay(legalBalls), runRate };
}
