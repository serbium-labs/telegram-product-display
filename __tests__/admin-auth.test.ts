// @vitest-environment node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import request, { type Response } from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { createApp } from '../server/app.js';
import { hashPassword } from '../server/auth/password-hasher.js';
import {
  resolveAuthConfiguration,
  type AuthConfiguration,
} from '../server/auth/auth-config.js';
import {
  openMigratedDatabase,
  type SQLiteDatabase,
} from '../server/db/database.js';

const PASSWORD = 'correct horse battery staple';
const USERNAME = 'admin';
const AUTH_CONFIGURATION: AuthConfiguration = {
  jwtSecret: Buffer.from('test-jwt-secret-that-is-long-enough-123', 'utf8'),
  issuer: 'test-issuer',
  audience: 'test-audience',
  accessTokenTtlSeconds: 600,
  refreshTokenTtlSeconds: 604_800,
  secureCookies: false,
};
const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_UNAUTHORIZED = 401;
const HTTP_TOO_MANY_REQUESTS = 429;
const SESSION_COUNT = 2;
const LOGIN_ATTEMPTS_BEFORE_LIMIT = 10;

interface TestContext {
  readonly database: SQLiteDatabase;
  readonly databasePath: string;
  readonly app: ReturnType<typeof createApp>;
}

const contexts: TestContext[] = [];

async function createContext(): Promise<TestContext> {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'telegram-shop-auth-'),
  );
  const databasePath = path.join(directory, 'auth.sqlite');
  const database = openMigratedDatabase(databasePath);
  const passwordHash = await hashPassword(PASSWORD);

  database
    .prepare(
      'INSERT INTO admin_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
    )
    .run(USERNAME, passwordHash, 1, 1);
  const app = createApp({
    database,
    authConfiguration: AUTH_CONFIGURATION,
    purchaseConfiguration: null,
  });
  const context = { database, databasePath, app };
  contexts.push(context);
  return context;
}

function closeContext(context: TestContext): void {
  context.database.close();
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${context.databasePath}${suffix}`, { force: true });
  }
  fs.rmSync(path.dirname(context.databasePath), {
    recursive: true,
    force: true,
  });
}

afterEach((): void => {
  contexts.splice(0).forEach(closeContext);
});

async function login(app: ReturnType<typeof createApp>): Promise<Response> {
  return request(app)
    .post('/api/v1/admin/auth/login')
    .send({ username: USERNAME, password: PASSWORD });
}

function accessToken(response: Response): string {
  return (response.body as { accessToken: string }).accessToken;
}

function refreshCookie(response: Response): string {
  return response.headers['set-cookie']?.[0]?.split(';')[0] ?? '';
}

function refreshCookieHeader(response: Response): string {
  return response.headers['set-cookie']?.[0] ?? '';
}

describe('admin authentication', (): void => {
  it('rejects weak production JWT configuration', (): void => {
    expect(() =>
      resolveAuthConfiguration({
        NODE_ENV: 'production',
        JWT_SECRET: 'replace_with_a_secret_that_is_long_but_weak',
        COOKIE_SECURE: 'true',
      }),
    ).toThrow();
    expect(() =>
      resolveAuthConfiguration({
        NODE_ENV: 'production',
        JWT_SECRET: 'A-strong-test-secret-with-many-unique-characters-123!',
        COOKIE_SECURE: 'false',
      }),
    ).toThrow();
  });

  it('logs in, exposes safe data, and immediately invalidates access after logout', async (): Promise<void> => {
    const { app } = await createContext();
    const loginResponse = await login(app);

    expect(loginResponse.status).toBe(HTTP_OK);
    expect(refreshCookieHeader(loginResponse)).toContain('HttpOnly');
    expect(refreshCookieHeader(loginResponse)).toContain('SameSite=Strict');
    const loginBody = loginResponse.body as { admin: Record<string, unknown> };
    expect(loginBody.admin).not.toHaveProperty('password_hash');
    expect(loginBody).not.toHaveProperty('refreshToken');

    const token = accessToken(loginResponse);
    const meResponse = await request(app)
      .get('/api/v1/admin/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(meResponse.status).toBe(HTTP_OK);

    const logoutResponse = await request(app)
      .post('/api/v1/admin/auth/logout')
      .set('Authorization', `Bearer ${token}`)
      .set('Cookie', refreshCookie(loginResponse));
    expect(logoutResponse.status).toBe(HTTP_NO_CONTENT);
    expect(refreshCookieHeader(logoutResponse)).toContain('Max-Age=0');
    expect(refreshCookieHeader(logoutResponse)).toContain(
      'Path=/api/v1/admin/auth',
    );

    const repeatedLogout = await request(app)
      .post('/api/v1/admin/auth/logout')
      .set('Authorization', `Bearer ${token}`)
      .set('Cookie', refreshCookie(loginResponse));
    expect(repeatedLogout.status).toBe(HTTP_NO_CONTENT);

    const afterLogout = await request(app)
      .get('/api/v1/admin/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(afterLogout.status).toBe(HTTP_UNAUTHORIZED);
  });

  it('uses the same response for unknown and incorrect credentials', async (): Promise<void> => {
    const { app } = await createContext();
    const unknown = await request(app)
      .post('/api/v1/admin/auth/login')
      .send({ username: 'missing', password: PASSWORD });
    const wrong = await request(app)
      .post('/api/v1/admin/auth/login')
      .send({ username: USERNAME, password: 'wrong password that is long' });

    expect(unknown.status).toBe(HTTP_UNAUTHORIZED);
    expect(wrong.status).toBe(HTTP_UNAUTHORIZED);
    expect(unknown.body).toEqual(wrong.body);
  });

  it('blocks inactive administrators and rate limits repeated login failures', async (): Promise<void> => {
    const { app, database } = await createContext();
    database
      .prepare('UPDATE admin_users SET is_active = 0 WHERE username = ?')
      .run(USERNAME);
    const inactive = await login(app);
    expect(inactive.status).toBe(HTTP_UNAUTHORIZED);

    database
      .prepare('UPDATE admin_users SET is_active = 1 WHERE username = ?')
      .run(USERNAME);
    for (let attempt = 0; attempt < LOGIN_ATTEMPTS_BEFORE_LIMIT; attempt += 1) {
      await request(app)
        .post('/api/v1/admin/auth/login')
        .send({ username: USERNAME, password: 'wrong password that is long' });
    }
    const rateLimited = await request(app)
      .post('/api/v1/admin/auth/login')
      .send({ username: USERNAME, password: 'wrong password that is long' });
    expect(rateLimited.status).toBe(HTTP_TOO_MANY_REQUESTS);
  });

  it('rotates refresh tokens and revokes the family on reuse', async (): Promise<void> => {
    const { app } = await createContext();
    const firstLogin = await login(app);
    const firstCookie = refreshCookie(firstLogin);
    const refreshResponse = await request(app)
      .post('/api/v1/admin/auth/refresh')
      .set('Cookie', firstCookie);

    expect(refreshResponse.status).toBe(HTTP_OK);
    const secondCookie = refreshCookie(refreshResponse);
    expect(secondCookie).not.toBe(firstCookie);

    const reuseResponse = await request(app)
      .post('/api/v1/admin/auth/refresh')
      .set('Cookie', firstCookie);
    expect(reuseResponse.status).toBe(HTTP_UNAUTHORIZED);

    const familyRefresh = await request(app)
      .post('/api/v1/admin/auth/refresh')
      .set('Cookie', secondCookie);
    expect(familyRefresh.status).toBe(HTTP_UNAUTHORIZED);
  });

  it('lists sessions and revokes all sessions explicitly', async (): Promise<void> => {
    const { app } = await createContext();
    const firstLogin = await login(app);
    const secondLogin = await login(app);
    const token = accessToken(firstLogin);

    const sessions = await request(app)
      .get('/api/v1/admin/auth/sessions')
      .set('Authorization', `Bearer ${token}`);
    expect(sessions.status).toBe(HTTP_OK);
    const sessionsBody = sessions.body as {
      sessions: Array<Record<string, unknown>>;
    };
    expect(sessionsBody.sessions).toHaveLength(SESSION_COUNT);
    expect(sessionsBody.sessions[0]).not.toHaveProperty('ipHash');

    const revokeAll = await request(app)
      .post('/api/v1/admin/auth/sessions/revoke-all')
      .set('Authorization', `Bearer ${token}`)
      .query({ keepCurrent: 'false' });
    expect(revokeAll.status).toBe(HTTP_NO_CONTENT);

    const firstAfter = await request(app)
      .get('/api/v1/admin/auth/me')
      .set('Authorization', `Bearer ${token}`);
    const secondAfter = await request(app)
      .get('/api/v1/admin/auth/me')
      .set('Authorization', `Bearer ${accessToken(secondLogin)}`);
    expect(firstAfter.status).toBe(HTTP_UNAUTHORIZED);
    expect(secondAfter.status).toBe(HTTP_UNAUTHORIZED);
  });
});
