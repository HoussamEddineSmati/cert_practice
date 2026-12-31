/**
 * Two-step sign-in for administrators. Signing in stays one step; the admin routes ask for a code from
 * each session, and that confirmation lasts 12 hours.
 */
import type { RecoveryCodes, TwoFactorSetup, TwoFactorState } from '../../../shared/contract.js';
import type { Database } from '../db/database.js';
import type { Limits } from '../domain/limits.js';
import { verifyPassword } from '../domain/password.js';
import type { Clock } from '../domain/timer.js';
import {
  base32,
  CONFIRMED_SECONDS,
  decryptSecret,
  encryptSecret,
  matchingStep,
  newRecoveryCodes,
  newSecret,
  otpauthUrl,
  recoveryHash,
} from '../domain/totp.js';
import {
  forbidden,
  invalidCode,
  notFound,
  passwordRequired,
  reauthRequired,
  tooManyAttempts,
  tooManyCodes,
  twoFactorEnabled,
  twoFactorNotEnabled,
  twoFactorNotSetUp,
  twoFactorUnavailable,
  wrongPassword,
  type RetryLater,
} from '../errors.js';
import type { SessionRecord, UserRecord } from '../repo/accounts.js';
import type { AdminLogRepository } from '../repo/admin-log.js';
import { rule, type Held, type LimitRepository, type Rule } from '../repo/limits.js';
import type { TwoFactorRepository } from '../repo/two-factor.js';

/** How young a session of an account without a password has to be to set this up. */
const FRESH_SECONDS = 15 * 60;
const ISSUER = 'ChampionCert';

export interface TwoFactorOptions {
  db: Database;
  store: TwoFactorRepository;
  adminLog: AdminLogRepository;
  counters: LimitRepository;
  limits: Limits;
  clock: Clock;
  /** Null turns the feature off; accounts that have it stay shut out of /admin. */
  key: Buffer | null;
  /** For the log; what it is told never holds a secret, a code or an address. */
  warn: (message: string) => void;
}

export class TwoFactorService {
  constructor(private readonly options: TwoFactorOptions) {}

  /** What the web app is told about a user and the session asking. */
  state(user: UserRecord, session: SessionRecord | null): TwoFactorState {
    const available = user.isAdmin && this.options.key !== null;
    const enabled = user.isAdmin && user.twoFactorEnabledAt !== null;
    return { available, enabled, confirmed: enabled && this.confirmed(user, session) };
  }

  /** Whether the admin routes are open to this session: yes too for an account without two-step sign-in. */
  allows(user: UserRecord, session: SessionRecord | null): boolean {
    return user.twoFactorEnabledAt === null || this.confirmed(user, session);
  }

  private confirmed(user: UserRecord, session: SessionRecord | null): boolean {
    const { key, clock } = this.options;
    const at = session?.twoFactorAt;
    // A confirmation from before the current enrolment does not count.
    if (key === null || !at || user.twoFactorEnabledAt === null || at < user.twoFactorEnabledAt) return false;
    return clock().getTime() < Date.parse(at) + CONFIRMED_SECONDS * 1000;
  }

  /** The key, for a route that needs the feature. */
  private require(user: UserRecord): Buffer {
    const { key } = this.options;
    if (key === null) throw notFound('Two-step sign-in');
    if (!user.isAdmin) throw forbidden('Only an administrator can use two-step sign-in');
    return key;
  }

  // ---- enrolment

  async setup(user: UserRecord, session: SessionRecord, password: string | undefined): Promise<TwoFactorSetup> {
    const key = this.require(user);
    if (user.twoFactorEnabledAt !== null) throw twoFactorEnabled();
    await this.proveIdentity(user, session, password);
    const secret = newSecret();
    await this.options.store.setPending(user.id, encryptSecret(key, user.id, secret));
    return { secret: base32(secret), otpauthUrl: otpauthUrl(ISSUER, user.email, secret) };
  }

  /** The password, or for an account without one a sign-in of the last 15 minutes. */
  private async proveIdentity(user: UserRecord, session: SessionRecord, password: string | undefined): Promise<void> {
    const { store, clock, limits, counters } = this.options;
    if (user.passwordHash === null) {
      const since = await store.sessionStart(session.tokenHash);
      if (since === null || clock().getTime() - Date.parse(since) > FRESH_SECONDS * 1000) throw reauthRequired();
      return;
    }
    if (password === undefined) throw passwordRequired();
    // The same count as changing the password, so that this is not a second place to guess it.
    const held = await this.take([rule(limits.loginPerEmail, 'password', user.id)], tooManyAttempts);
    const giveBack = () => counters.giveBack(held).catch(() => undefined);
    const matches = await verifyPassword(password, user.passwordHash).catch(async (error: unknown) => {
      await giveBack();
      throw error;
    });
    if (!matches) throw wrongPassword();
    await giveBack();
  }

  /** Turns it on: this session counts as confirmed, and every other one of the user ends. */
  async enable(user: UserRecord, session: SessionRecord, code: string): Promise<RecoveryCodes> {
    const key = this.require(user);
    const { db, store, adminLog, clock } = this.options;
    if (user.twoFactorEnabledAt !== null) throw twoFactorEnabled();
    return this.limited(user, async () => {
      const recoveryCodes = newRecoveryCodes();
      await db.transaction(async () => {
        const stored = await store.secret(user.id);
        if (!stored?.secret) throw twoFactorNotSetUp();
        if (stored.enabled) throw twoFactorEnabled();
        const secret = decryptSecret(key, user.id, stored.secret);
        if (!secret) throw twoFactorNotSetUp();
        const step = matchingStep(secret, code, clock(), stored.step);
        if (step === null) throw invalidCode();
        const now = clock().toISOString();
        await store.enable(user.id, session.tokenHash, step, now, recoveryCodes.map((c) => recoveryHash(c)!));
        await adminLog.add(user, 'two-factor-enabled', user.email);
      });
      return { recoveryCodes };
    });
  }

  // ---- with a code

  /** For 12 hours, for this session alone. */
  async confirm(user: UserRecord, session: SessionRecord, code: string): Promise<SessionRecord> {
    const at = await this.withCode(user, code, async () => {
      const now = this.options.clock().toISOString();
      await this.options.store.confirm(session.tokenHash, now);
      return now;
    });
    return { ...session, twoFactorAt: at };
  }

  async disable(user: UserRecord, code: string): Promise<void> {
    await this.withCode(user, code, async () => {
      await this.options.store.disable(user.id);
      await this.options.adminLog.add(user, 'two-factor-disabled', user.email);
    });
  }

  async replaceRecoveryCodes(user: UserRecord, code: string): Promise<RecoveryCodes> {
    const recoveryCodes = newRecoveryCodes();
    await this.withCode(user, code, async () => {
      await this.options.store.replaceRecoveryCodes(
        user.id,
        recoveryCodes.map((c) => recoveryHash(c)!),
      );
      await this.options.adminLog.add(user, 'two-factor-codes-replaced', user.email);
    });
    return { recoveryCodes };
  }

  /**
   * Uses up `code`, a one-time or a recovery code, and does `work` in the same transaction: a code is
   * never spent on nothing, nor twice.
   */
  private async withCode<T>(user: UserRecord, code: string, work: () => Promise<T>): Promise<T> {
    const key = this.require(user);
    const { db, store, adminLog, clock, warn } = this.options;
    if (user.twoFactorEnabledAt === null) throw twoFactorNotEnabled();
    return this.limited(user, () =>
      db.transaction(async () => {
        const recovery = recoveryHash(code);
        if (recovery !== null) {
          if (!(await store.takeRecoveryCode(user.id, recovery))) throw invalidCode();
          await adminLog.add(user, 'two-factor-recovery-used', user.email);
          return work();
        }
        const stored = await store.secret(user.id);
        if (!stored?.enabled || !stored.secret) throw twoFactorNotEnabled();
        const secret = decryptSecret(key, user.id, stored.secret);
        if (!secret) {
          warn('A two-step secret cannot be decrypted: TWO_FACTOR_KEY is not the key it was stored with');
          throw twoFactorUnavailable();
        }
        const step = matchingStep(secret, code, clock(), stored.step);
        if (step === null || !(await store.useStep(user.id, step))) throw invalidCode();
        return work();
      }),
    );
  }

  /**
   * Wrong codes per user, over a short window and over a day, counted before the check as sign-ins are.
   * Reaching the longest one is logged: somebody who has the password may be guessing.
   */
  private async limited<T>(user: UserRecord, work: () => Promise<T>): Promise<T> {
    const { limits, counters, warn } = this.options;
    const rules = limits.twoFactorPerUser.map((a) => rule(a, 'two-factor', String(a.seconds), user.id));
    const longest = rules.reduce((a, b) => (b.seconds > a.seconds ? b : a));
    const held = await this.take(rules, tooManyCodes);
    let wrong = false;
    try {
      return await work();
    } catch (error) {
      wrong = (error as { code?: unknown }).code === 'INVALID_CODE';
      throw error;
    } finally {
      if (!wrong) await counters.giveBack(held).catch(() => undefined);
      else if (held.some((h) => h.key === longest.key && h.hits >= longest.limit)) {
        warn('An account has reached the daily limit of wrong two-step codes');
      }
    }
  }

  private async take(rules: Rule[], refusal: (seconds: number) => RetryLater): Promise<Held> {
    const taken = await this.options.counters.take(rules);
    if ('held' in taken) return taken.held;
    throw refusal(taken.retryAfterSeconds);
  }
}
