/** Accounts and the sessions that keep them signed in. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AuthUser, LoginRequest, SessionInfo, SignupRequest, TwoFactorState } from '../../../shared/contract.js';
import { isUniqueViolation, type Database } from '../db/database.js';
import type { Limits } from '../domain/limits.js';
import { hashPassword, verifyPassword } from '../domain/password.js';
import type { Clock } from '../domain/timer.js';
import { currentSession, emailTaken, invalidCredentials, notFound, tooManyAttempts, tooManySignups, type RetryLater } from '../errors.js';
import type { AccountRepository, SessionProof, SessionRecord, UserRecord } from '../repo/accounts.js';
import type { AdminLogRepository } from '../repo/admin-log.js';
import type { AttemptRepository } from '../repo/attempts.js';
import { rule, type Held, type LimitRepository, type Rule } from '../repo/limits.js';

export const SESSION_SECONDS = 30 * 24 * 60 * 60;
/** How stale "last seen" may be, so that most requests write nothing. */
export const SEEN_SECONDS = 10 * 60;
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
  /** Google hosts the address, so it speaks for who owns it now, not only when the Google account was made. */
  authoritative: boolean;
}

export type GoogleSignIn =
  | { kind: 'signed-in'; userId: string; googleSub: string }
  | { kind: 'link-required'; linkToken: string }
  | { kind: 'conflict' };

/** Field by field, so that no hash or Google id can slip into a response. */
export const toAuthUser = (user: UserRecord, twoFactor: TwoFactorState): AuthUser => ({
  id: user.id,
  email: user.email,
  name: user.name,
  isAdmin: user.isAdmin,
  hasPassword: user.passwordHash !== null,
  hasGoogle: user.googleSub !== null,
  emailVerified: user.emailVerifiedAt !== null,
  twoFactor,
});

export interface AuthOptions {
  db: Database;
  accounts: AccountRepository;
  attempts: AttemptRepository;
  adminLog: AdminLogRepository;
  clock: Clock;
  counters: LimitRepository;
  limits: Limits;
  /** Granted admin at a Google sign-in that Google is authoritative for, and in no other way. */
  adminEmails: ReadonlySet<string>;
  /** For the log; what it is told never holds an address. */
  warn: (message: string) => void;
  /** Only for a local server: the first account is the owner of the machine. */
  firstUserIsOwner: boolean;
  /**
   * Whether Google sign-in takes an account whose address was never verified away from its password:
   * only where verification mail goes out, and never on a local server, whose owner must keep access.
   * Even then, only for an address Google is authoritative for.
   */
  takesOverUnverified: boolean;
}

export class AuthService {
  constructor(private readonly options: AuthOptions) {}

  // ---- sessions

  async signedIn(token: string | undefined): Promise<{ user: UserRecord; session: SessionRecord } | null> {
    if (!token) return null;
    const { accounts, clock } = this.options;
    const now = clock();
    const found = await accounts.sessionUser(hashToken(token), now.toISOString());
    if (!found) return null;
    const after = secondsFrom(now, -SEEN_SECONDS);
    if ((found.session.lastSeenAt ?? '') < after) {
      // Not worth failing a request over.
      await accounts.touchSession(found.session.tokenHash, now.toISOString(), after).catch(() => undefined);
    }
    return found;
  }

  /** The current one first, then the newest. */
  async sessions(userId: string, current: SessionRecord): Promise<SessionInfo[]> {
    const listed = await this.options.accounts.listSessions(userId, this.options.clock().toISOString());
    return listed
      .map(({ id, device, createdAt, lastSeenAt, tokenHash }) => ({
        id,
        device,
        createdAt,
        lastSeenAt,
        current: tokenHash === current.tokenHash,
      }))
      .sort((a, b) => Number(b.current) - Number(a.current));
  }

  /** Another of the user's sessions. The current one ends by signing out, which also clears the cookie. */
  async endOtherSession(userId: string, id: string, current: SessionRecord): Promise<void> {
    const { accounts } = this.options;
    if (await accounts.deleteOwnSession(userId, id, current.tokenHash)) return;
    if (await accounts.isCurrentSession(userId, id, current.tokenHash)) throw currentSession();
    throw notFound('Session');
  }

  async endOtherSessions(userId: string, current: SessionRecord): Promise<{ ended: number }> {
    return { ended: await this.options.accounts.deleteOtherSessions(userId, current.tokenHash) };
  }

  async rename(user: UserRecord, name: string): Promise<UserRecord> {
    await this.options.accounts.setName(user.id, name);
    return { ...user, name };
  }

  /**
   * Always a new token; the one the browser held before stops working. `proof` is the password hash or
   * Google id that was just checked: should it be changed or removed meanwhile, no session is made.
   */
  async startSession(userId: string, previousToken: string | undefined, proof: SessionProof, device: string): Promise<string> {
    const { accounts, clock } = this.options;
    const now = clock();
    const token = newToken();
    const replaces = previousToken ? hashToken(previousToken) : undefined;
    const expiresAt = secondsFrom(now, SESSION_SECONDS);
    const made = await accounts.insertSession(hashToken(token), userId, now.toISOString(), expiresAt, { replaces, device, ...proof });
    if (!made) throw invalidCredentials();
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
    // The hash stays the one that was checked, which is what the session depends on.
    const current = linked ? { ...(await accounts.findByEmail(email))!, passwordHash: user.passwordHash } : user;
    return { user: current, linked };
  }

  /** Grants no admin role: the next Google sign-in does, where Google is authoritative for the address. */
  private async completeLink(user: UserRecord, linkToken: string): Promise<boolean> {
    const { accounts, clock } = this.options;
    const sub = await accounts.takePendingLink(hashToken(linkToken), user.email, clock().toISOString());
    if (sub === null) return false;
    try {
      return await accounts.linkGoogle(user.id, sub, clock().toISOString(), user.passwordHash!);
    } catch (error) {
      // Another account took this Google id in the meantime.
      if (isUniqueViolation(error, 'users.google_sub')) return false;
      throw error;
    }
  }

  // ---- Google

  async signInWithGoogle({ sub, email, name, authoritative }: GoogleProfile, address: string | null): Promise<GoogleSignIn> {
    const { db, accounts, clock, adminEmails, warn } = this.options;
    const listed = adminEmails.has(email);
    // Elsewhere the address may have changed hands, and the list means whoever holds it now.
    const isAdmin = listed && authoritative;
    const tellRefused = (user: UserRecord): void => {
      if (listed && !authoritative && !user.isAdmin) {
        warn('An address in ADMIN_EMAILS was not made administrator: it is neither a Gmail nor a Google Workspace address');
      }
    };
    /** For an account that has this Google id already. */
    const signedIn = async (user: UserRecord): Promise<GoogleSignIn> => {
      if (isAdmin && !user.isAdmin) {
        // Both or neither, and once however many sign-ins arrive together.
        await db.transaction(async () => {
          if (await accounts.makeAdmin(user.id)) await this.logAdminGrant(user);
        });
      } else tellRefused(user);
      if (user.emailVerifiedAt === null && user.email === email) await accounts.markVerified(user.id, clock().toISOString());
      return { kind: 'signed-in', userId: user.id, googleSub: sub };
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
        if (isAdmin) await this.logAdminGrant(user);
        created = true;
        tellRefused(user);
        return { kind: 'signed-in', userId: user.id, googleSub: sub };
      }
      if (holder.googleSub !== null) return { kind: 'conflict' };
      // Nobody has shown that the address is theirs, and Google has now shown whose it is.
      if (this.options.takesOverUnverified && authoritative && holder.emailVerifiedAt === null) {
        await accounts.takeOver(holder.id, { sub, name, email, isAdmin }, clock().toISOString());
        if (isAdmin && !holder.isAdmin) await this.logAdminGrant(holder);
        return { kind: 'signed-in', userId: holder.id, googleSub: sub };
      }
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

  private async logAdminGrant({ id, email }: Pick<UserRecord, 'id' | 'email'>): Promise<void> {
    await this.options.adminLog.add({ id, email }, 'admin-granted', email, { through: 'ADMIN_EMAILS' });
  }

  private async create(fields: Pick<UserRecord, 'email' | 'name' | 'passwordHash' | 'googleSub' | 'isAdmin'>): Promise<UserRecord> {
    const { db, accounts, attempts, clock, firstUserIsOwner } = this.options;
    const createdAt = clock().toISOString();
    // An account made through Google has an address Google has verified.
    const emailVerifiedAt = fields.googleSub ? createdAt : null;
    const user: UserRecord = { ...fields, id: randomUUID(), createdAt, emailVerifiedAt, twoFactorEnabledAt: null };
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
