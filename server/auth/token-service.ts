import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { SignJWT, jwtVerify, type JWTPayload } from 'jose';

import type { AuthConfiguration } from './auth-config.js';
import type { AuthContext } from './auth-types.js';

interface AccessClaims extends JWTPayload {
  readonly sid: string;
  readonly uid: number;
}

const REFRESH_TOKEN_BYTES = 48;

export function hashRefreshToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function createRefreshToken(): string {
  return randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');
}

export function createTokenId(): string {
  return randomUUID();
}

export async function createAccessToken(
  context: Omit<AuthContext, 'tokenId'>,
  configuration: AuthConfiguration,
): Promise<{ token: string; tokenId: string }> {
  const tokenId = createTokenId();
  const token = await new SignJWT({
    sid: context.sessionId,
    uid: context.adminUserId,
  })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setIssuer(configuration.issuer)
    .setAudience(configuration.audience)
    .setSubject(String(context.adminUserId))
    .setJti(tokenId)
    .setIssuedAt()
    .setExpirationTime(`${configuration.accessTokenTtlSeconds}s`)
    .sign(configuration.jwtSecret);

  return { token, tokenId };
}

export async function verifyAccessToken(
  token: string,
  configuration: AuthConfiguration,
): Promise<AuthContext | null> {
  try {
    const result = await jwtVerify<AccessClaims>(
      token,
      configuration.jwtSecret,
      {
        issuer: configuration.issuer,
        audience: configuration.audience,
        algorithms: ['HS256'],
      },
    );
    const { payload } = result;

    if (
      typeof payload.sid !== 'string' ||
      typeof payload.uid !== 'number' ||
      !Number.isSafeInteger(payload.uid) ||
      typeof payload.jti !== 'string'
    ) {
      return null;
    }

    return {
      adminUserId: payload.uid,
      sessionId: payload.sid,
      tokenId: payload.jti,
    };
  } catch {
    return null;
  }
}
