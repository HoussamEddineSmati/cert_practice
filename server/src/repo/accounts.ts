/** Users, their sessions, the links sent to them by email, and the short-lived state of Google sign-ins. */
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
      }
    : null;

/** Sent along with every new short-lived row, so that dead ones do not pile up. */
const purgeExpired = (now: string): Statement[] =>
  ['user_sessions', 'oauth_flows', 'pending_links', 'email_tokens'].map((table) =>
    sql(`DELETE FROM ${table} WHERE expires_at <= ?`, now),
  );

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

  /** False when the account already has a Google id. Google has verified the address, so it counts from `now`. */
  async linkGoogle(userId: string, sub: string, now: string): Promise<boolean> {
    const changes = await this.db.run(
      'UPDATE users SET google_sub = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ? AND google_sub IS NULL',
      sub,
      now,
      userId,
    );
    return changes > 0;
  }

  /** False when there was no Google id to remove. */
  async unlinkGoogle(userId: string): Promise<boolean> {
    return (await this.db.run('UPDATE users SET google_sub = NULL WHERE id = ? AND google_sub IS NOT NULL', userId)) > 0;
  }

  /**
   * Hands an account whose address was never verified to the person Google says owns it: the password,
   * the name, every session and every link of whoever registered it go, and so does their admin role.
   */
  async takeOver(userId: string, owner: { sub: string; name: string; email: string; isAdmin: boolean }, now: string): Promise<void> {
    await this.db.batch([
      sql(
        `UPDATE users SET google_sub = ?, name = ?, password_hash = NULL, is_admin = ?, email_verified_at = ?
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
    ]);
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

  async makeAdmin(userId: string): Promise<void> {
    await this.db.run('UPDATE users SET is_admin = 1 WHERE id = ?', userId);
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
    { replaces, passwordHash, googleSub }: { replaces?: string | undefined } & SessionProof = {},
  ): Promise<boolean> {
    const required = Object.entries({ password_hash: passwordHash, google_sub: googleSub }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    );
    const results = await this.db.batch([
      ...purgeExpired(createdAt),
      ...(replaces === undefined ? [] : [sql('DELETE FROM user_sessions WHERE token_hash = ?', replaces)]),
      sql(
        `INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at)
         SELECT ?, id, ?, ? FROM users WHERE id = ?${required.map(([column]) => ` AND ${column} = ?`).join('')}`,
        tokenHash,
        createdAt,
        expiresAt,
        userId,
        ...required.map(([, value]) => value),
      ),
    ]);
    return results.at(-1)!.changes > 0;
  }

  async sessionUser(tokenHash: string, now: string): Promise<UserRecord | null> {
    return toUser(
      await this.db.get(
        `SELECT u.* FROM user_sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
        tokenHash,
        now,
      ),
    );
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
