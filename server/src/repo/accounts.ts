/** Users, their sessions, the links sent to them by email, and the short-lived state of Google sign-ins. */
import { randomBytes } from 'node:crypto';
import { sql, type Database, type Row, type Statement } from '../db/database.js';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string | null;
  googleSub: string | null;
  isAdmin: boolean;
  createdAt: string;
  /** Null until someone has shown that the address is theirs. */
  emailVerifiedAt: string | null;
  /** Null without two-step sign-in. The secret is read only where a code is checked. */
  twoFactorEnabledAt: string | null;
}

/** The session a request came with. */
export interface SessionRecord {
  tokenHash: string;
  lastSeenAt: string | null;
  /** When this session last confirmed a two-step code. */
  twoFactorAt: string | null;
}

export interface ListedSession {
  id: string;
  tokenHash: string;
  device: string;
  createdAt: string;
  lastSeenAt: string;
}

export type TokenPurpose = 'reset' | 'verify';

export interface EmailToken {
  userId: string;
  /** The address it was sent to. */
  email: string;
}

export interface OAuthFlow {
  state: string;
  codeVerifier: string;
  nonce: string;
  next: string;
}

/** What was checked to sign someone in, which has to still hold when the session is made. */
export interface SessionProof {
  passwordHash?: string | undefined;
  googleSub?: string | undefined;
}

export interface PendingLink {
  email: string;
  googleSub: string;
}

const toUser = (row: Row | undefined): UserRecord | null =>
  row
    ? {
        id: String(row.id),
        email: String(row.email),
        name: String(row.name),
        passwordHash: row.password_hash === null ? null : String(row.password_hash),
        googleSub: row.google_sub === null ? null : String(row.google_sub),
        isAdmin: row.is_admin === 1,
        createdAt: String(row.created_at),
        emailVerifiedAt: row.email_verified_at === null ? null : String(row.email_verified_at),
        twoFactorEnabledAt: row.two_factor_enabled_at === null ? null : String(row.two_factor_enabled_at),
      }
    : null;

/** Sent along with every new short-lived row, so that dead ones do not pile up. */
const purgeExpired = (now: string): Statement[] =>
  ['user_sessions', 'oauth_flows', 'pending_links', 'email_tokens'].map((table) =>
    sql(`DELETE FROM ${table} WHERE expires_at <= ?`, now),
  );

/** A session made by the version before this one has no id or device yet. */
const DEVICE = `COALESCE(device, 'Unknown device')`;

/** A link that is live and went to the address the account still has. */
const LIVE_TOKEN = `token_hash = ? AND purpose = ? AND expires_at > ?
  AND email = (SELECT email FROM users WHERE users.id = email_tokens.user_id)`;

export class AccountRepository {
  constructor(private readonly db: Database) {}

  // ---- users

  async hasUsers(): Promise<boolean> {
    return (await this.db.get('SELECT 1 AS found FROM users LIMIT 1')) !== undefined;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    return toUser(await this.db.get('SELECT * FROM users WHERE email = ?', email));
  }

  async findByGoogleSub(sub: string): Promise<UserRecord | null> {
    return toUser(await this.db.get('SELECT * FROM users WHERE google_sub = ?', sub));
  }

  async insert(user: UserRecord): Promise<void> {
    await this.db.run(
      `INSERT INTO users (id, email, name, password_hash, google_sub, is_admin, created_at, email_verified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      user.id,
      user.email,
      user.name,
      user.passwordHash,
      user.googleSub,
      user.isAdmin ? 1 : 0,
      user.createdAt,
      user.emailVerifiedAt,
    );
  }

  /** False when the account already has a Google id, or another password by now. Google has verified the address, so it counts from `now`. */
  async linkGoogle(userId: string, sub: string, now: string, passwordHash: string): Promise<boolean> {
    // Only while the password that was checked is still the password: a reset in between wins.
    const changes = await this.db.run(
      `UPDATE users SET google_sub = ?, email_verified_at = COALESCE(email_verified_at, ?)
       WHERE id = ? AND google_sub IS NULL AND password_hash = ?`,
      sub,
      now,
      userId,
      passwordHash,
    );
    return changes > 0;
  }

  /** False when there was no Google id to remove. */
  async unlinkGoogle(userId: string): Promise<boolean> {
    return (await this.db.run('UPDATE users SET google_sub = NULL WHERE id = ? AND google_sub IS NOT NULL', userId)) > 0;
  }

  /**
   * Hands an account whose address was never verified to the person Google says owns it: the password,
   * the name, every session and every link of whoever registered it go, and so does their admin role,
   * their two-step sign-in and their study plans, whose reminders would now reach the owner.
   */
  async takeOver(userId: string, owner: { sub: string; name: string; email: string; isAdmin: boolean }, now: string): Promise<void> {
    await this.db.batch([
      sql(
        `UPDATE users SET google_sub = ?, name = ?, password_hash = NULL, is_admin = ?, email_verified_at = ?,
           two_factor_secret = NULL, two_factor_enabled_at = NULL, two_factor_step = NULL
         WHERE id = ? AND google_sub IS NULL AND email_verified_at IS NULL`,
        owner.sub,
        owner.name,
        owner.isAdmin ? 1 : 0,
        now,
        userId,
      ),
      sql('DELETE FROM user_sessions WHERE user_id = ?', userId),
      sql('DELETE FROM email_tokens WHERE user_id = ?', userId),
      sql('DELETE FROM pending_links WHERE email = ?', owner.email),
      sql('DELETE FROM recovery_codes WHERE user_id = ?', userId),
      sql('DELETE FROM study_plans WHERE user_id = ?', userId),
      sql('DELETE FROM unsubscribe_tokens WHERE user_id = ?', userId),
    ]);
  }

  /** Turns reminders off where the address has not been shown to be the user's yet. */
  async stopUnverifiedReminders(userId: string): Promise<void> {
    await this.db.run(
      `UPDATE study_plans SET reminders = 0
       WHERE user_id = ? AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email_verified_at IS NULL)`,
      userId,
      userId,
    );
  }

  async markVerified(userId: string, now: string): Promise<void> {
    await this.db.run('UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?', now, userId);
  }

  /** `from` makes it a change of exactly that password, so that two changes at once cannot both land. */
  async setPassword(userId: string, passwordHash: string, from?: string): Promise<boolean> {
    const changes = await this.db.run(
      `UPDATE users SET password_hash = ? WHERE id = ?${from === undefined ? '' : ' AND password_hash = ?'}`,
      passwordHash,
      userId,
      ...(from === undefined ? [] : [from]),
    );
    return changes > 0;
  }

  /** False when the user was an administrator already. */
  async makeAdmin(userId: string): Promise<boolean> {
    return (await this.db.run('UPDATE users SET is_admin = 1 WHERE id = ? AND is_admin = 0', userId)) > 0;
  }

  async setName(userId: string, name: string): Promise<void> {
    await this.db.run('UPDATE users SET name = ? WHERE id = ?', name, userId);
  }

  // ---- sessions

  /**
   * `replaces` is the session the same browser held, which ends in the same step. With `passwordHash`
   * or `googleSub`, the session is made only while that is still the password or the linked Google id:
   * false once it has been changed or removed.
   */
  async insertSession(
    tokenHash: string,
    userId: string,
    createdAt: string,
    expiresAt: string,
    { replaces, passwordHash, googleSub, device }: { replaces?: string | undefined; device?: string | undefined } & SessionProof = {},
  ): Promise<boolean> {
    const required = Object.entries({ password_hash: passwordHash, google_sub: googleSub }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    const results = await this.db.batch([
      ...purgeExpired(createdAt),
      ...(replaces === undefined ? [] : [sql('DELETE FROM user_sessions WHERE token_hash = ?', replaces)]),
      sql(
        `INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at, id, last_seen_at, device)
         SELECT ?, id, ?, ?, ?, ?, ? FROM users WHERE id = ?${required.map(([column]) => ` AND ${column} = ?`).join('')}`,
        tokenHash,
        createdAt,
        expiresAt,
        randomBytes(16).toString('hex'),
        createdAt,
        device ?? 'Unknown device',
        userId,
        ...required.map(([, value]) => value),
      ),
    ]);
    return results.at(-1)!.changes > 0;
  }

  async sessionUser(tokenHash: string, now: string): Promise<{ user: UserRecord; session: SessionRecord } | null> {
    const row = await this.db.get(
      `SELECT u.*, s.last_seen_at AS session_seen_at, s.two_factor_at AS session_two_factor_at
       FROM user_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
      tokenHash,
      now,
    );
    if (!row) return null;
    const text = (value: unknown) => (value === null ? null : String(value));
    return {
      user: toUser(row)!,
      session: { tokenHash, lastSeenAt: text(row.session_seen_at), twoFactorAt: text(row.session_two_factor_at) },
    };
  }

  /** Records a visit, unless one since `after` is recorded already. */
  async touchSession(tokenHash: string, now: string, after: string): Promise<void> {
    await this.db.run(
      'UPDATE user_sessions SET last_seen_at = ? WHERE token_hash = ? AND (last_seen_at IS NULL OR last_seen_at < ?)',
      now,
      tokenHash,
      after,
    );
  }

  /** The user's live sessions, newest first. */
  async listSessions(userId: string, now: string): Promise<ListedSession[]> {
    const [, listed] = await this.db.batch([
      sql('UPDATE user_sessions SET id = lower(hex(randomblob(16))) WHERE user_id = ? AND id IS NULL', userId),
      sql(
        `SELECT id, token_hash, ${DEVICE} AS device, created_at, COALESCE(last_seen_at, created_at) AS seen
         FROM user_sessions WHERE user_id = ? AND expires_at > ? ORDER BY created_at DESC, rowid DESC`,
        userId,
        now,
      ),
    ]);
    return listed!.rows.map((r) => ({
      id: String(r.id),
      tokenHash: String(r.token_hash),
      device: String(r.device),
      createdAt: String(r.created_at),
      lastSeenAt: String(r.seen),
    }));
  }

  /** False when the user has no such session, the current one aside. */
  async deleteOwnSession(userId: string, id: string, currentTokenHash: string): Promise<boolean> {
    const changes = await this.db.run(
      'DELETE FROM user_sessions WHERE id = ? AND user_id = ? AND token_hash <> ?',
      id,
      userId,
      currentTokenHash,
    );
    return changes > 0;
  }

  /** The number of sessions ended. */
  async deleteOtherSessions(userId: string, currentTokenHash: string): Promise<number> {
    return this.db.run('DELETE FROM user_sessions WHERE user_id = ? AND token_hash <> ?', userId, currentTokenHash);
  }

  async isCurrentSession(userId: string, id: string, tokenHash: string): Promise<boolean> {
    const row = await this.db.get(
      'SELECT 1 AS found FROM user_sessions WHERE token_hash = ? AND user_id = ? AND id = ?',
      tokenHash,
      userId,
      id,
    );
    return row !== undefined;
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.db.run('DELETE FROM user_sessions WHERE token_hash = ?', tokenHash);
  }

  async deleteSessions(userId: string): Promise<void> {
    await this.db.run('DELETE FROM user_sessions WHERE user_id = ?', userId);
  }

  // ---- links sent by email

  async insertEmailToken(
    tokenHash: string,
    { userId, email }: EmailToken,
    purpose: TokenPurpose,
    now: string,
    expiresAt: string,
  ): Promise<void> {
    await this.db.batch([
      ...purgeExpired(now),
      sql(
        'INSERT INTO email_tokens (token_hash, user_id, email, purpose, expires_at) VALUES (?, ?, ?, ?, ?)',
        tokenHash,
        userId,
        email,
        purpose,
        expiresAt,
      ),
    ]);
  }

  async hasEmailToken(tokenHash: string, purpose: TokenPurpose, now: string): Promise<boolean> {
    return (await this.db.get(`SELECT 1 AS found FROM email_tokens WHERE ${LIVE_TOKEN}`, tokenHash, purpose, now)) !== undefined;
  }

  /** Removes the link as it reads it, so it works once. */
  async takeEmailToken(tokenHash: string, purpose: TokenPurpose, now: string): Promise<EmailToken | null> {
    const row = await this.db.get(
      `DELETE FROM email_tokens WHERE ${LIVE_TOKEN} RETURNING user_id, email`,
      tokenHash,
      purpose,
      now,
    );
    return row ? { userId: String(row.user_id), email: String(row.email) } : null;
  }

  async deleteEmailTokens(userId: string, purpose: TokenPurpose): Promise<void> {
    await this.db.run('DELETE FROM email_tokens WHERE user_id = ? AND purpose = ?', userId, purpose);
  }

  // ---- Google sign-in

  async insertFlow(tokenHash: string, flow: OAuthFlow, now: string, expiresAt: string): Promise<void> {
    await this.db.batch([
      ...purgeExpired(now),
      sql(
        'INSERT INTO oauth_flows (token_hash, state, code_verifier, nonce, next, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        tokenHash,
        flow.state,
        flow.codeVerifier,
        flow.nonce,
        flow.next,
        expiresAt,
      ),
    ]);
  }

  /** Removes the flow as it reads it, so it works once. */
  async takeFlow(tokenHash: string, state: string, now: string): Promise<OAuthFlow | null> {
    const row = await this.db.get(
      'DELETE FROM oauth_flows WHERE token_hash = ? AND state = ? AND expires_at > ? RETURNING *',
      tokenHash,
      state,
      now,
    );
    return row
      ? { state: String(row.state), codeVerifier: String(row.code_verifier), nonce: String(row.nonce), next: String(row.next) }
      : null;
  }

  async insertPendingLink(tokenHash: string, link: PendingLink, now: string, expiresAt: string): Promise<void> {
    await this.db.batch([
      ...purgeExpired(now),
      sql(
        'INSERT INTO pending_links (token_hash, email, google_sub, expires_at) VALUES (?, ?, ?, ?)',
        tokenHash,
        link.email,
        link.googleSub,
        expiresAt,
      ),
    ]);
  }

  /** The Google id waiting for this address, removed as it is read; null when the token does not fit. */
  async takePendingLink(tokenHash: string, email: string, now: string): Promise<string | null> {
    const row = await this.db.get(
      'DELETE FROM pending_links WHERE token_hash = ? AND email = ? AND expires_at > ? RETURNING google_sub',
      tokenHash,
      email,
      now,
    );
    return row ? String(row.google_sub) : null;
  }
}
