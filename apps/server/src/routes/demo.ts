import { Router } from 'express';
import type { DemoCustomerDto } from '@orders-service/shared';
import type { Db } from '../db/pool';

/**
 * Development helpers. Mounted only when NODE_ENV !== 'production' (see api.ts): listing customer emails is
 * exactly what a production API must never do without auth (A-20).
 */
export function demoRouter({ db }: { db: Db }) {
  const router = Router();

  router.get('/customers', async (_req, res) => {
    const { rows } = await db.query<DemoCustomerDto>(
      `SELECT name, email, delivery_country AS "deliveryCountry", order_currency AS "orderCurrency"
       FROM customers ORDER BY name, id LIMIT 20`,
    );
    res.json(rows);
  });

  return router;
}
