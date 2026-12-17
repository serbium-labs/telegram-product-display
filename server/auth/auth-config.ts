const ACCESS_TOKEN_TTL_SECONDS = 600;
const REFRESH_TOKEN_TTL_SECONDS = 604_800;
const MINIMUM_JWT_SECRET_LENGTH = 32;
const MINIMUM_JWT_SECRET_UNIQUE_CHARACTERS = 16;
const PRODUCTION_ENVIRONMENT = 'production';

export interface AuthConfiguration {
  readonly jwtSecret: Uint8Array;
  readonly issuer: string;
  readonly audience: string;
  readonly accessTokenTtlSeconds: number;
  readonly refreshTokenTtlSeconds: number;
  readonly secureCookies: boolean;
}

export function resolveAuthConfiguration(
  environment: NodeJS.ProcessEnv = process.env,
): AuthConfiguration {
  const secret = environment.JWT_SECRET;
  const issuer = environment.JWT_ISSUER ?? 'telegram-shop';
  const audience = environment.JWT_AUDIENCE ?? 'telegram-shop-admin';
  const isProduction = environment.NODE_ENV === PRODUCTION_ENVIRONMENT;

  const hasWeakSecret =
    secret === undefined ||
    secret.length < MINIMUM_JWT_SECRET_LENGTH ||
    new Set(secret).size < MINIMUM_JWT_SECRET_UNIQUE_CHARACTERS ||
    secret.toLowerCase().includes('replace_with');

  if (hasWeakSecret) {
    throw new Error('JWT_SECRET must be at least 32 characters long');
  }

  if (isProduction && environment.COOKIE_SECURE !== 'true') {
    throw new Error('COOKIE_SECURE=true is required in production');
  }

  return {
    jwtSecret: Buffer.from(secret, 'utf8'),
    issuer,
    audience,
    accessTokenTtlSeconds: ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: REFRESH_TOKEN_TTL_SECONDS,
    secureCookies: isProduction || environment.COOKIE_SECURE === 'true',
  };
}
