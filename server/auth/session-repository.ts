import type { SQLiteDatabase } from '../db/database.js';

export interface SessionRecord {
  readonly id: string;
  readonly adminUserId: number;
  readonly createdAt: number;
  readonly lastUsedAt: number;
  readonly expiresAt: number;
  readonly revokedAt: number | null;
  readonly userAgent: string | null;
  readonly ipHash: string | null;
}

interface SessionRow {
  id: string;
  admin_user_id: number;
  created_at: number;
  last_used_at: number;
  expires_at: number;
  revoked_at: number | null;
  user_agent: string | null;
  ip_hash: string | null;
}

function mapSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    adminUserId: row.admin_user_id,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    userAgent: row.user_agent,
    ipHash: row.ip_hash,
  };
}

export function findActiveSession(
  database: SQLiteDatabase,
  sessionId: string,
  adminUserId: number,
  now: number,
): SessionRecord | null {
  const row = database
    .prepare(
      `SELECT id, admin_user_id, created_at, last_used_at, expires_at, revoked_at, user_agent, ip_hash
       FROM auth_sessions
       WHERE id = ? AND admin_user_id = ? AND revoked_at IS NULL AND expires_at > ?`,
    )
    .get(sessionId, adminUserId, now) as SessionRow | undefined;

  return row === undefined ? null : mapSession(row);
}

export function listSessions(
  database: SQLiteDatabase,
  adminUserId: number,
): readonly SessionRecord[] {
  const rows = database
    .prepare(
      `SELECT id, admin_user_id, created_at, last_used_at, expires_at, revoked_at, user_agent, ip_hash
       FROM auth_sessions WHERE admin_user_id = ? ORDER BY created_at DESC`,
    )
    .all(adminUserId) as SessionRow[];

  return rows.map(mapSession);
}

export function revokeSession(
  database: SQLiteDatabase,
  sessionId: string,
  adminUserId: number,
  now: number,
  reason: string,
): void {
  database
    .prepare(
      `UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, ?)
       WHERE id = ? AND admin_user_id = ?`,
    )
    .run(now, reason, sessionId, adminUserId);
}

export function revokeAllSessions(
  database: SQLiteDatabase,
  adminUserId: number,
  now: number,
  exceptSessionId?: string,
): void {
  if (exceptSessionId === undefined) {
    database
      .prepare(
        'UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, ?) WHERE admin_user_id = ?',
      )
      .run(now, 'revoke-all', adminUserId);
    return;
  }

  database
    .prepare(
      'UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, ?) WHERE admin_user_id = ? AND id != ?',
    )
    .run(now, 'revoke-all', adminUserId, exceptSessionId);
}
