import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

import { applyDatabaseMigrations } from './migrations.js';

const DEFAULT_DATABASE_PATH = 'data/app.sqlite';
const BUSY_TIMEOUT_MILLISECONDS = 5_000;

export type SQLiteDatabase = Database.Database;

export function resolveDatabasePath(rawPath: string | undefined): string {
  return path.resolve(process.cwd(), rawPath ?? DEFAULT_DATABASE_PATH);
}

function ensureDatabaseDirectory(databasePath: string): void {
  fs.mkdirSync(path.dirname(databasePath), { recursive: true });
}

function configureDatabase(database: SQLiteDatabase): void {
  database.pragma('foreign_keys = ON');
  database.pragma(`busy_timeout = ${BUSY_TIMEOUT_MILLISECONDS}`);
  database.pragma('journal_mode = WAL');
}

export function openDatabase(databasePath: string): SQLiteDatabase {
  ensureDatabaseDirectory(databasePath);

  const database = new Database(databasePath);
  configureDatabase(database);

  return database;
}

export function openMigratedDatabase(databasePath: string): SQLiteDatabase {
  const database = openDatabase(databasePath);

  try {
    applyDatabaseMigrations(database);
  } catch (error: unknown) {
    database.close();
    throw error;
  }

  return database;
}
