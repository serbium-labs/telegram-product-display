import type { NextFunction, Request, Response } from 'express';

import type { SQLiteDatabase } from '../db/database.js';
import { findActiveSession } from './session-repository.js';
import type { AuthConfiguration } from './auth-config.js';
import { verifyAccessToken } from './token-service.js';
import { asAuthenticatedRequest } from './auth-types.js';

const UNAUTHORIZED_STATUS = 401;
const FORBIDDEN_STATUS = 403;
const MILLISECONDS_PER_SECOND = 1_000;
const ACCESS_TOKEN_PREFIX = 'Bearer ';

export function createAdminAuthMiddleware(
  database: SQLiteDatabase,
  configuration: AuthConfiguration,
): (request: Request, response: Response, next: NextFunction) => Promise<void> {
  return async (
    request: Request,
    response: Response,
    next: NextFunction,
  ): Promise<void> => {
    const header = request.get('Authorization');

    if (header === undefined || !header.startsWith(ACCESS_TOKEN_PREFIX)) {
      response
        .status(UNAUTHORIZED_STATUS)
        .json({ error: 'Authentication required' });
      return;
    }

    const context = await verifyAccessToken(
      header.slice(ACCESS_TOKEN_PREFIX.length),
      configuration,
    );

    if (context === null) {
      response
        .status(UNAUTHORIZED_STATUS)
        .json({ error: 'Authentication required' });
      return;
    }

    const now = Math.floor(Date.now() / MILLISECONDS_PER_SECOND);
    const session = findActiveSession(
      database,
      context.sessionId,
      context.adminUserId,
      now,
    );
    const admin = database
      .prepare('SELECT id FROM admin_users WHERE id = ? AND is_active = 1')
      .get(context.adminUserId);

    if (session === null || admin === undefined) {
      response
        .status(UNAUTHORIZED_STATUS)
        .json({ error: 'Authentication required' });
      return;
    }

    database
      .prepare('UPDATE auth_sessions SET last_used_at = ? WHERE id = ?')
      .run(now, context.sessionId);
    asAuthenticatedRequest(request).auth = context;
    next();
  };
}

export function requireSameOrigin(
  rawOrigins: string = process.env.ADMIN_ALLOWED_ORIGINS ?? '',
): (request: Request, response: Response, next: NextFunction) => void {
  const allowedOrigins = rawOrigins
    .split(',')
    .map((value): string => value.trim())
    .filter(Boolean);
  for (const origin of allowedOrigins) {
    const url = new URL(origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) {
      throw new Error(
        'ADMIN_ALLOWED_ORIGINS must contain HTTP(S) origins without paths',
      );
    }
  }
  return (request: Request, response: Response, next: NextFunction): void => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      next();
      return;
    }

    const origin = request.get('Origin');

    if (origin !== undefined && !allowedOrigins.includes(origin)) {
      response
        .status(FORBIDDEN_STATUS)
        .json({ error: 'Origin is not allowed' });
      return;
    }

    next();
  };
}
