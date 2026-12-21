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
};

/** Fail fast on boot instead of failing on the first request. */
export function assertConfig(): void {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required');
  if (config.jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
}
