import { randomUUID, createHash } from 'node:crypto';

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';

import type { SQLiteDatabase } from '../db/database.js';
import type { AuthConfiguration } from './auth-config.js';
import {
  createAdminAuthMiddleware,
  requireSameOrigin,
} from './auth-middleware.js';
import { verifyPassword, hashPassword } from './password-hasher.js';
import {
  findActiveSession,
  listSessions,
  revokeAllSessions,
  revokeSession,
} from './session-repository.js';
import {
  createAccessToken,
  createRefreshToken,
  hashRefreshToken,
  verifyAccessToken,
} from './token-service.js';
import { asAuthenticatedRequest, type AdminUserSafe } from './auth-types.js';
import { FixedWindowRateLimiter } from '../security/fixed-window-rate-limiter.js';

const LOGIN_RATE_LIMIT = 10;
const LOGIN_RATE_WINDOW_MS = 60_000;
const COOKIE_NAME = 'admin_refresh_token';
const COOKIE_PATH = '/api/v1/admin/auth';
const MILLISECONDS_PER_SECOND = 1_000;
const UNAUTHORIZED = 401;
const TOO_MANY_REQUESTS = 429;
const NO_CONTENT = 204;
const USERNAME_MIN_LENGTH = 3;
const USERNAME_MAX_LENGTH = 64;
const PASSWORD_MIN_LENGTH = 12;
const PASSWORD_MAX_LENGTH = 512;
const USER_AGENT_MAX_LENGTH = 512;
const REFRESH_COOKIE_PATTERN = /(?:^|; )admin_refresh_token=([^;]*)/u;
const BEARER_PREFIX = 'Bearer ';

const credentialsSchema = z.strictObject({
  username: z
    .string()
    .trim()
    .min(USERNAME_MIN_LENGTH)
    .max(USERNAME_MAX_LENGTH)
    .regex(/^[A-Za-z0-9._-]+$/u),
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH),
});

function nowSeconds(): number {
  return Math.floor(Date.now() / MILLISECONDS_PER_SECOND);
}

function safeUser(row: {
  id: number;
  username: string;
  is_active: number;
  created_at: number;
  last_login_at: number | null;
}): AdminUserSafe {
  return {
    id: row.id,
    username: row.username,
    isActive: row.is_active === 1,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

function setRefreshCookie(
  response: Response,
  token: string,
  configuration: AuthConfiguration,
): void {
  const secure = configuration.secureCookies ? '; Secure' : '';
  response.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=${configuration.refreshTokenTtlSeconds}${secure}`,
  );
}

function clearRefreshCookie(
  response: Response,
  configuration: AuthConfiguration,
): void {
  const secure = configuration.secureCookies ? '; Secure' : '';
  response.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=${COOKIE_PATH}; Max-Age=0${secure}`,
  );
}

function getRefreshToken(request: Request): string | null {
  const cookie = request.get('Cookie')?.match(REFRESH_COOKIE_PATTERN)?.[1];
  return cookie === undefined || cookie.length === 0 ? null : cookie;
}

function audit(
  database: SQLiteDatabase,
  eventType: string,
  adminUserId: number | null,
  entityId: string | null,
  metadata?: Record<string, string>,
): void {
  database
    .prepare(
      'INSERT INTO audit_events (admin_user_id, event_type, entity_type, entity_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      adminUserId,
      eventType,
      'auth',
      entityId,
      metadata === undefined ? null : JSON.stringify(metadata),
      nowSeconds(),
    );
}

function getClientHash(request: Request): string | null {
  const ip = request.ip;
  return ip === undefined
    ? null
    : createHash('sha256').update(ip).digest('hex');
}

export function createAdminAuthRouter(
  database: SQLiteDatabase,
  configuration: AuthConfiguration,
): Router {
  const router = Router();
  const loginIpLimiter = new FixedWindowRateLimiter(
    LOGIN_RATE_LIMIT,
    LOGIN_RATE_WINDOW_MS,
  );
  const loginIdentityLimiter = new FixedWindowRateLimiter(
    LOGIN_RATE_LIMIT,
    LOGIN_RATE_WINDOW_MS,
  );
  const requireAuth = createAdminAuthMiddleware(database, configuration);
  const allowedOrigin =
    process.env.PUBLIC_APP_URL === undefined
      ? null
      : new URL(process.env.PUBLIC_APP_URL).origin;

  router.use(requireSameOrigin(allowedOrigin));

  router.post(
    '/api/v1/admin/auth/login',
    async (request: Request, response: Response): Promise<void> => {
      const body = request.body as unknown;
      const username =
        typeof body === 'object' &&
        body !== null &&
        'username' in body &&
        typeof body.username === 'string'
          ? body.username
          : '';
      const limiterKey = `${request.ip}:${username.trim().toLowerCase()}`;
      const clientIp = request.ip ?? 'unknown';

      if (
        !loginIpLimiter.consume(clientIp) ||
        !loginIdentityLimiter.consume(limiterKey)
      ) {
        response
          .status(TOO_MANY_REQUESTS)
          .json({ error: 'Too many login attempts' });
        return;
      }

      const parsed = credentialsSchema.safeParse(request.body);
      const credentials = parsed.success ? parsed.data : null;
      const row =
        credentials !== null
          ? (database
              .prepare(
                'SELECT id, username, password_hash, is_active, created_at, last_login_at FROM admin_users WHERE username = ? COLLATE NOCASE',
              )
              .get(credentials.username) as
              | {
                  id: number;
                  username: string;
                  password_hash: string;
                  is_active: number;
                  created_at: number;
                  last_login_at: number | null;
                }
              | undefined)
          : undefined;
      const passwordMatches =
        row === undefined || credentials === null
          ? false
          : await verifyPassword(row.password_hash, credentials.password);

      if (row === undefined || row.is_active !== 1 || !passwordMatches) {
        audit(
          database,
          row?.is_active === 0 ? 'login_blocked_inactive' : 'login_failure',
          row?.id ?? null,
          null,
        );
        response
          .status(UNAUTHORIZED)
          .json({ error: 'Invalid username or password' });
        return;
      }

      const now = nowSeconds();
      const sessionId = randomUUID();
      const familyId = randomUUID();
      const refreshToken = createRefreshToken();
      const refreshHash = hashRefreshToken(refreshToken);
      const expiresAt = now + configuration.refreshTokenTtlSeconds;
      database.transaction((): void => {
        database
          .prepare(
            'INSERT INTO auth_sessions (id, admin_user_id, refresh_token_hash, created_at, last_used_at, expires_at, user_agent, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            sessionId,
            row.id,
            refreshHash,
            now,
            now,
            expiresAt,
            request.get('User-Agent')?.slice(0, USER_AGENT_MAX_LENGTH) ?? null,
            getClientHash(request),
          );
        database
          .prepare(
            'INSERT INTO auth_refresh_tokens (session_id, family_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run(sessionId, familyId, refreshHash, now, expiresAt);
        database
          .prepare(
            'UPDATE admin_users SET last_login_at = ?, updated_at = ? WHERE id = ?',
          )
          .run(now, now, row.id);
        audit(database, 'login_success', row.id, sessionId);
      })();

      const access = await createAccessToken(
        { adminUserId: row.id, sessionId },
        configuration,
      );
      setRefreshCookie(response, refreshToken, configuration);
      response.json({
        accessToken: access.token,
        admin: safeUser(row),
        sessionId,
      });
    },
  );

  router.post(
    '/api/v1/admin/auth/refresh',
    async (request: Request, response: Response): Promise<void> => {
      const refreshToken = getRefreshToken(request);

      if (refreshToken === null) {
        response
          .status(UNAUTHORIZED)
          .json({ error: 'Refresh authentication required' });
        return;
      }

      const tokenHash = hashRefreshToken(refreshToken);
      const tokenRow = database
        .prepare(
          'SELECT id, session_id, family_id, expires_at, used_at, revoked_at FROM auth_refresh_tokens WHERE token_hash = ?',
        )
        .get(tokenHash) as
        | {
            id: number;
            session_id: string;
            family_id: string;
            expires_at: number;
            used_at: number | null;
            revoked_at: number | null;
          }
        | undefined;
      const now = nowSeconds();

      if (tokenRow === undefined) {
        response
          .status(UNAUTHORIZED)
          .json({ error: 'Refresh authentication failed' });
        return;
      }

      const sessionRow = database
        .prepare(
          'SELECT id, admin_user_id, expires_at, revoked_at FROM auth_sessions WHERE id = ?',
        )
        .get(tokenRow.session_id) as
        | {
            id: string;
            admin_user_id: number;
            expires_at: number;
            revoked_at: number | null;
          }
        | undefined;

      if (tokenRow.used_at !== null || tokenRow.revoked_at !== null) {
        database.transaction((): void => {
          database
            .prepare(
              'UPDATE auth_sessions SET revoked_at = COALESCE(revoked_at, ?), revoke_reason = COALESCE(revoke_reason, ?) WHERE id = ?',
            )
            .run(now, 'refresh-token-reuse', tokenRow.session_id);
          database
            .prepare(
              'UPDATE auth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE family_id = ?',
            )
            .run(now, tokenRow.family_id);
          audit(
            database,
            'refresh_reuse_detected',
            sessionRow?.admin_user_id ?? null,
            tokenRow.session_id,
          );
        })();
        clearRefreshCookie(response, configuration);
        response
          .status(UNAUTHORIZED)
          .json({ error: 'Refresh authentication failed' });
        return;
      }

      if (
        sessionRow === undefined ||
        sessionRow.revoked_at !== null ||
        sessionRow.expires_at <= now ||
        tokenRow.expires_at <= now
      ) {
        response
          .status(UNAUTHORIZED)
          .json({ error: 'Refresh authentication failed' });
        return;
      }

      const admin = database
        .prepare(
          'SELECT id, username, is_active, created_at, last_login_at FROM admin_users WHERE id = ?',
        )
        .get(sessionRow.admin_user_id) as
        | {
            id: number;
            username: string;
            is_active: number;
            created_at: number;
            last_login_at: number | null;
          }
        | undefined;

      if (admin === undefined || admin.is_active !== 1) {
        response
          .status(UNAUTHORIZED)
          .json({ error: 'Refresh authentication failed' });
        return;
      }

      const nextRefreshToken = createRefreshToken();
      const nextHash = hashRefreshToken(nextRefreshToken);
      const access = await createAccessToken(
        { adminUserId: admin.id, sessionId: sessionRow.id },
        configuration,
      );
      database.transaction((): void => {
        database
          .prepare(
            'UPDATE auth_refresh_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL',
          )
          .run(now, tokenRow.id);
        database
          .prepare(
            'INSERT INTO auth_refresh_tokens (session_id, family_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
          )
          .run(
            sessionRow.id,
            tokenRow.family_id,
            nextHash,
            now,
            sessionRow.expires_at,
          );
        database
          .prepare(
            'UPDATE auth_sessions SET refresh_token_hash = ?, last_used_at = ? WHERE id = ?',
          )
          .run(nextHash, now, sessionRow.id);
        audit(database, 'refresh', admin.id, sessionRow.id);
      })();
      setRefreshCookie(response, nextRefreshToken, configuration);
      response.json({
        accessToken: access.token,
        admin: safeUser(admin),
        sessionId: sessionRow.id,
      });
    },
  );

  router.post(
    '/api/v1/admin/auth/logout',
    async (request: Request, response: Response): Promise<void> => {
      const header = request.get('Authorization');
      const token =
        header?.startsWith(BEARER_PREFIX) === true
          ? header.slice(BEARER_PREFIX.length)
          : null;
      const context =
        token === null ? null : await verifyAccessToken(token, configuration);
      const now = nowSeconds();

      if (
        context !== null &&
        findActiveSession(
          database,
          context.sessionId,
          context.adminUserId,
          now,
        ) !== null
      ) {
        revokeSession(
          database,
          context.sessionId,
          context.adminUserId,
          now,
          'logout',
        );
        audit(database, 'logout', context.adminUserId, context.sessionId);
      }

      clearRefreshCookie(response, configuration);
      response.status(NO_CONTENT).send();
    },
  );

  router.get(
    '/api/v1/admin/auth/me',
    requireAuth,
    (request: Request, response: Response): void => {
      const authenticated = asAuthenticatedRequest(request);
      const row = database
        .prepare(
          'SELECT id, username, is_active, created_at, last_login_at FROM admin_users WHERE id = ?',
        )
        .get(authenticated.auth.adminUserId) as {
        id: number;
        username: string;
        is_active: number;
        created_at: number;
        last_login_at: number | null;
      };
      const session = findActiveSession(
        database,
        authenticated.auth.sessionId,
        authenticated.auth.adminUserId,
        nowSeconds(),
      );
      response.json({ admin: safeUser(row), session });
    },
  );

  router.get(
    '/api/v1/admin/auth/sessions',
    requireAuth,
    (request: Request, response: Response): void => {
      const authenticated = asAuthenticatedRequest(request);
      const sessions = listSessions(
        database,
        authenticated.auth.adminUserId,
      ).map((session) => {
        const { ipHash } = session;
        void ipHash;
        const { ipHash: ignoredIpHash, ...safeSession } = session;
        void ignoredIpHash;

        return {
          ...safeSession,
          current: session.id === authenticated.auth.sessionId,
        };
      });
      response.json({ sessions });
    },
  );

  router.post(
    '/api/v1/admin/auth/sessions/:id/revoke',
    requireAuth,
    (request: Request<{ id: string }>, response: Response): void => {
      const authenticated = asAuthenticatedRequest(request);
      revokeSession(
        database,
        request.params.id,
        authenticated.auth.adminUserId,
        nowSeconds(),
        'manual-revoke',
      );
      audit(
        database,
        'revoke_session',
        authenticated.auth.adminUserId,
        request.params.id,
      );
      response.status(NO_CONTENT).send();
    },
  );

  router.post(
    '/api/v1/admin/auth/sessions/revoke-all',
    requireAuth,
    (request: Request, response: Response): void => {
      const authenticated = asAuthenticatedRequest(request);
      const keepCurrent = request.query.keepCurrent === 'true';
      revokeAllSessions(
        database,
        authenticated.auth.adminUserId,
        nowSeconds(),
        keepCurrent ? authenticated.auth.sessionId : undefined,
      );
      audit(
        database,
        'revoke_all_sessions',
        authenticated.auth.adminUserId,
        null,
        { keepCurrent: String(keepCurrent) },
      );
      response.status(NO_CONTENT).send();
    },
  );

  return router;
}

export { hashPassword };
