import type { Db } from '../db/pool';
import { isPermanentMailError } from '../email/mailer';
import type { Logger } from '../lib/logger';

// T-601 outbox relay (brief §7.3). Events are written in the same transaction as the business change (e.g. the
// payment); this relay delivers them afterwards, at least once, with retries — so a slow or broken mail server
// never delays or undoes a payment, and no notification is lost.
//
// Lease without an extra column (002_orders.sql): for 'processing' rows, next_attempt_at is the lease expiry;
// `attempts` is the fencing token — a worker may only finish the event at the attempt number it claimed.

export interface OutboxEvent {
  id: string;
  type: string;
  orderId: string | null;
  payload: unknown;
  /** Attempt number of this claim (1 = first try). */
  attempts: number;
}

export type OutboxHandler = (event: OutboxEvent) => Promise<void>;
export type OutboxHandlers = Record<string, OutboxHandler>;

export interface ClaimOptions {
  batchSize?: number;
  /** How long a claim is exclusive; past it, a crashed or stuck worker's events are claimed again. */
  leaseMs?: number;
}

export interface OutboxRelayOptions extends ClaimOptions {
  handlers: OutboxHandlers;
  /**
   * Per event type: runs before an event is dead-lettered, to undo business state that would otherwise stay stuck
   * (e.g. a refund left in refund_pending). If the hook fails, the event is retried instead of going dead.
   */
  deadLetterHooks?: OutboxHandlers;
  maxAttempts?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** Injected for deterministic tests. */
  random?: () => number;
  logger?: Logger;
}

export interface OutboxBatchResult {
  claimed: number;
  done: string[];
  retried: string[];
  dead: string[];
}

/**
 * Claims due events: pending ones whose retry time has come, and processing ones whose lease expired.
 * SKIP LOCKED: concurrent relays never claim the same row; each statement commits on its own, so no lock is
 * held while handlers run.
 */
export async function claimOutboxBatch(
  db: Db,
  { batchSize = 10, leaseMs = 30_000 }: ClaimOptions = {},
): Promise<OutboxEvent[]> {
  const { rows } = await db.query<{
    id: string;
    type: string;
    order_id: string | null;
    payload: unknown;
    attempts: number;
  }>(
    `UPDATE outbox_events
     SET status = 'processing', attempts = attempts + 1,
         next_attempt_at = now() + $2::bigint * interval '1 millisecond'
     WHERE id IN (
       SELECT id FROM outbox_events
       WHERE status IN ('pending', 'processing') AND next_attempt_at <= now()
       ORDER BY next_attempt_at
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     RETURNING id, type, order_id, payload, attempts`,
    [batchSize, leaseMs],
  );
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    orderId: r.order_id,
    payload: r.payload,
    attempts: r.attempts,
  }));
}

/** Exponential backoff with jitter: min(base × 2^(attempt−1), max) plus up to 25% extra, so retries spread out. */
export function backoffMs(
  attempt: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const delay = Math.min(baseMs * 2 ** (attempt - 1), maxMs);
  return Math.round(delay + delay * 0.25 * random());
}

/** Marks a claimed event done; false if the lease was lost (another relay re-claimed it after expiry). */
export async function completeOutboxEvent(db: Db, event: OutboxEvent): Promise<boolean> {
  const res = await db.query(
    `UPDATE outbox_events SET status = 'done', processed_at = now(), last_error = NULL
     WHERE id = $1 AND status = 'processing' AND attempts = $2`,
    [event.id, event.attempts],
  );
  return res.rowCount === 1;
}

/** Schedules a retry, or dead-letters the event; false if the lease was lost. */
async function failOutboxEvent(
  db: Db,
  event: OutboxEvent,
  outcome: { dead: boolean; retryInMs: number; error: string },
): Promise<boolean> {
  const res = await db.query(
    `UPDATE outbox_events
     SET status = CASE WHEN $3 THEN 'dead' ELSE 'pending' END,
         next_attempt_at = now() + $4::bigint * interval '1 millisecond',
         processed_at = CASE WHEN $3 THEN now() END,
         last_error = $5
     WHERE id = $1 AND status = 'processing' AND attempts = $2`,
    [
      event.id,
      event.attempts,
      outcome.dead,
      outcome.dead ? 0 : outcome.retryInMs,
      outcome.error.slice(0, 1000),
    ],
  );
  return res.rowCount === 1;
}

/** One relay iteration: claim a batch, run each event's handler, record the outcome. */
export async function processOutboxBatchOnce(
  db: Db,
  {
    handlers,
    deadLetterHooks = {},
    maxAttempts = 5,
    backoffBaseMs = 2_000,
    backoffMaxMs = 300_000,
    random = Math.random,
    logger,
    ...claim
  }: OutboxRelayOptions,
): Promise<OutboxBatchResult> {
  const events = await claimOutboxBatch(db, claim);
  const result: OutboxBatchResult = {
    claimed: events.length,
    done: [],
    retried: [],
    dead: [],
  };

  for (const event of events) {
    const log = logger?.child({
      job: 'outbox',
      eventId: event.id,
      type: event.type,
      orderId: event.orderId,
      attempt: event.attempts,
    });
    const fail = async (error: string, dead: boolean) => {
      const hook = deadLetterHooks[event.type];
      if (dead && hook) {
        try {
          await hook(event);
        } catch (err) {
          // Business state not repaired yet: keep the event alive and try again later.
          dead = false;
          error = `${error}; dead-letter hook failed: ${err instanceof Error ? err.message : String(err)}`;
          log?.error({ error }, 'dead-letter hook failed, event kept for retry');
        }
      }
      const retryInMs = backoffMs(event.attempts, backoffBaseMs, backoffMaxMs, random);
      if (!(await failOutboxEvent(db, event, { dead, retryInMs, error }))) {
        log?.warn('lease lost before recording the failure; another relay owns the event now');
        return;
      }
      if (dead) {
        result.dead.push(event.id);
        log?.error({ error }, 'outbox event dead');
      } else {
        result.retried.push(event.id);
        log?.warn({ error, retryInMs }, 'outbox event failed, will retry');
      }
    };

    // Re-claimed after a crash during the final attempt: don't try again (it may even have been sent).
    if (event.attempts > maxAttempts) {
      await fail('lease expired after the final attempt', true);
      continue;
    }
    const handler = handlers[event.type];
    if (!handler) {
      await fail(`no handler for event type "${event.type}"`, true);
      continue;
    }

    try {
      await handler(event);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await fail(message, isPermanentMailError(err) || event.attempts >= maxAttempts);
      continue;
    }
    if (await completeOutboxEvent(db, event)) {
      result.done.push(event.id);
      log?.info('outbox event done');
    } else {
      // At-least-once: the side effect happened, but our lease expired and another relay re-claimed it.
      log?.warn('lease lost after the handler ran; the event may be delivered twice (same Message-ID)');
    }
  }
  return result;
}
