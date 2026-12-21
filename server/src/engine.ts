import type { NewBall } from './types';

/**
 * Pure simulation logic: no DB, no timers. Everything here is deterministic given an rng,
 * so it is unit-testable and the simulator can rebuild its state from stored balls after a restart.
 *
 * Numbering: `over` is 0-based (0 = first over). `ballInOver` is the 0-based legal-ball slot
 * the delivery occupies; a wide or no-ball shares the slot of the legal ball that replaces it.
 * `innings` increases forever for the demo match (1, 2, 3...) so (innings, over) never repeats
 * and seq never resets. Odd innings: India bat. Even innings: Australia bat.
 */
export const INDIA = [
  'Arjun Mehta', 'Kabir Rao', 'Vikram Nair', 'Rohan Desai', 'Sameer Joshi', 'Aditya Kulkarni',
  'Nikhil Iyer', 'Dev Malhotra', 'Harsh Pandey', 'Yash Thakur', 'Imran Qureshi',
];
export const AUSTRALIA = [
  'Jack Harrison', 'Liam Cooper', 'Noah Bennett', 'Ethan Walsh', 'Oscar Reid', 'Lachlan Fraser',
  'Mason Clarke', 'Cooper Hayes', 'Hugo Sinclair', 'Archie Dunn', 'Finn Gallagher',
];

export const battingSquad = (innings: number) => (innings % 2 === 1 ? INDIA : AUSTRALIA);
export const bowlingSquad = (innings: number) => (innings % 2 === 1 ? AUSTRALIA : INDIA);

export interface SimState {
  innings: number;
  legalBalls: number;
  wickets: number;
  striker: number; // index into the batting squad
  nonStriker: number;
  nextBatter: number;
}

export type RunBall = Pick<NewBall, 'runsBat' | 'extras' | 'extraType' | 'isLegal' | 'wicket'>;

export function initialState(innings: number): SimState {
  return { innings, legalBalls: 0, wickets: 0, striker: 0, nonStriker: 1, nextBatter: 2 };
}

export function isInningsOver(s: SimState, oversPerInnings: number): boolean {
  return s.legalBalls >= oversPerInnings * 6 || s.wickets >= 10;
}

/** State after one delivery. Also used to rebuild state from the balls table on restart. */
export function applyBall(s: SimState, b: RunBall): SimState {
  let { striker, nonStriker, nextBatter, wickets, legalBalls } = s;
  const batterRan = b.runsBat + (b.extraType === 'bye' || b.extraType === 'legbye' ? b.extras : 0);
  if (b.isLegal) legalBalls += 1;
  if (b.wicket) {
    wickets += 1;
    striker = nextBatter;
    nextBatter += 1;
  } else if (batterRan % 2 === 1) {
    [striker, nonStriker] = [nonStriker, striker];
  }
  if (b.isLegal && legalBalls % 6 === 0) [striker, nonStriker] = [nonStriker, striker];
  return { innings: s.innings, legalBalls, wickets, striker, nonStriker, nextBatter };
}

const pick = <T>(arr: T[], rng: () => number): T => arr[Math.floor(rng() * arr.length) % arr.length];

/** Weights (percent): dot 32, 1s 26, 2s 8, 3s 1, 4s 11, 6s 6, wide 5, no-ball 3, bye 1, leg-bye 2, wicket 5. */
export function nextDelivery(s: SimState, rng: () => number = Math.random): NewBall {
  const batting = battingSquad(s.innings);
  const bowling = bowlingSquad(s.innings);
  const over = Math.floor(s.legalBalls / 6);
  const base: NewBall = {
    innings: s.innings,
    over,
    ballInOver: s.legalBalls % 6,
    batter: batting[s.striker % 11],
    bowler: bowling[6 + (over % 5)],
    runsBat: 0,
    extras: 0,
    extraType: null,
    isLegal: true,
    wicket: false,
    wicketKind: null,
    dismissed: null,
  };
  const r = rng() * 100;
  if (r < 32) return base;
  if (r < 58) return { ...base, runsBat: 1 };
  if (r < 66) return { ...base, runsBat: 2 };
  if (r < 67) return { ...base, runsBat: 3 };
  if (r < 78) return { ...base, runsBat: 4 };
  if (r < 84) return { ...base, runsBat: 6 };
  if (r < 89) return { ...base, extras: 1, extraType: 'wide', isLegal: false };
  if (r < 92) return { ...base, runsBat: pick([0, 0, 1, 4, 6], rng), extras: 1, extraType: 'noball', isLegal: false };
  if (r < 93) return { ...base, extras: 1, extraType: 'bye' };
  if (r < 95) return { ...base, extras: 1, extraType: 'legbye' };
  return {
    ...base,
    wicket: true,
    wicketKind: pick(['bowled', 'caught', 'lbw', 'caught', 'run out'], rng),
    dismissed: batting[s.striker % 11],
  };
}
