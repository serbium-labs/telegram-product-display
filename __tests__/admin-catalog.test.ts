// @vitest-environment node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';

import { createApp } from '../server/app.js';
import { hashPassword } from '../server/auth/password-hasher.js';
import type { AuthConfiguration } from '../server/auth/auth-config.js';
import { importCatalog } from '../server/catalog/catalog-importer.js';
import {
  openMigratedDatabase,
  type SQLiteDatabase,
} from '../server/db/database.js';

const PASSWORD = 'correct horse battery staple';
const AUTH_CONFIGURATION: AuthConfiguration = {
  jwtSecret: Buffer.from(
    'catalog-test-secret-with-enough-unique-characters-123',
    'utf8',
  ),
  issuer: 'catalog-test',
  audience: 'catalog-admin',
  accessTokenTtlSeconds: 600,
  refreshTokenTtlSeconds: 604_800,
  secureCookies: false,
};
const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_NO_CONTENT = 204;
const HTTP_UNAUTHORIZED = 401;
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;
const IMPORT_TIME = 100;
const ITEM_COUNT = 2;
const REVISION_TWO = 2;

interface Context {
  readonly database: SQLiteDatabase;
  readonly path: string;
  readonly app: ReturnType<typeof createApp>;
}

const contexts: Context[] = [];

async function createContext(): Promise<Context> {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), 'telegram-shop-catalog-'),
  );
  const databasePath = path.join(directory, 'catalog.sqlite');
  const database = openMigratedDatabase(databasePath);
  const passwordHash = await hashPassword(PASSWORD);
  database
    .prepare(
      'INSERT INTO admin_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)',
    )
    .run('admin', passwordHash, 1, 1);
  importCatalog(
    database,
    path.resolve(process.cwd(), 'data/catalog.json'),
    path.resolve(process.cwd(), 'data/gallery'),
    IMPORT_TIME,
  );
  const app = createApp({
    database,
    authConfiguration: AUTH_CONFIGURATION,
    purchaseConfiguration: null,
  });
  const context = { database, path: databasePath, app };
  contexts.push(context);
  return context;
}

afterEach((): void => {
  contexts.splice(0).forEach((context): void => {
    context.database.close();
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${context.path}${suffix}`, { force: true });
    }
    fs.rmSync(path.dirname(context.path), { recursive: true, force: true });
  });
});

async function adminToken(app: ReturnType<typeof createApp>): Promise<string> {
  const response = await request(app)
    .post('/api/v1/admin/auth/login')
    .send({ username: 'admin', password: PASSWORD });
  return (response.body as { accessToken: string }).accessToken;
}

describe('SQLite catalog admin API', (): void => {
  it('requires auth and lists visible and hidden items', async (): Promise<void> => {
    const { app, database } = await createContext();
    const token = await adminToken(app);
    database
      .prepare('UPDATE catalog_items SET is_visible = 0 WHERE id = ?')
      .run('ocean-view');

    const unauthorized = await request(app).get('/api/v1/admin/catalog/items');
    const response = await request(app)
      .get('/api/v1/admin/catalog/items')
      .set('Authorization', `Bearer ${token}`);

    expect(unauthorized.status).toBe(HTTP_UNAUTHORIZED);
    expect(response.status).toBe(HTTP_OK);
    const responseBody = response.body as {
      items: Array<{ id: string; isVisible: boolean }>;
    };
    expect(responseBody.items).toHaveLength(ITEM_COUNT);
    const hiddenItem = responseBody.items.find(
      (item): boolean => item.id === 'ocean-view',
    );
    expect(hiddenItem?.isVisible).toBe(false);
  });

  it('creates, patches, and rejects stale revisions', async (): Promise<void> => {
    const { app } = await createContext();
    const token = await adminToken(app);
    const created = await request(app)
      .post('/api/v1/admin/catalog/items')
      .set('Authorization', `Bearer ${token}`)
      .send({
        id: 'new-item',
        name: 'New Item',
        description: 'Description',
        amountMinor: 100,
        currency: 'RUB',
        paintedAt: 1_700_000_000,
        isVisible: false,
      });

    expect(created.status).toBe(HTTP_CREATED);
    const createdBody = created.body as { images: readonly unknown[] };
    expect(createdBody.images).toEqual([]);
    const patched = await request(app)
      .patch('/api/v1/admin/catalog/items/new-item')
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match-Revision', '1')
      .send({ name: 'Updated Item' });
    const stale = await request(app)
      .patch('/api/v1/admin/catalog/items/new-item')
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match-Revision', '1')
      .send({ name: 'Stale Item' });

    expect(patched.status).toBe(HTTP_OK);
    const patchedBody = patched.body as { revision: number };
    expect(patchedBody.revision).toBe(REVISION_TWO);
    expect(stale.status).toBe(HTTP_CONFLICT);

    const duplicate = await request(app)
      .post('/api/v1/admin/catalog/items')
      .set('Authorization', `Bearer ${token}`)
      .send({
        id: 'new-item',
        name: 'Duplicate',
        description: 'Description',
        amountMinor: 100,
        currency: 'RUB',
        paintedAt: 1_700_000_000,
        isVisible: false,
      });
    const missingRevision = await request(app)
      .patch('/api/v1/admin/catalog/items/new-item')
      .set('Authorization', `Bearer ${token}`)
      .send({ name: 'No Revision' });

    expect(duplicate.status).toBe(HTTP_CONFLICT);
    expect(duplicate.text).not.toContain('SQLITE');
    expect(missingRevision.status).toBe(HTTP_BAD_REQUEST);
  });

  it('hides and shows an item and updates the public view immediately', async (): Promise<void> => {
    const { app } = await createContext();
    const token = await adminToken(app);
    const hidden = await request(app)
      .post('/api/v1/admin/catalog/items/forest-thicket/hide')
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match-Revision', '1');
    const publicCatalog = await request(app).get('/api/v1/catalog');
    const hiddenItem = await request(app).get('/api/v1/items/forest-thicket');
    const hiddenMedia = await request(app).get(
      '/media/items/forest-thicket/0.webp',
    );
    const shown = await request(app)
      .post('/api/v1/admin/catalog/items/forest-thicket/show')
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match-Revision', '2');

    expect(hidden.status).toBe(HTTP_NO_CONTENT);
    const publicBody = publicCatalog.body as { items: readonly unknown[] };
    expect(publicBody.items).toHaveLength(1);
    expect(hiddenItem.status).toBe(HTTP_NOT_FOUND);
    expect(hiddenMedia.status).toBe(HTTP_NOT_FOUND);
    expect(shown.status).toBe(HTTP_NO_CONTENT);
  });

  it('records safe audit metadata for catalog mutations', async (): Promise<void> => {
    const { app, database } = await createContext();
    const token = await adminToken(app);
    await request(app)
      .post('/api/v1/admin/catalog/items')
      .set('Authorization', `Bearer ${token}`)
      .send({
        id: 'audit-item',
        name: 'Audit',
        description: 'private description',
        amountMinor: 1,
        currency: 'RUB',
        paintedAt: 1_700_000_000,
        isVisible: false,
      });

    const event = database
      .prepare(
        "SELECT event_type, metadata_json FROM audit_events WHERE event_type = 'catalog_item_create' ORDER BY id DESC LIMIT 1",
      )
      .get() as { event_type: string; metadata_json: string };
    expect(event.event_type).toBe('catalog_item_create');
    expect(event.metadata_json).not.toContain('private description');
    expect(event.metadata_json).not.toContain('password');
    expect(event.metadata_json).not.toContain('sqlite');
  });

  it('returns a controlled error for an empty database without JSON fallback', async (): Promise<void> => {
    const directory = fs.mkdtempSync(
      path.join(os.tmpdir(), 'telegram-shop-empty-'),
    );
    const databasePath = path.join(directory, 'empty.sqlite');
    const database = openMigratedDatabase(databasePath);
    const app = createApp({
      database,
      authConfiguration: null,
      purchaseConfiguration: null,
    });
    contexts.push({ database, path: databasePath, app });

    const response = await request(app).get('/api/v1/catalog');

    expect(response.status).toBe(HTTP_SERVER_ERROR);
    expect(response.body).toEqual({ error: 'Catalog is unavailable' });
  });

  it('uploads, reorders, and deletes WebP images safely', async (): Promise<void> => {
    const { app } = await createContext();
    const token = await adminToken(app);
    const image = fs.readFileSync(
      path.resolve(process.cwd(), 'data/gallery/forestView/0.webp'),
    );
    const unauthorized = await request(app)
      .post('/api/v1/admin/catalog/items/forest-thicket/images')
      .attach('image', image, {
        filename: '../escape.webp',
        contentType: 'image/webp',
      })
      .set('If-Match-Revision', '1');
    const uploaded = await request(app)
      .post('/api/v1/admin/catalog/items/forest-thicket/images')
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match-Revision', '1')
      .attach('image', image, {
        filename: '../escape.webp',
        contentType: 'image/webp',
      });
    const imageId = (uploaded.body as { image: { id: number } }).image.id;
    const reordered = await request(app)
      .patch(`/api/v1/admin/catalog/items/forest-thicket/images/${imageId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match-Revision', '2')
      .send({ ordinal: 0 });
    const deleted = await request(app)
      .delete(`/api/v1/admin/catalog/items/forest-thicket/images/${imageId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match-Revision', '3');

    expect(unauthorized.status).toBe(HTTP_UNAUTHORIZED);
    expect(uploaded.status).toBe(HTTP_CREATED);
    expect(
      (uploaded.body as { image: { ordinal: number; mimeType: string } }).image,
    ).toEqual(expect.objectContaining({ ordinal: 3, mimeType: 'image/webp' }));
    expect(reordered.status).toBe(HTTP_OK);
    expect(deleted.status).toBe(HTTP_NO_CONTENT);
  });

  it('rejects fake WebP uploads', async (): Promise<void> => {
    const { app } = await createContext();
    const token = await adminToken(app);
    const response = await request(app)
      .post('/api/v1/admin/catalog/items/forest-thicket/images')
      .set('Authorization', `Bearer ${token}`)
      .set('If-Match-Revision', '1')
      .attach('image', Buffer.from('not-an-image'), {
        filename: 'fake.webp',
        contentType: 'image/webp',
      });

    expect(response.status).toBe(HTTP_BAD_REQUEST);
    expect(response.body).toEqual({ error: 'Invalid WebP image' });
  });
});
