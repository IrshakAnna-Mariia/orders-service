import nodemailer from 'nodemailer';

export interface MailMessage {
  /** Full Message-ID header value, e.g. `<eventId@orders-service.local>`: lets a duplicate be recognised. */
  messageId: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

/** A delivery error that retrying can't fix (SMTP 5xx, e.g. mailbox does not exist): the event goes dead at once. */
export function isPermanentMailError(error: unknown): boolean {
  const code = (error as { responseCode?: number })?.responseCode;
  return typeof code === 'number' && code >= 500 && code < 600;
}

/** SMTP via Nodemailer: Mailpit locally (brief §7.3: delivery may be simulated). */
export class NodemailerMailer implements Mailer {
  private readonly transport;

  constructor(
    options: { host: string; port: number },
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport({
      host: options.host,
      port: options.port,
      secure: false,
    });
  }

  async send(message: MailMessage): Promise<void> {
    await this.transport.sendMail({ ...message, from: this.from });
  }

  close(): void {
    this.transport.close();
  }
}

/**
 * Demo/test helper (EMAIL_FAILURE_RATE): fails a share of sends with a temporary SMTP error (421), so retries,
 * backoff and dead-lettering can be shown without breaking Mailpit.
 */
export class FlakyMailer implements Mailer {
  constructor(
    private readonly inner: Mailer,
    private readonly failureRate: number,
    private readonly random: () => number = Math.random,
  ) {}

  async send(message: MailMessage): Promise<void> {
    if (this.random() < this.failureRate) {
      throw Object.assign(new Error('Simulated temporary SMTP failure (EMAIL_FAILURE_RATE)'), {
        responseCode: 421,
      });
    }
    await this.inner.send(message);
  }
}
