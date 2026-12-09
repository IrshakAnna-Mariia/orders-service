import { z } from 'zod';

/** All configuration comes from env vars (validated at startup). See .env.example. */
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z
    .string()
    .url()
    .default('postgres://orders-service:orders-service@localhost:5432/orders-service'),
  API_PORT: z.coerce.number().int().positive().default(3000),
  /** Interval of the example worker job. Real jobs (expiration sweeper, outbox relay) come with their tickets. */
  /** Unpaid orders expire this long after creation (brief §7.2: 10 minutes). Lower it for demos, e.g. 30. */
  PAYMENT_TTL_SECONDS: z.coerce.number().int().min(1).max(86_400).default(600),
  WORKER_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().positive().default(10_000),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
