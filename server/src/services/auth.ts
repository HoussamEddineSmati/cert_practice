/** Accounts and the sessions that keep them signed in. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { AuthUser, LoginRequest, SignupRequest } from '../../../shared/contract.js';
import { transaction, type Database } from '../db/database.js';
import { hashPassword, verifyPassword } from '../domain/password.js';
import { LoginThrottle } from '../domain/throttle.js';
import type { Clock } from '../domain/timer.js';
import { emailTaken, invalidCredentials, tooManyAttempts } from '../errors.js';
import type { AccountRepository, UserRecord } from '../repo/accounts.js';
import type { AttemptRepository } from '../repo/attempts.js';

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
  /** Granted admin when Google vouches for the address, never on a password signup. */
  adminEmails: ReadonlySet<string>;
  /** Only for a local server: the first account is the owner of the machine. */
  firstUserIsOwner: boolean;
}

export class AuthService {
  private readonly throttle: LoginThrottle;

  constructor(private readonly options: AuthOptions) {
    this.throttle = new LoginThrottle(options.clock);
  }

  // ---- sessions

  userFor(token: string | undefined): UserRecord | null {
    if (!token) return null;
    return this.options.accounts.sessionUser(hashToken(token), this.options.clock().toISOString());
  }

  /** Always a new token; the one the browser held before stops working. */
  startSession(userId: string, previousToken: string | undefined): string {
    const { accounts, clock } = this.options;
    const now = clock();
    accounts.purgeExpired(now.toISOString());
    this.endSession(previousToken);
    const token = newToken();
    accounts.insertSession(hashToken(token), userId, now.toISOString(), secondsFrom(now, SESSION_SECONDS));
    return token;
  }

  endSession(token: string | undefined): void {
    if (token) this.options.accounts.deleteSession(hashToken(token));
  }

  // ---- password

  async signup({ name, email, password }: SignupRequest): Promise<UserRecord> {
    const passwordHash = await hashPassword(password);
    return transaction(this.options.db, () => {
      if (this.options.accounts.findByEmail(email)) throw emailTaken();
      return this.create({ email, name, passwordHash, googleSub: null, isAdmin: false });
    });
  }

  /** `linkToken` completes a Google link that was waiting for this account's password. */
  async login({ email, password }: LoginRequest, linkToken: string | undefined): Promise<{ user: UserRecord; linked: boolean }> {
    const succeeded = this.throttle.take(email);
    if (!succeeded) throw tooManyAttempts();
    const user = this.options.accounts.findByEmail(email);
    const matches = await verifyPassword(password, user?.passwordHash ?? null);
    if (!user || !matches) throw invalidCredentials();
    succeeded();
    const linked = linkToken !== undefined && this.completeLink(email, linkToken);
    return { user: linked ? this.options.accounts.findByEmail(email)! : user, linked };
  }

  private completeLink(email: string, linkToken: string): boolean {
    const { db, accounts, clock, adminEmails } = this.options;
    return transaction(db, () => {
      const tokenHash = hashToken(linkToken);
      const link = accounts.pendingLink(tokenHash, clock().toISOString());
      const user = accounts.findByEmail(email);
      if (!link || !user || link.email !== email) return false;
      accounts.deletePendingLink(tokenHash);
      if (user.googleSub !== null || accounts.findByGoogleSub(link.googleSub)) return false;
      accounts.linkGoogle(user.id, link.googleSub);
      if (adminEmails.has(link.email)) accounts.makeAdmin(user.id);
      return true;
    });
  }

  // ---- Google

  signInWithGoogle({ sub, email, name }: GoogleProfile): GoogleSignIn {
    const { db, accounts, clock, adminEmails } = this.options;
    return transaction(db, (): GoogleSignIn => {
      const isAdmin = adminEmails.has(email);
      const known = accounts.findByGoogleSub(sub);
      if (known) {
        if (isAdmin) accounts.makeAdmin(known.id);
        return { kind: 'signed-in', userId: known.id };
      }
      const holder = accounts.findByEmail(email);
      if (!holder) {
        return { kind: 'signed-in', userId: this.create({ email, name, passwordHash: null, googleSub: sub, isAdmin }).id };
      }
      if (holder.googleSub !== null) return { kind: 'conflict' };
      // Anyone could have registered this address with a password, so its owner has to prove they know it.
      const linkToken = newToken();
      const now = clock();
      accounts.purgeExpired(now.toISOString());
      accounts.insertPendingLink(hashToken(linkToken), { email, googleSub: sub }, secondsFrom(now, PENDING_SECONDS));
      return { kind: 'link-required', linkToken };
    });
  }

  /** Call inside a transaction: whether this is the first account must not change underneath. */
  private create(fields: Pick<UserRecord, 'email' | 'name' | 'passwordHash' | 'googleSub' | 'isAdmin'>): UserRecord {
    const { accounts, attempts, clock, firstUserIsOwner } = this.options;
    const owner = firstUserIsOwner && !accounts.hasUsers();
    const user: UserRecord = { ...fields, id: randomUUID(), isAdmin: fields.isAdmin || owner, createdAt: clock().toISOString() };
    accounts.insert(user);
    if (owner) attempts.claimUnowned(user.id);
    return user;
  }
}
