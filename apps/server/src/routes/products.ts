import { Router } from 'express';
import { productListQuerySchema, productParamsSchema, productQuerySchema } from '@orders-service/shared';
import type { Db } from '../db/pool';
import { AppError } from '../lib/errors';
import { getProduct, listProducts } from '../services/productService';

/** Read-only catalog (product management is out of scope, brief §6). Invalid input → ZodError → 400 in app.ts. */
export function productsRouter({ db }: { db: Db }) {
  const router = Router();

  router.get('/', async (req, res) => {
    const query = productListQuerySchema.parse(req.query);
    res.json(await listProducts(db, query));
  });

  router.get('/:id', async (req, res) => {
    const { id } = productParamsSchema.parse(req.params);
    const { currency } = productQuerySchema.parse(req.query);
    const product = await getProduct(db, id, currency);
    if (!product) throw new AppError('PRODUCT_NOT_FOUND', 404, 'Product not found');
    res.json(product);
  });

  return router;
}
