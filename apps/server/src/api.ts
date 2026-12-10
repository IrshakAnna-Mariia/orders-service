import { loadConfig } from './config';
import { createPool } from './db/pool';
import { createLogger } from './lib/logger';
import { createApp } from './app';

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL, 'api');
const db = createPool(config.DATABASE_URL);

// Stateless HTTP process: no timers or in-memory state, so it can run as N instances behind a load balancer.
const server = createApp({
  db,
  logger,
  paymentTtlSeconds: config.PAYMENT_TTL_SECONDS,
  demoRoutes: config.NODE_ENV !== 'production',
}).listen(config.API_PORT, () => {
  logger.info(`API listening on http://localhost:${config.API_PORT}`);
});

const shutdown = (signal: string) => {
  logger.info({ signal }, 'shutting down API');
  server.close(() => void db.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
