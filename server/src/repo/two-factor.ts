/** The two-step secret of a user, their recovery codes, and which session has confirmed a code. */
import { sql, type Database, type Statement } from '../db/database.js';

export interface StoredSecret {
  /** Encrypted; null when nothing was set up. */
  secret: string | null;
  enabled: boolean;
  /** The time step of the last code used. */
  step: number | null;
}

const insertCodes = (userId: string, hashes: string[]): Statement[] => [
  sql('DELETE FROM recovery_codes WHERE user_id = ?', userId),
  ...hashes.map((hash) => sql('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)', userId, hash)),
];

export class TwoFactorRepository {
  constructor(private readonly db: Database) {}

  async secret(userId: string): Promise<StoredSecret | null> {
    const row = await this.db.get(
      'SELECT two_factor_secret, two_factor_enabled_at, two_factor_step FROM users WHERE id = ?',
      userId,
    );
    if (!row) return null;
    return {
      secret: row.two_factor_secret === null ? null : String(row.two_factor_secret),
      enabled: row.two_factor_enabled_at !== null,
      step: row.two_factor_step === null ? null : Number(row.two_factor_step),
    };
  }

  /** A secret that is not in use yet; one that is stays as it is. */
  async setPending(userId: string, encrypted: string): Promise<void> {
    await this.db.run(
      `UPDATE users SET two_factor_secret = ?, two_factor_step = NULL
       WHERE id = ? AND two_factor_enabled_at IS NULL`,
      encrypted,
      userId,
    );
  }

  /** Call in the transaction that checked the code against the pending secret. */
  async enable(userId: string, tokenHash: string, step: number, now: string, codeHashes: string[]): Promise<void> {
    await this.db.batch([
      sql('UPDATE users SET two_factor_enabled_at = ?, two_factor_step = ? WHERE id = ?', now, step, userId),
      ...insertCodes(userId, codeHashes),
      sql('UPDATE user_sessions SET two_factor_at = ? WHERE token_hash = ?', now, tokenHash),
      sql('DELETE FROM user_sessions WHERE user_id = ? AND token_hash <> ?', userId, tokenHash),
    ]);
  }

  async disable(userId: string): Promise<void> {
    await this.db.batch([
      sql(
        'UPDATE users SET two_factor_secret = NULL, two_factor_enabled_at = NULL, two_factor_step = NULL WHERE id = ?',
        userId,
      ),
      sql('DELETE FROM recovery_codes WHERE user_id = ?', userId),
      sql('UPDATE user_sessions SET two_factor_at = NULL WHERE user_id = ?', userId),
    ]);
  }

  async confirm(tokenHash: string, now: string): Promise<void> {
    await this.db.run('UPDATE user_sessions SET two_factor_at = ? WHERE token_hash = ?', now, tokenHash);
  }

  async sessionStart(tokenHash: string): Promise<string | null> {
    const row = await this.db.get('SELECT created_at FROM user_sessions WHERE token_hash = ?', tokenHash);
    return row ? String(row.created_at) : null;
  }

  /** False when a code of this step or a later one has been used. */
  async useStep(userId: string, step: number): Promise<boolean> {
    const changes = await this.db.run(
      'UPDATE users SET two_factor_step = ? WHERE id = ? AND (two_factor_step IS NULL OR two_factor_step < ?)',
      step,
      userId,
      step,
    );
    return changes > 0;
  }

  /** Removes the code as it reads it, so it works once. */
  async takeRecoveryCode(userId: string, hash: string): Promise<boolean> {
    return (await this.db.run('DELETE FROM recovery_codes WHERE user_id = ? AND code_hash = ?', userId, hash)) > 0;
  }

  async replaceRecoveryCodes(userId: string, hashes: string[]): Promise<void> {
    await this.db.batch(insertCodes(userId, hashes));
  }
}
