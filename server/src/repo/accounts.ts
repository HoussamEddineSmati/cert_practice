/** Users, their sessions, and the short-lived state of Google sign-ins. */
import { sql, type Database, type Row, type Statement } from '../db/database.js';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  passwordHash: string | null;
  googleSub: string | null;
  isAdmin: boolean;
  createdAt: string;
}

export interface OAuthFlow {
  state: string;
  codeVerifier: string;
  nonce: string;
  next: string;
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
      }
    : null;

/** Sent along with every new short-lived row, so that dead ones do not pile up. */
const purgeExpired = (now: string): Statement[] =>
  ['user_sessions', 'oauth_flows', 'pending_links'].map((table) => sql(`DELETE FROM ${table} WHERE expires_at <= ?`, now));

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
      'INSERT INTO users (id, email, name, password_hash, google_sub, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      user.id,
      user.email,
      user.name,
      user.passwordHash,
      user.googleSub,
      user.isAdmin ? 1 : 0,
      user.createdAt,
    );
  }

  /** False when the account already has a Google id. `admin` also makes it an administrator. */
  async linkGoogle(userId: string, sub: string, admin: boolean): Promise<boolean> {
    const changes = await this.db.run(
      'UPDATE users SET google_sub = ?, is_admin = MAX(is_admin, ?) WHERE id = ? AND google_sub IS NULL',
      sub,
      admin ? 1 : 0,
      userId,
    );
    return changes > 0;
  }

  async makeAdmin(userId: string): Promise<void> {
    await this.db.run('UPDATE users SET is_admin = 1 WHERE id = ?', userId);
  }

  // ---- sessions

  /** `replaces` is the session the same browser held, which ends in the same step. */
  async insertSession(tokenHash: string, userId: string, createdAt: string, expiresAt: string, replaces?: string): Promise<void> {
    await this.db.batch([
      ...purgeExpired(createdAt),
      ...(replaces === undefined ? [] : [sql('DELETE FROM user_sessions WHERE token_hash = ?', replaces)]),
      sql(
        'INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
        tokenHash,
        userId,
        createdAt,
        expiresAt,
      ),
    ]);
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
