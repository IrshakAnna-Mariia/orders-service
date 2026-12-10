import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, describe, expect, it } from 'vitest';
import pino from 'pino';
import supertest from 'supertest';
import type { OrderDto } from '@orders-service/shared';
import { createApp } from '../src/app';
import { createPool } from '../src/db/pool';
import { FlakyMailer, NodemailerMailer, type MailMessage, type Mailer } from '../src/email/mailer';
import { messageIdFor } from '../src/email/orderConfirmation';
import {
  backoffMs,
  claimOutboxBatch,
  completeOutboxEvent,
  processOutboxBatchOnce,
  type OutboxRelayOptions,
} from '../src/jobs/outbox';
import { createOutboxHandlers } from '../src/jobs/outboxHandlers';
import { createCoupon, createCustomer, createProduct } from './helpers/fixtures';

// T-601 outbox relay against the real test database (never mocked); the mail transport is a fake except in the
// Mailpit test. The relay claims EVERY due event in the database (other test files leave order.paid events
// behind), so assertions only look at this file's own events.
const db = createPool(process.env.DATABASE_URL!, 20);
const api = supertest(createApp({ db, logger: pino({ level: 'silent' }), paymentTtlSeconds: 600 }));
afterAll(() => db.end());

/** Records sends; can be slowed down or made to fail. */
class FakeMailer implements Mailer {
  sent: MailMessage[] = [];
  constructor(private readonly opts: { delayMs?: number; failWith?: () => unknown } = {}) {}
  async send(message: MailMessage) {
    if (this.opts.delayMs) await sleep(this.opts.delayMs);
    if (this.opts.failWith) throw this.opts.failWith();
    this.sent.push(message);
  }
  sentFor(eventId: string) {
    return this.sent.filter((m) => m.messageId === messageIdFor(eventId));
  }
}

const temporaryFailure = () => Object.assign(new Error('SMTP connection refused'), { code: 'ECONNREFUSED' });

const relay = (mailer: Mailer, opts: Partial<OutboxRelayOptions> = {}) =>
  processOutboxBatchOnce(db, {
    handlers: createOutboxHandlers({ db, mailer }),
    batchSize: 50,
    random: () => 0.5,
    ...opts,
  });

/** Runs the relay until a pass claims nothing (drains everything due). */
async function drain(mailer: Mailer, opts: Partial<OutboxRelayOptions> = {}) {
  for (let i = 0; i < 50; i++) if ((await relay(mailer, opts)).claimed === 0) return;
  throw new Error('outbox did not drain');
}

/** A paid order (1 × 1005 net with a 10% coupon, GB) and the id of its order.paid event. */
async function paidOrder() {
  const customer = await createCustomer(db);
  const product = await createProduct(db, { gbp: 1005, name: 'Desk Lamp' });
  const coupon = await createCoupon(db, customer.id);
  const placed = await api.post('/api/orders').send({
    email: customer.email,
    items: [{ productId: product, quantity: 1 }],
    couponCode: coupon.code,
  });
  const order = placed.body as OrderDto;
  const paid = await api
    .post(`/api/orders/${order.id}/payments`)
    .set('Idempotency-Key', randomUUID())
    .send({ outcome: 'success' });
  expect(paid.status).toBe(201);
  const { rows } = await db.query<{ id: string }>(`SELECT id FROM outbox_events WHERE order_id = $1`, [
    order.id,
  ]);
  return { customer, order, eventId: rows[0]!.id };
}

async function eventRow(eventId: string) {
  const { rows } = await db.query(
    `SELECT status, attempts, last_error, processed_at,
            extract(epoch FROM next_attempt_at - now()) * 1000 AS due_in_ms
     FROM outbox_events WHERE id = $1`,
    [eventId],
  );
  return rows[0] as {
    status: string;
    attempts: number;
    last_error: string | null;
    processed_at: Date | null;
    due_in_ms: number;
  };
}

/** Makes a scheduled retry due now (instead of waiting for the backoff). */
const makeDue = (eventId: string) =>
  db.query(`UPDATE outbox_events SET next_attempt_at = now() WHERE id = $1`, [eventId]);

describe('outbox relay — delivery', () => {
  it('success → done; one email from the order snapshot, Message-ID = event id', async () => {
    const { customer, order, eventId } = await paidOrder();
    const mailer = new FakeMailer();

    await drain(mailer);

    expect(await eventRow(eventId)).toMatchObject({
      status: 'done',
      attempts: 1,
      last_error: null,
    });
    expect((await eventRow(eventId)).processed_at).not.toBeNull();
    const [email, ...more] = mailer.sentFor(eventId);
    expect(more).toEqual([]);
    expect(email).toMatchObject({
      to: customer.email,
      messageId: `<${eventId}@orders-service.local>`,
    });
    // 1005 net, 10% coupon: discount 100.5 → 101, net 904, VAT 180.8 → 181, total 1085.
    expect(email!.subject).toBe(`Order ${order.id.slice(0, 8).toUpperCase()} confirmed: £10.85`);
    expect(email!.text).toContain('Desk Lamp × 1 @ £10.05, discount -£1.01, VAT £1.81: £10.85');
    expect(email!.text).toContain('Subtotal (excl. VAT): £10.05');
    expect(email!.text).toContain('VAT 20%: £1.81');
    expect(email!.text).toContain('Total: £10.85');
    expect(email!.html).toContain('Desk Lamp');

    const details = (await api.get(`/api/orders/${order.id}`)).body as OrderDto;
    expect(details.notifications).toEqual([
      {
        type: 'order.paid',
        status: 'done',
        attempts: 1,
        createdAt: expect.any(String),
        processedAt: expect.any(String),
      },
    ]);
  });

  it('a done event is never claimed or sent again', async () => {
    const { eventId } = await paidOrder();
    const mailer = new FakeMailer();
    await drain(mailer);
    await drain(mailer);
    expect(mailer.sentFor(eventId)).toHaveLength(1);
  });

  it('delivers through real SMTP to Mailpit, findable by its Message-ID', async () => {
    const { customer, eventId } = await paidOrder();
    const smtp = new NodemailerMailer(
      { host: process.env.SMTP_HOST ?? 'localhost', port: 1025 },
      'Orders <orders@example.com>',
    );
    try {
      await drain(smtp);
    } finally {
      smtp.close();
    }
    expect((await eventRow(eventId)).status).toBe('done');

    const mailpit = process.env.MAILPIT_API ?? 'http://localhost:8025';
    let found: {
      MessageID: string;
      To: { Address: string }[];
      Subject: string;
    }[] = [];
    for (let i = 0; i < 20 && found.length === 0; i++) {
      const res = await fetch(
        `${mailpit}/api/v1/search?query=${encodeURIComponent(`message-id:${eventId}@orders-service.local`)}`,
      );
      found = ((await res.json()) as { messages: typeof found }).messages;
      if (!found.length) await sleep(100);
    }
    expect(found).toHaveLength(1);
    expect(found[0]!.To[0]!.Address).toBe(customer.email);
    expect(found[0]!.Subject).toContain('£10.85');
  });
});

describe('outbox relay — failures and retries', () => {
  it('failure → pending, attempts 1, next_attempt_at in the future (backoff + jitter), error recorded', async () => {
    const { eventId } = await paidOrder();
    const mailer = new FakeMailer({ failWith: temporaryFailure });

    const result = await relay(mailer, { backoffBaseMs: 2_000 });

    expect(result.retried).toContain(eventId);
    const row = await eventRow(eventId);
    expect(row).toMatchObject({
      status: 'pending',
      attempts: 1,
      processed_at: null,
    });
    expect(row.last_error).toContain('SMTP connection refused');
    // attempt 1: 2000 ms + 25% × random(0.5) = 2250 ms from the failure
    expect(row.due_in_ms).toBeGreaterThan(2_000);
    expect(row.due_in_ms).toBeLessThanOrEqual(2_250);
  });

  it('a scheduled retry is not claimed before it is due', async () => {
    const { eventId } = await paidOrder();
    await relay(new FakeMailer({ failWith: temporaryFailure }));
    const ok = new FakeMailer();

    await drain(ok);
    expect(ok.sentFor(eventId)).toEqual([]);
    expect(await eventRow(eventId)).toMatchObject({
      status: 'pending',
      attempts: 1,
    });

    await makeDue(eventId);
    await drain(ok);
    expect(ok.sentFor(eventId)).toHaveLength(1);
    expect(await eventRow(eventId)).toMatchObject({
      status: 'done',
      attempts: 2,
    });
  });

  it('max attempts → dead; the order stays paid; a dead event is never retried', async () => {
    const { order, eventId } = await paidOrder();
    const failing = new FakeMailer({ failWith: temporaryFailure });

    for (let attempt = 1; attempt <= 5; attempt++) {
      const result = await relay(failing, { maxAttempts: 5 });
      expect(attempt < 5 ? result.retried : result.dead).toContain(eventId);
      await makeDue(eventId);
    }

    const row = await eventRow(eventId);
    expect(row).toMatchObject({ status: 'dead', attempts: 5 });
    expect(row.processed_at).not.toBeNull();
    const { rows } = await db.query(`SELECT payment_status, order_status FROM orders WHERE id = $1`, [
      order.id,
    ]);
    expect(rows[0]).toEqual({
      payment_status: 'paid',
      order_status: 'confirmed',
    });

    const ok = new FakeMailer();
    await drain(ok);
    expect(ok.sentFor(eventId)).toEqual([]);
    expect((await eventRow(eventId)).attempts).toBe(5);
  });

  it('a permanent SMTP error (5xx) → dead on the first attempt', async () => {
    const { eventId } = await paidOrder();
    const mailer = new FakeMailer({
      failWith: () =>
        Object.assign(new Error('550 mailbox unavailable'), {
          responseCode: 550,
        }),
    });
    const result = await relay(mailer);
    expect(result.dead).toContain(eventId);
    expect(await eventRow(eventId)).toMatchObject({
      status: 'dead',
      attempts: 1,
    });
  });

  it('EMAIL_FAILURE_RATE=1 (FlakyMailer) → dead after max attempts, order still paid', async () => {
    const { order, eventId } = await paidOrder();
    const inner = new FakeMailer();
    const flaky = new FlakyMailer(inner, 1);
    for (let attempt = 1; attempt <= 5; attempt++) {
      await relay(flaky, { maxAttempts: 5 });
      await makeDue(eventId);
    }
    expect(await eventRow(eventId)).toMatchObject({
      status: 'dead',
      attempts: 5,
    });
    expect(inner.sentFor(eventId)).toEqual([]);
    const { rows } = await db.query(`SELECT payment_status FROM orders WHERE id = $1`, [order.id]);
    expect(rows[0].payment_status).toBe('paid');
  });

  it('an event type without a handler is dead-lettered', async () => {
    const { order } = await paidOrder();
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO outbox_events (type, order_id, dedupe_key) VALUES ('order.unknown', $1, $2) RETURNING id`,
      [order.id, `order.unknown:${randomUUID()}`],
    );
    await drain(new FakeMailer());
    const row = await eventRow(rows[0]!.id);
    expect(row).toMatchObject({ status: 'dead', attempts: 1 });
    expect(row.last_error).toContain('no handler');
  });
});

describe('outbox relay — concurrency and crash recovery', () => {
  it('3 relays in parallel never send the same event twice', async () => {
    const events = [];
    for (let i = 0; i < 10; i++) events.push((await paidOrder()).eventId);
    const mailer = new FakeMailer({ delayMs: 15 }); // slow sends keep claims overlapping

    await Promise.all([1, 2, 3].map(() => drain(mailer, { batchSize: 3 })));

    for (const eventId of events) {
      expect(mailer.sentFor(eventId)).toHaveLength(1);
      expect(await eventRow(eventId)).toMatchObject({
        status: 'done',
        attempts: 1,
      });
    }
  });

  it('a crashed claim is re-claimed after its lease expires; the crashed worker can no longer finish it', async () => {
    const { eventId } = await paidOrder();
    // Worker A claims (lease 60 s) and "crashes" before sending.
    const claimed = await claimOutboxBatch(db, {
      batchSize: 1_000,
      leaseMs: 60_000,
    });
    const crashed = claimed.find((e) => e.id === eventId)!;
    expect(crashed.attempts).toBe(1);

    // Within the lease, nobody else may take it.
    const b = new FakeMailer();
    await relay(b);
    expect(b.sentFor(eventId)).toEqual([]);
    expect(await eventRow(eventId)).toMatchObject({
      status: 'processing',
      attempts: 1,
    });

    // Lease expires → worker B re-claims and delivers it.
    await db.query(`UPDATE outbox_events SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [
      eventId,
    ]);
    await drain(b);
    expect(b.sentFor(eventId)).toHaveLength(1);
    expect(await eventRow(eventId)).toMatchObject({
      status: 'done',
      attempts: 2,
    });

    // Worker A comes back late: its finish is fenced off by the attempt number.
    expect(await completeOutboxEvent(db, crashed)).toBe(false);
  });

  it("fencing: while another relay holds the re-claim, the crashed worker's late finish is rejected", async () => {
    const { eventId } = await paidOrder();
    const [a] = (await claimOutboxBatch(db, { batchSize: 1_000, leaseMs: 60_000 })).filter(
      (e) => e.id === eventId,
    );
    await db.query(`UPDATE outbox_events SET next_attempt_at = now() - interval '1 second' WHERE id = $1`, [
      eventId,
    ]);
    const [b] = (await claimOutboxBatch(db, { batchSize: 1_000, leaseMs: 60_000 })).filter(
      (e) => e.id === eventId,
    );
    expect([a!.attempts, b!.attempts]).toEqual([1, 2]);

    // B is still working on it (status 'processing'): A's late "done" must not overwrite B's claim.
    expect(await completeOutboxEvent(db, a!)).toBe(false);
    expect(await eventRow(eventId)).toMatchObject({ status: 'processing', attempts: 2 });
    expect(await completeOutboxEvent(db, b!)).toBe(true);
    expect(await eventRow(eventId)).toMatchObject({ status: 'done', attempts: 2 });
  });

  it('re-claimed after a crash during the final attempt → dead, not sent again', async () => {
    const { eventId } = await paidOrder();
    await db.query(
      `UPDATE outbox_events SET status = 'processing', attempts = 5, next_attempt_at = now() - interval '1 second'
       WHERE id = $1`,
      [eventId],
    );
    const mailer = new FakeMailer();
    await drain(mailer, { maxAttempts: 5 });
    expect(mailer.sentFor(eventId)).toEqual([]);
    expect(await eventRow(eventId)).toMatchObject({
      status: 'dead',
      attempts: 6,
    });
  });
});

describe('backoffMs', () => {
  it.each([
    [1, 0, 2_000],
    [2, 0, 4_000],
    [3, 0, 8_000],
    [5, 0, 32_000],
    [10, 0, 300_000], // capped at 5 min
    [1, 1, 2_500], // + up to 25% jitter
    [10, 1, 375_000],
  ])('attempt %i, random %d → %i ms', (attempt, random, ms) => {
    expect(backoffMs(attempt, 2_000, 300_000, () => random)).toBe(ms);
  });
});

describe('FlakyMailer', () => {
  it('fails at the configured rate with a temporary (4xx) error', async () => {
    const inner = new FakeMailer();
    const message = {
      messageId: '<x@y>',
      to: 'a@example.com',
      subject: 's',
      text: 't',
      html: 'h',
    };
    await expect(new FlakyMailer(inner, 1).send(message)).rejects.toMatchObject({ responseCode: 421 });
    await new FlakyMailer(inner, 0).send(message);
    await expect(new FlakyMailer(inner, 0.5, () => 0.49).send(message)).rejects.toThrow('EMAIL_FAILURE_RATE');
    await new FlakyMailer(inner, 0.5, () => 0.5).send(message);
    expect(inner.sent).toHaveLength(2);
  });
});
