import { setTimeout as sleep } from 'node:timers/promises';
import { loadConfig } from './config';
import { createPool } from './db/pool';
import { runExpirationSweepOnce } from './jobs/expiration';
import { createLogger, type Logger } from './lib/logger';

/**
 * Background worker — a separate process from the API (different workload, scaled independently).
 * Jobs are registered below; each job is a "run once" function wrapped in a loop, so tests can call
 * the single iteration directly. Jobs: expiration sweeper (T-501). Planned: outbox relay (T-601), refunds (T-701).
 */
const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL, 'worker');
const db = createPool(config.DATABASE_URL, 5);
const controller = new AbortController();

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
];
logger.info('worker started');

// Graceful shutdown: let the in-flight iteration finish, then close the pool.
async function shutdown(signal: string) {
  logger.info({ signal }, 'worker shutting down');
  controller.abort();
  await Promise.allSettled(jobs);
  await db.end();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
