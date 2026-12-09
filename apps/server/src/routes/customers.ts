import { Router } from 'express';
import { customerLookupSchema } from '@orders-service/shared';
import type { Db } from '../db/pool';
import { AppError } from '../lib/errors';
import { lookupCustomer } from '../services/customerService';

/**
 * Session-less identification by email (no auth in scope — documented production gap).
 * POST keeps the email out of URLs and access logs; the email is never logged.
 */
export function customersRouter({ db }: { db: Db }) {
  const router = Router();

  router.post('/lookup', async (req, res) => {
    const { email } = customerLookupSchema.parse(req.body);
    const customer = await lookupCustomer(db, email);
    if (!customer)
      throw new AppError('CUSTOMER_NOT_FOUND', 404, "We couldn't find a customer with this email");
    res.json(customer);
  });

  return router;
}
