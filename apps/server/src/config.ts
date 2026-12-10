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
  /** Unpaid orders expire this long after creation (brief §7.2: 10 minutes). Lower it for demos, e.g. 30. */
  PAYMENT_TTL_SECONDS: z.coerce.number().int().min(1).max(86_400).default(600),
  /** Expiration sweeper (T-501): how often it runs, i.e. the maximum lag after a deadline (A-21 hides it in the API). */
  EXPIRATION_SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(5_000),
  /** Orders expired per transaction; one sweep runs batches until it has caught up. */
  EXPIRATION_BATCH_SIZE: z.coerce.number().int().min(1).max(10_000).default(100),
  /** Outbox relay (T-601): poll interval, claim size, lease, retries with exponential backoff + jitter. */
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(1_000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(1_000).default(10),
  OUTBOX_LEASE_MS: z.coerce.number().int().positive().default(30_000),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(100).default(5),
  OUTBOX_BACKOFF_BASE_MS: z.coerce.number().int().positive().default(2_000),
  OUTBOX_BACKOFF_MAX_MS: z.coerce.number().int().positive().default(300_000),
  /** Demo: share of email sends that fail with a temporary error (0..1), to show retries and dead-lettering. */
  EMAIL_FAILURE_RATE: z.coerce.number().min(0).max(1).default(0),
  EMAIL_FROM: z.string().default('Orders <orders@example.com>'),
  /** Simulated refund provider (T-701): share of refunds declined (0..1), and a delay to make 'refund_pending' visible. */
  REFUND_DECLINE_RATE: z.coerce.number().min(0).max(1).default(0),
  REFUND_DELAY_MS: z.coerce.number().int().min(0).max(60_000).default(0),
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}
