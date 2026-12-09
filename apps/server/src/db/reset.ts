import { createPool } from './pool';
import { loadConfig } from '../config';
import { migrate } from './migrate';
import { seed } from './seed';

/** Drops everything and recreates schema + seed. Dev/demo only. */
const config = loadConfig();
if (config.NODE_ENV === 'production') throw new Error('db:reset is disabled in production');
const db = createPool(config.DATABASE_URL);
try {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  const r = await seed(db);
  console.log(`database reset: ${r.customers} customers, ${r.products} products`);
} finally {
  await db.end();
}
