import { createPool } from '../src/db/pool';
import { migrate } from '../src/db/migrate';

/** Recreates the test schema once per test run. Requires a running Postgres with a `orders-service_test` database. */
export default async function setup() {
  const url = process.env.DATABASE_URL!;
  const db = createPool(url, 1);
  try {
    await db.query('DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;');
    await migrate(db, () => undefined);
  } catch (error) {
    throw new Error(
      `Test database not reachable at ${url}. Start it with "docker compose up -d". If Postgres is published on another port (POSTGRES_PORT), set DATABASE_URL in .env or TEST_DATABASE_URL. Cause: ${String(error)}`,
    );
  } finally {
    await db.end();
  }
}
