import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from './config';
import { createPool } from './db/pool';
import { FlakyMailer, NodemailerMailer, type Mailer } from './email/mailer';
import { runExpirationSweepOnce } from './jobs/expiration';
import { processOutboxBatchOnce } from './jobs/outbox';
import { createDeadLetterHooks, createOutboxHandlers } from './jobs/outboxHandlers';
import { SimulatedRefundGateway } from './services/refundGateway';
import { createLogger, type Logger } from './lib/logger';

/**
 * Background worker — a separate process from the API (different workload, scaled independently).
 * Jobs are registered below; each job is a "run once" function wrapped in a loop, so tests can call
 * the single iteration directly. Jobs: expiration sweeper (T-501), outbox relay (T-601) incl. refund processing (T-701).
 */
const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL, 'worker');
const db = createPool(config.DATABASE_URL, 5);
const controller = new AbortController();
const smtp = new NodemailerMailer({ host: config.SMTP_HOST, port: config.SMTP_PORT }, config.EMAIL_FROM);
const mailer: Mailer =
  config.EMAIL_FAILURE_RATE > 0 ? new FlakyMailer(smtp, config.EMAIL_FAILURE_RATE) : smtp;
const refundGateway = new SimulatedRefundGateway({
  declineRate: config.REFUND_DECLINE_RATE,
  delayMs: config.REFUND_DELAY_MS,
});
const outboxHandlers = createOutboxHandlers({ db, mailer, refundGateway, logger });
const deadLetterHooks = createDeadLetterHooks({ db, logger });

/** Runs `job` every `intervalMs` until shutdown. A failing iteration is logged and never kills the loop. */
async function loop(name: string, intervalMs: number, job: () => Promise<void>, log: Logger) {
  while (!controller.signal.aborted) {
    try {
      await job();
    } catch (err) {
      log.error({ err, job: name }, 'job iteration failed');
    }
    await sleep(intervalMs, undefined, { signal: controller.signal }).catch(() => undefined);
  }
  log.info({ job: name }, 'job loop stopped');
}

const jobs = [
  // Brief §7.2: unpaid orders expire after the deadline, independent of any customer activity.
  loop(
    'expiration',
    config.EXPIRATION_SWEEP_INTERVAL_MS,
    async () => {
      await runExpirationSweepOnce(db, { batchSize: config.EXPIRATION_BATCH_SIZE, logger });
    },
    logger,
  ),
  // Brief §7.3: confirmation emails after commit, at least once, retried with backoff, dead after max attempts.
  loop(
    'outbox',
    config.OUTBOX_POLL_INTERVAL_MS,
    async () => {
      await processOutboxBatchOnce(db, {
        handlers: outboxHandlers,
        deadLetterHooks,
        batchSize: config.OUTBOX_BATCH_SIZE,
        leaseMs: config.OUTBOX_LEASE_MS,
        maxAttempts: config.OUTBOX_MAX_ATTEMPTS,
        backoffBaseMs: config.OUTBOX_BACKOFF_BASE_MS,
        backoffMaxMs: config.OUTBOX_BACKOFF_MAX_MS,
        logger,
      });
    },
    logger,
  ),
];
logger.info('worker started');

// Graceful shutdown: let the in-flight iteration finish, then close the pool.
async function shutdown(signal: string) {
  logger.info({ signal }, 'worker shutting down');
  controller.abort();
  await Promise.allSettled(jobs);
  smtp.close();
  await db.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
