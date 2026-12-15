import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { importCatalog } from '../server/catalog/catalog-importer.js';
import {
  applyDatabaseMigrations,
  databaseSchemaVersion,
} from '../server/db/migrations.js';
import {
  openMigratedDatabase,
  type SQLiteDatabase,
} from '../server/db/database.js';

const databasePaths: string[] = [];
const EXPECTED_BUSY_TIMEOUT_MILLISECONDS = 5_000;
const FIRST_IMPORT_TIME = 100;
const SECOND_IMPORT_TIME = 200;
const THIRD_IMPORT_TIME = 300;
const EXPECTED_SCHEMA_VERSION = databaseSchemaVersion;
const UPGRADED_SCHEMA_VERSION = 2;

function createDatabase(): SQLiteDatabase {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'telegram-shop-db-'));
  const databasePath = path.join(directory, 'test.sqlite');
  databasePaths.push(databasePath);

  return openMigratedDatabase(databasePath);
}

afterEach((): void => {
  databasePaths.splice(0).forEach((databasePath: string): void => {
    for (const suffix of ['', '-wal', '-shm']) {
      fs.rmSync(`${databasePath}${suffix}`, { force: true });
    }

    fs.rmSync(path.dirname(databasePath), { recursive: true, force: true });
  });
});

describe('SQLite database layer', (): void => {
  it('creates the versioned schema and enables required pragmas', (): void => {
    const database = createDatabase();

    expect(database.pragma('user_version', { simple: true })).toBe(
      EXPECTED_SCHEMA_VERSION,
    );
    expect(database.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(database.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(database.pragma('busy_timeout', { simple: true })).toBe(
      EXPECTED_BUSY_TIMEOUT_MILLISECONDS,
    );

    const tables = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all() as Array<{ name: string }>;

    expect(tables.map(({ name }): string => name)).toEqual([
      'admin_users',
      'audit_events',
      'auth_refresh_tokens',
      'auth_sessions',
      'catalog_images',
      'catalog_items',
    ]);
    database.close();
  });

  it('upgrades a version 1 database to version 2', (): void => {
    const database = createDatabase();
    database.exec('DROP TABLE auth_refresh_tokens');
    database.pragma('user_version = 1');

    applyDatabaseMigrations(database);

    expect(database.pragma('user_version', { simple: true })).toBe(
      UPGRADED_SCHEMA_VERSION,
    );
    const table = database
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'auth_refresh_tokens'",
      )
      .get() as { name: string } | undefined;
    expect(table?.name).toBe('auth_refresh_tokens');
    database.close();
  });

  it('rolls back a failed migration transaction', (): void => {
    const database = createDatabase();
    database.close();

    const secondDatabase = openMigratedDatabase(databasePaths[0] ?? '');

    expect((): void => {
      secondDatabase.transaction((): void => {
        secondDatabase.exec("INSERT INTO catalog_items (id) VALUES ('broken')");
      })();
    }).toThrow();

    const count = secondDatabase
      .prepare('SELECT COUNT(*) AS count FROM catalog_items')
      .get() as { count: number };

    expect(count.count).toBe(0);
    secondDatabase.close();
  });

  it('enforces foreign keys and unique image ordinals', (): void => {
    const database = createDatabase();

    expect((): void => {
      database
        .prepare(
          "INSERT INTO catalog_images (item_id, ordinal, storage_key, mime_type, byte_size, created_at) VALUES ('missing', 0, 'missing/0.webp', 'image/webp', 1, 1)",
        )
        .run();
    }).toThrow();

    database
      .prepare(
        "INSERT INTO catalog_items (id, name, description, amount_minor, currency, painted_at, asset_key, created_at, updated_at) VALUES ('item', 'Item', 'Description', 1, 'RUB', 1, 'item', 1, 1)",
      )
      .run();
    database
      .prepare(
        "INSERT INTO catalog_images (item_id, ordinal, storage_key, mime_type, byte_size, created_at) VALUES ('item', 0, 'item/0.webp', 'image/webp', 1, 1)",
      )
      .run();

    expect((): void => {
      database
        .prepare(
          "INSERT INTO catalog_images (item_id, ordinal, storage_key, mime_type, byte_size, created_at) VALUES ('item', 0, 'item/duplicate.webp', 'image/webp', 1, 1)",
        )
        .run();
    }).toThrow();
    database.close();
  });

  it('imports the catalog idempotently without overwriting existing rows', (): void => {
    const database = createDatabase();
    const catalogPath = path.resolve(process.cwd(), 'data/catalog.json');
    const galleryPath = path.resolve(process.cwd(), 'data/gallery');

    const firstImport = importCatalog(
      database,
      catalogPath,
      galleryPath,
      FIRST_IMPORT_TIME,
    );
    const secondImport = importCatalog(
      database,
      catalogPath,
      galleryPath,
      SECOND_IMPORT_TIME,
    );

    expect(firstImport).toEqual({
      insertedItems: 2,
      skippedItems: 0,
      insertedImages: 6,
      skippedImages: 0,
    });
    expect(secondImport).toEqual({
      insertedItems: 0,
      skippedItems: 2,
      insertedImages: 0,
      skippedImages: 6,
    });

    database
      .prepare(
        "UPDATE catalog_items SET name = 'Changed' WHERE id = 'forest-thicket'",
      )
      .run();
    importCatalog(database, catalogPath, galleryPath, THIRD_IMPORT_TIME);

    const item = database
      .prepare('SELECT name, created_at FROM catalog_items WHERE id = ?')
      .get('forest-thicket') as { name: string; created_at: number };

    expect(item).toEqual({ name: 'Changed', created_at: FIRST_IMPORT_TIME });
    database.close();
  });
});
