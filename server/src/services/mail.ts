/** Sends the account emails over SMTP. Sending never holds up or fails the request that asked for it. */
import { createTransport, type SendMailOptions } from 'nodemailer';
import type { MailSettings } from '../config.js';
import type { Limits, MailPool } from '../domain/limits.js';
import { testMail, type MailContent } from '../domain/mail.js';
import { waitUntil } from '../monitoring.js';
import { rule, type LimitRepository } from '../repo/limits.js';

const SENDER_NAME = 'ChampionCert';
const TIMEOUT_MS = 10_000;

/** What is used of a nodemailer transport; tests replace it. */
export interface MailTransport {
  sendMail(message: SendMailOptions): Promise<unknown>;
  /** Signs in without sending anything. */
  verify?(): Promise<unknown>;
}

/** The server's certificate is always checked, and nothing is sent over an unencrypted connection. */
export const smtpOptions = ({ host, port, user, password }: MailSettings) => ({
  host,
  port,
  secure: port === 465,
  requireTLS: port !== 465,
  auth: { user, pass: password },
  tls: { rejectUnauthorized: true },
  connectionTimeout: TIMEOUT_MS,
  greetingTimeout: TIMEOUT_MS,
  socketTimeout: TIMEOUT_MS,
  dnsTimeout: TIMEOUT_MS,
  disableFileAccess: true,
  disableUrlAccess: true,
});

export const smtpTransport = (settings: MailSettings): MailTransport => createTransport(smtpOptions(settings));

/** The recipient as an object, so that the address is never read as a list of them. */
const messageFor = (from: string, to: string, content: MailContent): SendMailOptions => ({
  from: { name: SENDER_NAME, address: from },
  to: { name: '', address: to },
  ...content,
});

/** RFC 8058: a mail client may POST to `url` to unsubscribe, without opening anything. */
export const oneClickHeaders = (url: string): Pick<SendMailOptions, 'headers'> => ({
  headers: {
    // Prepared, so that the address is not folded or encoded.
    'List-Unsubscribe': { prepared: true, value: `<${url}>` },
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  },
});

/** A send error can quote the recipient, the login and the server's answer, so only its codes are kept. */
export function mailError(error: unknown): Error {
  const { code, command, responseCode } = (error ?? {}) as Record<string, unknown>;
  const facts = [code, command, responseCode].filter(
    (fact) => typeof fact === 'number' || (typeof fact === 'string' && /^[A-Z0-9 _-]{1,30}$/i.test(fact)),
  );
  return Object.assign(new Error(`Mail could not be sent (${facts.join(' ') || 'no code'})`), { name: 'MailError' });
}

export type MailKind = 'verify' | 'reset' | 'notice' | 'reminder';

/** Where each kind looks for room, in this order. */
const POOLS: Record<MailKind, MailPool[]> = {
  verify: ['shared'],
  reset: ['reset', 'shared'],
  notice: ['notice', 'shared'],
  // Their own alone: reminders never take the room of a message somebody is waiting for.
  reminder: ['reminder'],
};

export interface MailerOptions {
  from: string;
  /** Where the links lead. It comes from the settings, never from a request. */
  publicUrl: string;
  transport: MailTransport;
  counters: LimitRepository;
  /** The caps over all mail. */
  caps: Limits['mail'];
  /** Told what went wrong; it never rejects. */
  failed: (error: unknown) => Promise<void>;
}

export class Mailer {
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly options: MailerOptions) {}

  /** A page of the app. The token goes in the fragment, which browsers send to no server. */
  link(path: 'forgot-password' | 'reset-password' | 'verify-email' | 'dashboard' | 'unsubscribe', token?: string): string {
    return this.address(`/${path}${token === undefined ? '' : `#token=${token}`}`);
  }

  /** `path` on the site, from the settings, never from a request. */
  address(path: string): string {
    return `${this.options.publicUrl}${path}`;
  }

  /** For a failure that is not to stop the work around it. `error` must hold no address or token. */
  report(error: unknown): Promise<void> {
    return this.options.failed(error);
  }

  /**
   * Counts one message against the caps over all mail. Null when there was room for it; otherwise nothing
   * is counted, it is reported, and the answer is the seconds until there may be room again.
   */
  async claim(kind: MailKind, day = ''): Promise<number | null> {
    const { counters, caps, failed } = this.options;
    const waits: number[] = [];
    for (const pool of POOLS[kind]) {
      // With `day`, the count is that day's: a window that opens with the first message would still be
      // open when the next day's run comes a little earlier.
      const parts = ['mail', pool, ...(day ? [day] : [])];
      const taken = await counters.take(caps[pool].map((cap) => rule(cap, ...parts, String(cap.seconds))));
      if ('held' in taken) return null;
      waits.push(taken.retryAfterSeconds);
    }
    const reached = new Error(`The cap on outgoing mail is reached; a ${kind} message was not sent`);
    await failed(Object.assign(reached, { name: 'MailCapReached' }));
    return Math.min(...waits);
  }

  async send(to: string, content: MailContent, extra: Pick<SendMailOptions, 'headers'> = {}): Promise<void> {
    try {
      await this.options.transport.sendMail({ ...messageFor(this.options.from, to, content), ...extra });
    } catch (error) {
      throw mailError(error);
    }
  }

  /** Runs `task` once the request has been answered, and keeps a Vercel function running until it is done. */
  later(task: () => Promise<void>): void {
    const run: Promise<void> = new Promise((resolve) => setImmediate(resolve))
      .then(task)
      .catch((error: unknown) => this.options.failed(error))
      .finally(() => this.pending.delete(run));
    this.pending.add(run);
    waitUntil()?.(run);
  }

  /** Resolves when nothing is being sent any more. */
  async settled(): Promise<void> {
    await Promise.all(this.pending);
  }
}

/** For `npm run check:mail`: signs in and sends one message, saying what was done. */
export async function checkMail(
  settings: MailSettings,
  to: string,
  say: (line: string) => void,
  transport: MailTransport = smtpTransport(settings),
): Promise<void> {
  await transport.verify?.();
  say(`Signed in to ${settings.host}:${settings.port}`);
  await transport.sendMail(messageFor(settings.from, to, testMail));
  say(`A test message was sent from ${settings.from} to ${to}. Look in the spam folder too.`);
}

const HINTS: Record<string, string> = {
  EAUTH:
    'The server refused the login. With two-factor authentication on, MAIL_PASSWORD has to be an app-specific password, ' +
    'and MAIL_HOST has to be the server of the account’s data centre.',
  ECONNECTION: 'Could not connect. Check MAIL_HOST and MAIL_PORT (465 or 587), and that this network lets SMTP out.',
  ETIMEDOUT: 'The server did not answer in time. Check MAIL_HOST and MAIL_PORT (465 or 587), and that this network lets SMTP out.',
  EDNS: 'MAIL_HOST could not be found.',
  ETLS: 'No encrypted connection could be made.',
  ESOCKET: 'The connection failed. Check MAIL_HOST and MAIL_PORT (465 or 587), and that this network lets SMTP out.',
  EENVELOPE: 'The server refused the sender or the recipient. MAIL_FROM has to be MAIL_USER or one of its aliases.',
};

/** The reason for a person at a terminal, with the password taken out of whatever the server said. */
export function explainMailError(error: unknown, password: string): string {
  const { code } = (error ?? {}) as { code?: unknown };
  const hint = typeof code === 'string' ? HINTS[code] : undefined;
  let detail = error instanceof Error ? error.message : String(error);
  for (const secret of [password, Buffer.from(password).toString('base64')]) {
    if (secret) detail = detail.replaceAll(secret, '[redacted]');
  }
  return [hint, detail].filter(Boolean).join('\n');
}
