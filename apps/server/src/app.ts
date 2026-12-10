import express, { type ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import type { ApiErrorBody, HealthDto } from '@orders-service/shared';
import type { Db } from './db/pool';
import type { Logger } from './lib/logger';
import { AppError } from './lib/errors';
import { customersRouter } from './routes/customers';
import { demoRouter } from './routes/demo';
import { ordersRouter } from './routes/orders';
import { productsRouter } from './routes/products';
import { SimulatedGateway, type PaymentGateway } from './services/paymentGateway';

export interface AppDeps {
  db: Db;
  logger: Logger;
  /** Payment deadline after order creation (config PAYMENT_TTL_SECONDS). */
  paymentTtlSeconds?: number;
  /** Max lock wait in order creation before 503 SERVICE_BUSY (default 5000 ms; lowered in tests). */
  lockTimeoutMs?: number;
  /** Mount /api/demo/* helpers (quick-pick demo customers). api.ts enables it only when NODE_ENV !== 'production'. */
  demoRoutes?: boolean;
  /** Payment provider; the simulation by default (brief §7.2). */
  paymentGateway?: PaymentGateway;
}

/** Builds the Express app without listening — used by api.ts and by supertest in tests. */
export function createApp({
  db,
  logger,
  paymentTtlSeconds = 600,
  lockTimeoutMs,
  paymentGateway = new SimulatedGateway(),
  demoRoutes = false,
}: AppDeps) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () =>
      logger.info(
        { method: req.method, url: req.originalUrl, status: res.statusCode, ms: Date.now() - start },
        'request',
      ),
    );
    next();
  });

  const api = express.Router();

  api.get('/health', async (_req, res) => {
    await db.query('SELECT 1');
    const body: HealthDto = { status: 'ok', db: 'ok' };
    res.json(body);
  });

  api.use('/products', productsRouter({ db }));
  api.use('/customers', customersRouter({ db }));
  if (demoRoutes) api.use('/demo', demoRouter({ db }));
  api.use('/orders', ordersRouter({ db, logger, paymentTtlSeconds, lockTimeoutMs, paymentGateway }));
  // Further feature routers are mounted here per ticket, e.g. api.use('/orders', ordersRouter(deps))

  app.use('/api', api);
  app.use((_req, _res, next) => next(new AppError('NOT_FOUND', 404, 'Route not found')));

  const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
    let status = 500;
    let body: ApiErrorBody = { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } };
    if (err instanceof AppError) {
      status = err.status;
      body = { error: { code: err.code, message: err.message, details: err.details } };
    } else if (err instanceof ZodError) {
      status = 400;
      body = { error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: err.flatten() } };
    } else if (err?.type === 'entity.parse.failed') {
      status = 400;
      body = { error: { code: 'VALIDATION_ERROR', message: 'Malformed JSON body' } };
    } else {
      logger.error({ err, url: req.originalUrl }, 'unhandled error');
    }
    res.status(status).json(body);
  };
  app.use(errorHandler);

  return app;
}
