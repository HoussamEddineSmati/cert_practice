/** Changing and recovering passwords, and confirming email addresses through links sent to them. */
import type { ChangePasswordRequest } from '../../../shared/contract.js';
import type { Database } from '../db/database.js';
import type { Limits } from '../domain/limits.js';
import { passwordChangedMail, resetMail, verifyMail } from '../domain/mail.js';
import { hashPassword, verifyPassword } from '../domain/password.js';
import type { Clock } from '../domain/timer.js';
import {
  alreadyVerified,
  linkInvalid,
  mailUnavailable,
  noPassword,
  notFound,
  tooManyAttempts,
  tooManyRequests,
  wrongPassword,
  type RetryLater,
} from '../errors.js';
import type { AccountRepository, TokenPurpose, UserRecord } from '../repo/accounts.js';
import { rule, type Held, type LimitRepository, type Rule } from '../repo/limits.js';
import { hashToken, newToken, secondsFrom, SESSION_SECONDS } from './auth.js';
import type { Mailer, MailKind } from './mail.js';

/** How long a link stays good. */
const LINK_SECONDS: Record<TokenPurpose, number> = { reset: 60 * 60, verify: 24 * 60 * 60 };

export interface CredentialOptions {
  db: Database;
  accounts: AccountRepository;
  counters: LimitRepository;
  limits: Limits;
  clock: Clock;
  /** Null when account emails are off. */
  mailer: Mailer | null;
}

export class CredentialService {
  constructor(private readonly options: CredentialOptions) {}

  get emailEnabled(): boolean {
    return this.options.mailer !== null;
  }

  /** What depends on mail does not exist without it. */
  requireMail(): Mailer {
    if (!this.options.mailer) throw notFound('Account emails');
    return this.options.mailer;
  }

  // ---- links by email

  /**
   * Answers alike, and in the same time, whether or not the address has an account: nothing is looked
   * up before the answer has gone. `address` is the client's network, where it is known.
   */
  async forgot(email: string, address: string | null): Promise<void> {
    const mailer = this.requireMail();
    const { accounts, limits } = this.options;
    const rules = [rule(limits.forgotPerEmail, 'forgot', email)];
    if (address !== null) {
      rules.push(...limits.forgotPerAddress.map((a) => rule(a, 'forgot-address', String(a.seconds), address)));
    }
    await this.take(rules, tooManyRequests);
    mailer.later(async () => {
      const user = await accounts.findByEmail(email);
      // The cap first: a link that is not going to be sent is not made.
      if (user && (await mailer.claim('reset')) === null) await this.sendLink(mailer, user, 'reset');
    });
  }

  /** For a new account. Nothing that goes wrong here reaches the sign-up. */
  sendVerification(user: UserRecord, address: string | null): void {
    const { mailer, counters } = this.options;
    if (!mailer || user.emailVerifiedAt !== null) return;
    mailer.later(async () => {
      const rules = this.networkRules(address);
      const taken = rules.length > 0 ? await counters.take(rules) : { held: [] };
      if (!('held' in taken)) return;
      if ((await this.claim(mailer, 'verify', taken.held)) === null) await this.sendLink(mailer, user, 'verify');
    });
  }

  /** The user is told when the message cannot go: they are signed in, so that reveals nothing. */
  async resend(user: UserRecord, address: string | null): Promise<void> {
    const mailer = this.requireMail();
    if (user.emailVerifiedAt !== null) throw alreadyVerified();
    const perUser = this.options.limits.resendPerUser.map((a) => rule(a, 'resend', String(a.seconds), user.id));
    const held = await this.take([...perUser, ...this.networkRules(address)], tooManyRequests);
    const wait = await this.claim(mailer, 'verify', held);
    if (wait !== null) throw mailUnavailable(wait);
    mailer.later(() => this.sendLink(mailer, user, 'verify'));
  }

  private networkRules(address: string | null): Rule[] {
    if (address === null) return [];
    return this.options.limits.verifyPerAddress.map((a) => rule(a, 'verify-address', String(a.seconds), address));
  }

  /** `mailer.claim`; where there is no room nothing is sent, so what was `held` for it is given back. */
  private async claim(mailer: Mailer, kind: MailKind, held: Held): Promise<number | null> {
    const wait = await mailer.claim(kind);
    if (wait !== null && held.length > 0) await this.options.counters.giveBack(held).catch(() => undefined);
    return wait;
  }

  /** Makes a link and sends it. The message has to be counted against the caps before. */
  private async sendLink(mailer: Mailer, user: UserRecord, purpose: TokenPurpose): Promise<void> {
    const { accounts, clock } = this.options;
    const now = clock();
    const token = newToken();
    const sentTo = { userId: user.id, email: user.email };
    await accounts.insertEmailToken(hashToken(token), sentTo, purpose, now.toISOString(), secondsFrom(now, LINK_SECONDS[purpose]));
    const content = purpose === 'reset' ? resetMail(mailer.link('reset-password', token)) : verifyMail(mailer.link('verify-email', token));
    await mailer.send(user.email, content);
  }

  async verify(token: string): Promise<void> {
    this.requireMail();
    const { db, accounts, clock } = this.options;
    const now = clock().toISOString();
    const done = await db.transaction(async () => {
      const found = await accounts.takeEmailToken(hashToken(token), 'verify', now);
      if (found) await accounts.markVerified(found.userId, now);
      return found !== null;
    });
    if (!done) throw linkInvalid();
  }

  // ---- passwords

  /**
   * Sets the password and ends every session; the link proves the address too. It signs nobody in. A
   * Google link goes as well, unless the address is a Gmail one: elsewhere the Google account may belong
   * to someone who held the address before.
   */
  async reset(token: string, password: string): Promise<void> {
    this.requireMail();
    const { db, accounts, clock } = this.options;
    const tokenHash = hashToken(token);
    // Looked at first, so that nobody can make the server hash for a link that is no good.
    if (!(await accounts.hasEmailToken(tokenHash, 'reset', clock().toISOString()))) throw linkInvalid();
    // A server too busy to hash leaves the link as it was.
    const passwordHash = await hashPassword(password);
    const now = clock().toISOString();
    const done = await db.transaction(async () => {
      const found = await accounts.takeEmailToken(tokenHash, 'reset', now);
      if (!found) return null;
      await accounts.setPassword(found.userId, passwordHash);
      // Whoever registered an address before showing it was theirs does not choose what is mailed to it.
      await accounts.stopUnverifiedReminders(found.userId);
      await accounts.markVerified(found.userId, now);
      await accounts.deleteSessions(found.userId);
      await accounts.deleteEmailTokens(found.userId, 'reset');
      const unlinkedGoogle = !found.email.endsWith('@gmail.com') && (await accounts.unlinkGoogle(found.userId));
      return { ...found, unlinkedGoogle };
    });
    if (done === null) throw linkInvalid();
    this.noticePasswordChanged(done.userId, done.email, done.unlinkedGoogle);
  }

  /** The token of the one session that is left, a new one for the browser that asked. */
  async changePassword(
    user: UserRecord,
    { currentPassword, newPassword }: ChangePasswordRequest,
    device: string,
  ): Promise<string> {
    const { db, accounts, counters, limits, clock } = this.options;
    const { passwordHash: current } = user;
    if (current === null) throw noPassword();
    // Counted as wrong until the password turns out to be right, as at sign-in.
    const held = await this.take([rule(limits.loginPerEmail, 'password', user.id)], tooManyAttempts);
    const giveBack = () => counters.giveBack(held).catch(() => undefined);
    const matches = await verifyPassword(currentPassword, current).catch(async (error: unknown) => {
      // Nothing was checked.
      await giveBack();
      throw error;
    });
    if (!matches) throw wrongPassword();
    await giveBack();

    const passwordHash = await hashPassword(newPassword);
    const token = newToken();
    const now = clock();
    const changed = await db.transaction(async () => {
      if (!(await accounts.setPassword(user.id, passwordHash, current))) return false;
      await accounts.deleteSessions(user.id);
      await accounts.deleteEmailTokens(user.id, 'reset');
      await accounts.insertSession(hashToken(token), user.id, now.toISOString(), secondsFrom(now, SESSION_SECONDS), { device });
      return true;
    });
    // Someone else changed it between the check and here.
    if (!changed) throw wrongPassword();
    // Not to an unverified address: it may be a stranger's, and such notices would use up the mail caps.
    if (user.emailVerifiedAt !== null) this.noticePasswordChanged(user.id, user.email);
    return token;
  }

  private noticePasswordChanged(userId: string, email: string, unlinkedGoogle = false): void {
    const { mailer, counters, limits } = this.options;
    mailer?.later(async () => {
      const taken = await counters.take([rule(limits.noticePerUser, 'notice', userId)]);
      if (!('held' in taken) || (await this.claim(mailer, 'notice', taken.held)) !== null) return;
      await mailer.send(email, passwordChangedMail(mailer.link('forgot-password'), unlinkedGoogle));
    });
  }

  private async take(rules: Rule[], refusal: (seconds: number) => RetryLater): Promise<Held> {
    const taken = await this.options.counters.take(rules);
    if ('held' in taken) return taken.held;
    throw refusal(taken.retryAfterSeconds);
  }
}
