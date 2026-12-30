/** Accounts and the sessions that keep them signed in. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AuthUser, LoginRequest, SignupRequest } from '../../../shared/contract.js';
import { isUniqueViolation, type Database } from '../db/database.js';
import type { Limits } from '../domain/limits.js';
import { hashPassword, verifyPassword } from '../domain/password.js';
import type { Clock } from '../domain/timer.js';
import { emailTaken, invalidCredentials, tooManyAttempts, tooManySignups, type RetryLater } from '../errors.js';
import type { AccountRepository, UserRecord } from '../repo/accounts.js';
import type { AttemptRepository } from '../repo/attempts.js';
import { rule, type Held, type LimitRepository, type Rule } from '../repo/limits.js';

export const SESSION_SECONDS = 30 * 24 * 60 * 60;
/** How long a Google sign-in, or a link waiting for a password, stays good. */
export const PENDING_SECONDS = 10 * 60;

export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
export const secondsFrom = (date: Date, seconds: number): string => new Date(date.getTime() + seconds * 1000).toISOString();

/** Who Google says signed in. The email is one Google has verified. */
export interface GoogleProfile {
  sub: string;
  email: string;
  name: string;
}

export type GoogleSignIn =
  | { kind: 'signed-in'; userId: string }
  | { kind: 'link-required'; linkToken: string }
  | { kind: 'conflict' };

/** Field by field, so that no hash or Google id can slip into a response. */
export const toAuthUser = (user: UserRecord): AuthUser => ({
  id: user.id,
  email: user.email,
  name: user.name,
  isAdmin: user.isAdmin,
  hasPassword: user.passwordHash !== null,
  hasGoogle: user.googleSub !== null,
});

export interface AuthOptions {
  db: Database;
  accounts: AccountRepository;
  attempts: AttemptRepository;
  clock: Clock;
  counters: LimitRepository;
  limits: Limits;
  /** Granted admin when Google vouches for the address, never on a password signup. */
  adminEmails: ReadonlySet<string>;
  /** Only for a local server: the first account is the owner of the machine. */
  firstUserIsOwner: boolean;
}

export class AuthService {
  constructor(private readonly options: AuthOptions) {}

  // ---- sessions

  async userFor(token: string | undefined): Promise<UserRecord | null> {
    if (!token) return null;
    return this.options.accounts.sessionUser(hashToken(token), this.options.clock().toISOString());
  }

  /** Always a new token; the one the browser held before stops working. */
  async startSession(userId: string, previousToken: string | undefined): Promise<string> {
    const { accounts, clock } = this.options;
    const now = clock();
    const token = newToken();
    const replaces = previousToken ? hashToken(previousToken) : undefined;
    await accounts.insertSession(hashToken(token), userId, now.toISOString(), secondsFrom(now, SESSION_SECONDS), replaces);
    return token;
  }

  async endSession(token: string | undefined): Promise<void> {
    if (token) await this.options.accounts.deleteSession(hashToken(token));
  }

  // ---- limits

  /** Counted before the work it limits, so that requests arriving together cannot pass it between them. */
  private async take(rules: Rule[], refusal: (seconds: number) => RetryLater): Promise<Held> {
    const taken = await this.options.counters.take(rules);
    if ('held' in taken) return taken.held;
    throw refusal(taken.retryAfterSeconds);
  }

  /** `address` is null where none is known, and then nothing limits sign-ups. */
  private async takeSignup(address: string | null): Promise<Held> {
    if (address === null) return [];
    const rules = this.options.limits.signups.map((a) => rule(a, 'signup', String(a.seconds), address));
    return this.take(rules, tooManySignups);
  }

  /** For where the outcome is already settled, which a failure to give back must not replace. */
  private async giveBackQuietly(held: Held): Promise<void> {
    if (held.length > 0) await this.options.counters.giveBack(held).catch(() => undefined);
  }

  // ---- password

  async signup({ name, email, password }: SignupRequest, address: string | null): Promise<UserRecord> {
    const held = await this.takeSignup(address);
    // A server too busy to hash has not done the thing that is limited.
    const passwordHash = await hashPassword(password).catch(async (error: unknown) => {
      await this.giveBackQuietly(held);
      throw error;
    });
    try {
      return await this.create({ email, name, passwordHash, googleSub: null, isAdmin: false });
    } catch (error) {
      // The unique index decides, also between two servers.
      if (isUniqueViolation(error, 'users.email')) throw emailTaken();
      throw error;
    }
  }

  /** `linkToken` completes a Google link that was waiting for this account's password. */
  async login(
    { email, password }: LoginRequest,
    linkToken: string | undefined,
    address: string | null,
  ): Promise<{ user: UserRecord; linked: boolean }> {
    const { limits, accounts } = this.options;
    // Counted as a failure until the password turns out to be right.
    const rules = [rule(limits.loginPerEmail, 'login', email, address ?? '')];
    if (address !== null) rules.push(rule(limits.loginPerAddress, 'login-address', address));
    const held = await this.take(rules, tooManyAttempts);
    let user: UserRecord | null;
    let matches: boolean;
    try {
      user = await accounts.findByEmail(email);
      matches = await verifyPassword(password, user?.passwordHash ?? null);
    } catch (error) {
      // Nothing was checked.
      await this.giveBackQuietly(held);
      throw error;
    }
    if (!user || !matches) throw invalidCredentials();
    // The password was right: an attempt left counted is a smaller harm than a failed sign-in.
    await this.giveBackQuietly(held);
    const linked = linkToken !== undefined && (await this.completeLink(user, linkToken));
    return { user: linked ? (await this.options.accounts.findByEmail(email))! : user, linked };
  }

  private async completeLink(user: UserRecord, linkToken: string): Promise<boolean> {
    const { accounts, clock, adminEmails } = this.options;
    const sub = await accounts.takePendingLink(hashToken(linkToken), user.email, clock().toISOString());
    if (sub === null) return false;
    try {
      return await accounts.linkGoogle(user.id, sub, adminEmails.has(user.email));
    } catch (error) {
      // Another account took this Google id in the meantime.
      if (isUniqueViolation(error, 'users.google_sub')) return false;
      throw error;
    }
  }

  // ---- Google

  async signInWithGoogle({ sub, email, name }: GoogleProfile, address: string | null): Promise<GoogleSignIn> {
    const { db, accounts, clock, adminEmails } = this.options;
    const isAdmin = adminEmails.has(email);
    const signedIn = async (user: UserRecord): Promise<GoogleSignIn> => {
      if (isAdmin && !user.isAdmin) await accounts.makeAdmin(user.id);
      return { kind: 'signed-in', userId: user.id };
    };
    const returning = await accounts.findByGoogleSub(sub);
    if (returning) return signedIn(returning);

    // A new account counts as a sign-up. It is counted here, since no transaction may hold the counting.
    const held = address === null || (await accounts.findByEmail(email)) ? [] : await this.takeSignup(address);
    let created = false;
    const work = async (): Promise<GoogleSignIn> => {
      // Looked up again under the write lock: the same person may be signing in twice at once.
      const known = await accounts.findByGoogleSub(sub);
      if (known) return signedIn(known);
      const holder = await accounts.findByEmail(email);
      if (!holder) {
        const user = await this.create({ email, name, passwordHash: null, googleSub: sub, isAdmin });
        created = true;
        return { kind: 'signed-in', userId: user.id };
      }
      if (holder.googleSub !== null) return { kind: 'conflict' };
      // Anyone could have registered this address with a password, so its owner has to prove they know it.
      const linkToken = newToken();
      const now = clock();
      const expiresAt = secondsFrom(now, PENDING_SECONDS);
      await accounts.insertPendingLink(hashToken(linkToken), { email, googleSub: sub }, now.toISOString(), expiresAt);
      return { kind: 'link-required', linkToken };
    };
    const outcome = await db
      .transaction(() => {
        // A transaction may be run again.
        created = false;
        return work();
      })
      .catch(async (error: unknown) => {
        await this.giveBackQuietly(held);
        throw error;
      });
    // The same person signing in twice at once made only one account.
    if (!created) await this.giveBackQuietly(held);
    return outcome;
  }

  private async create(fields: Pick<UserRecord, 'email' | 'name' | 'passwordHash' | 'googleSub' | 'isAdmin'>): Promise<UserRecord> {
    const { db, accounts, attempts, clock, firstUserIsOwner } = this.options;
    const user: UserRecord = { ...fields, id: randomUUID(), createdAt: clock().toISOString() };
    if (!firstUserIsOwner) {
      await accounts.insert(user);
      return user;
    }
    // Whether this is the first account must not change between the look and the insert.
    return db.transaction(async () => {
      const owner = !(await accounts.hasUsers());
      const created = { ...user, isAdmin: user.isAdmin || owner };
      await accounts.insert(created);
      if (owner) await attempts.claimUnowned(created.id);
      return created;
    });
  }
}
