import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Pick up DATABASE_URL (host/port/credentials) from the repo-root .env, like the other server scripts do.
const rootEnv = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

// Integration tests run against a real Postgres database (`orders-service_test`), never against mocks.
// Default: same server as DATABASE_URL, with the database name swapped for `orders-service_test`.
function defaultTestUrl(): string {
  const url = new URL(process.env.DATABASE_URL ?? 'postgres://orders-service:orders-service@localhost:5432/orders-service');
  url.pathname = '/orders-service_test';
  return url.toString();
}

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? defaultTestUrl();
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';

export default defineConfig({
  test: {
    // all files share one database -> run files sequentially
    fileParallelism: false,
    globalSetup: ['./test/globalSetup.ts'],
    testTimeout: 15_000,
  },
});
