import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? '',
  databaseSsl: process.env.DATABASE_SSL === 'true',
  get jwtSecret(): string {
    return process.env.JWT_SECRET ?? '';
  },
  jwtExpiresIn: '7d',
  adminEmail: process.env.ADMIN_EMAIL ?? '',
  adminPassword: process.env.ADMIN_PASSWORD ?? '',
  // Simulator. The brief says "at least one ball every 3 seconds", so stay under 3000.
  ballIntervalMs: Number(process.env.BALL_INTERVAL_MS ?? 2500),
  oversPerInnings: Number(process.env.OVERS_PER_INNINGS ?? 5),
  runDemoSimulator: process.env.RUN_SIMULATOR !== 'false',
};

/** Fail fast on boot instead of failing on the first request. */
export function assertConfig(): void {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required');
  if (config.jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
  if (config.ballIntervalMs >= 3000) console.warn('BALL_INTERVAL_MS should be below 3000 (brief: a ball at least every 3s)');
}
