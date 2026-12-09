-- 003_order_request_hash.sql — Idempotency (T-302): a replayed Idempotency-Key must carry the same request.
-- sha256 of the normalised request body; same key + different hash → 422 IDEMPOTENCY_KEY_REUSED
-- instead of silently returning an order for a different cart.

ALTER TABLE orders ADD COLUMN idempotency_request_hash text NULL;

-- A key without its request hash could never be checked on replay.
ALTER TABLE orders ADD CONSTRAINT orders_idempotency_hash_with_key
  CHECK ((idempotency_key IS NULL) = (idempotency_request_hash IS NULL));
