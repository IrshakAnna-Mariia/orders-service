import { afterAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import supertest from 'supertest';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import { seed } from '../src/db/seed';

// Integration tests run against the real Postgres test database — never mocked.
const db = createPool(process.env.DATABASE_URL!);
const api = supertest(createApp({ db, logger: pino({ level: 'silent' }) }));
afterAll(() => db.end());

describe('infrastructure', () => {
  it('GET /api/health reports DB connectivity', async () => {
    const res = await api.get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'ok' });
  });

  it('unknown routes return the standard error shape', async () => {
    const res = await api.get('/api/nope');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  it('migrations + seed load the existing customers and products (idempotent)', async () => {
    await seed(db);
    await seed(db);
    const { rows } = await db.query(
      `SELECT (SELECT count(*)::int FROM customers) AS c, (SELECT count(*)::int FROM products) AS p`,
    );
    expect(rows[0].c).toBeGreaterThan(0);
    expect(rows[0].p).toBeGreaterThan(0);
  });
});
