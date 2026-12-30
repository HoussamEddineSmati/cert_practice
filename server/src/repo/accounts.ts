/** Users, their sessions, and the short-lived state of Google sign-ins. */
import type { Database } from '../db/database.js';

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

const toUser = (row: Record<string, unknown> | undefined): UserRecord | null =>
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

export class AccountRepository {
  constructor(private readonly db: Database) {}

  // ---- users

  hasUsers(): boolean {
    return this.db.prepare('SELECT 1 FROM users LIMIT 1').get() !== undefined;
  }

  findByEmail(email: string): UserRecord | null {
    return toUser(this.db.prepare('SELECT * FROM users WHERE email = ?').get(email));
  }

  findByGoogleSub(sub: string): UserRecord | null {
    return toUser(this.db.prepare('SELECT * FROM users WHERE google_sub = ?').get(sub));
  }

  insert(user: UserRecord): void {
    this.db
      .prepare('INSERT INTO users (id, email, name, password_hash, google_sub, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(user.id, user.email, user.name, user.passwordHash, user.googleSub, user.isAdmin ? 1 : 0, user.createdAt);
  }

  linkGoogle(userId: string, sub: string): void {
    this.db.prepare('UPDATE users SET google_sub = ? WHERE id = ?').run(sub, userId);
  }

  makeAdmin(userId: string): void {
    this.db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(userId);
  }

  // ---- sessions

  insertSession(tokenHash: string, userId: string, createdAt: string, expiresAt: string): void {
    this.db
      .prepare('INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, userId, createdAt, expiresAt);
  }

  sessionUser(tokenHash: string, now: string): UserRecord | null {
    return toUser(
      this.db
        .prepare(
          `SELECT u.* FROM user_sessions s JOIN users u ON u.id = s.user_id
           WHERE s.token_hash = ? AND s.expires_at > ?`,
        )
        .get(tokenHash, now),
    );
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(tokenHash);
  }

  // ---- Google sign-in

  insertFlow(tokenHash: string, flow: OAuthFlow, expiresAt: string): void {
    this.db
      .prepare('INSERT INTO oauth_flows (token_hash, state, code_verifier, nonce, next, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(tokenHash, flow.state, flow.codeVerifier, flow.nonce, flow.next, expiresAt);
  }

  /** Removes the flow as it reads it, so it works once. */
  takeFlow(tokenHash: string, state: string, now: string): OAuthFlow | null {
    const row = this.db
      .prepare('DELETE FROM oauth_flows WHERE token_hash = ? AND state = ? AND expires_at > ? RETURNING *')
      .get(tokenHash, state, now);
    return row
      ? { state: String(row.state), codeVerifier: String(row.code_verifier), nonce: String(row.nonce), next: String(row.next) }
      : null;
  }

  insertPendingLink(tokenHash: string, link: PendingLink, expiresAt: string): void {
    this.db
      .prepare('INSERT INTO pending_links (token_hash, email, google_sub, expires_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, link.email, link.googleSub, expiresAt);
  }

  pendingLink(tokenHash: string, now: string): PendingLink | null {
    const row = this.db.prepare('SELECT * FROM pending_links WHERE token_hash = ? AND expires_at > ?').get(tokenHash, now);
    return row ? { email: String(row.email), googleSub: String(row.google_sub) } : null;
  }

  deletePendingLink(tokenHash: string): void {
    this.db.prepare('DELETE FROM pending_links WHERE token_hash = ?').run(tokenHash);
  }

  purgeExpired(now: string): void {
    for (const table of ['user_sessions', 'oauth_flows', 'pending_links']) {
      this.db.prepare(`DELETE FROM ${table} WHERE expires_at <= ?`).run(now);
    }
  }
}
