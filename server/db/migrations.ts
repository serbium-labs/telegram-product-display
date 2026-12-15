import type { SQLiteDatabase } from './database.js';

const INITIAL_SCHEMA_VERSION = 0;
const LATEST_SCHEMA_VERSION = 3;
const REVISION_MIGRATION_VERSION = 3;

const INITIAL_SCHEMA_SQL = `
CREATE TABLE admin_users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  telegram_user_id TEXT UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_login_at INTEGER
);

CREATE TABLE auth_sessions (
  id TEXT PRIMARY KEY,
  admin_user_id INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  revoke_reason TEXT,
  user_agent TEXT,
  ip_hash TEXT,
  session_version INTEGER NOT NULL DEFAULT 1 CHECK (session_version > 0),
  CHECK (expires_at >= created_at),
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);

CREATE TABLE catalog_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency = 'RUB'),
  painted_at INTEGER NOT NULL CHECK (painted_at > 0),
  asset_key TEXT NOT NULL UNIQUE,
  is_visible INTEGER NOT NULL DEFAULT 1 CHECK (is_visible IN (0, 1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE TABLE catalog_images (
  id INTEGER PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES catalog_items(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  storage_key TEXT NOT NULL,
  mime_type TEXT NOT NULL CHECK (mime_type = 'image/webp'),
  byte_size INTEGER NOT NULL CHECK (byte_size > 0),
  width INTEGER,
  height INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (item_id, ordinal),
  UNIQUE (item_id, storage_key)
);

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY,
  admin_user_id INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  metadata_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX auth_sessions_admin_user_id_idx ON auth_sessions(admin_user_id);
CREATE INDEX auth_sessions_active_idx ON auth_sessions(admin_user_id, revoked_at, expires_at);
CREATE INDEX catalog_items_visible_idx ON catalog_items(is_visible, painted_at, id);
CREATE INDEX catalog_images_item_id_idx ON catalog_images(item_id, ordinal);
CREATE INDEX audit_events_admin_user_id_idx ON audit_events(admin_user_id, created_at);
CREATE INDEX audit_events_entity_idx ON audit_events(entity_type, entity_id, created_at);
`;

interface Migration {
  readonly version: number;
  readonly sql: string;
}

const MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: INITIAL_SCHEMA_SQL },
  {
    version: 2,
    sql: `
      CREATE TABLE auth_refresh_tokens (
        id INTEGER PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES auth_sessions(id) ON DELETE CASCADE,
        family_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        revoked_at INTEGER,
        UNIQUE (session_id, id),
        CHECK (expires_at >= created_at),
        CHECK (used_at IS NULL OR used_at >= created_at),
        CHECK (revoked_at IS NULL OR revoked_at >= created_at)
      );

      CREATE INDEX auth_refresh_tokens_session_idx
        ON auth_refresh_tokens(session_id, created_at);
      CREATE INDEX auth_refresh_tokens_family_idx
        ON auth_refresh_tokens(family_id, created_at);
    `,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE catalog_items ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);
      CREATE INDEX catalog_items_revision_idx ON catalog_items(id, revision);
    `,
  },
];

function readUserVersion(database: SQLiteDatabase): number {
  const row = database.pragma('user_version', { simple: true });

  if (typeof row !== 'number' || !Number.isInteger(row)) {
    throw new Error('SQLite returned an invalid schema version');
  }

  return row;
}

export function applyDatabaseMigrations(database: SQLiteDatabase): void {
  const currentVersion = readUserVersion(database);

  if (
    currentVersion < INITIAL_SCHEMA_VERSION ||
    currentVersion > LATEST_SCHEMA_VERSION
  ) {
    throw new Error(`Unsupported SQLite schema version: ${currentVersion}`);
  }

  const pendingMigrations = MIGRATIONS.filter(
    (migration: Migration): boolean => migration.version > currentVersion,
  );

  const runMigrations = database.transaction((): void => {
    pendingMigrations.forEach((migration: Migration): void => {
      const columns = database.pragma('table_info(catalog_items)') as Array<{
        name: string;
      }>;
      const revisionMigrationComplete =
        migration.version === REVISION_MIGRATION_VERSION &&
        columns.some((column): boolean => column.name === 'revision');
      if (revisionMigrationComplete) {
        database.pragma(`user_version = ${migration.version}`);
        return;
      }
      database.exec(migration.sql);
      database.pragma(`user_version = ${migration.version}`);
    });
  });

  runMigrations();
}

export const databaseSchemaVersion = LATEST_SCHEMA_VERSION;
