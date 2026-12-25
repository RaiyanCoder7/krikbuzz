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
  // The demo match never ends: keep only this many of its latest balls so the database stays small.
  retentionBalls: Number(process.env.RETENTION_BALLS ?? 10000),
  // LLM. provider: gemini | groq | openrouter | openai. Leave LLM_API_KEY empty to run without AI
  // (commentary then uses templates, Ask uses its rule router, moderation uses the local filter).
  llmProvider: (process.env.LLM_PROVIDER ?? '').toLowerCase(),
  llmApiKey: process.env.LLM_API_KEY ?? '',
  llmModel: process.env.LLM_MODEL ?? '',
  llmBaseUrl: process.env.LLM_BASE_URL ?? '',
  llmRpm: Number(process.env.LLM_RPM ?? 10), // set to your provider's real requests-per-minute limit
  llmTimeoutMs: Number(process.env.LLM_TIMEOUT_MS ?? 4000),
};

/** Fail fast on boot instead of failing on the first request. */
export function assertConfig(): void {
  if (!config.databaseUrl) throw new Error('DATABASE_URL is required');
  if (config.jwtSecret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
  if (config.ballIntervalMs >= 3000) console.warn('BALL_INTERVAL_MS should be below 3000 (brief: a ball at least every 3s)');
}
