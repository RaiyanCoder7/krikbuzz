export type Role = 'fan' | 'admin';

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: Role;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye' | null;

/** The shape sent over REST and WebSocket. */
export interface Ball {
  seq: number;
  matchId: string;
  innings: number;
  over: number;
  ballInOver: number;
  batter: string;
  bowler: string;
  runsBat: number;
  extras: number;
  extraType: ExtraType;
  isLegal: boolean;
  wicket: boolean;
  wicketKind: string | null;
  dismissed: string | null;
  commentary: string | null;
  createdAt: string;
}

export type NewBall = Omit<Ball, 'seq' | 'matchId' | 'commentary' | 'createdAt'>;
