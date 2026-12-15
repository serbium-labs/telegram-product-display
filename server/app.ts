import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import path from 'node:path';

import type { ApiErrorResponse } from '../src/types/catalog.js';
import { createCatalogRouter } from './catalog/catalog-router.js';
import type { CatalogRepositoryResult } from './catalog/catalog-repository.js';
import { CatalogLoadError } from './catalog/catalog-errors.js';
import { SQLiteCatalogRepository } from './catalog/sqlite-catalog-repository.js';
import { createAdminCatalogRouter } from './catalog/admin-catalog-router.js';
import { resolveCatalogPaths, type CatalogPaths } from './config.js';
import {
  resolvePurchaseConfiguration,
  type PurchaseConfiguration,
} from './config.js';
import { createPurchaseIntentRouter } from './purchase/purchase-intent-router.js';
import { setSecurityHeaders } from './security/security-headers.js';
import {
  openMigratedDatabase,
  resolveDatabasePath,
  type SQLiteDatabase,
} from './db/database.js';
import { createAdminAuthRouter } from './auth/admin-auth-router.js';
import { requireSameOrigin } from './auth/auth-middleware.js';
import {
  resolveAuthConfiguration,
  type AuthConfiguration,
} from './auth/auth-config.js';

const API_PREFIX = '/api';
const API_STATUS_MESSAGE = 'API is running';
const BAD_REQUEST_STATUS_CODE = 400;
const CLIENT_DIST_DIRECTORY = 'dist';
const CLIENT_ENTRY_FILE = 'index.html';
const CLIENT_DIST_PATH = path.resolve(process.cwd(), CLIENT_DIST_DIRECTORY);
const INTERNAL_SERVER_ERROR_STATUS_CODE = 500;
const NOT_FOUND_STATUS_CODE = 404;
const PRODUCTION_ENVIRONMENT = 'production';

export interface AppDependencies {
  readonly catalogRepositoryResult?: CatalogRepositoryResult;
  readonly purchaseConfiguration?: PurchaseConfiguration | null;
  readonly database?: SQLiteDatabase;
  readonly authConfiguration?: AuthConfiguration | null;
}

function resolveOptionalAuthConfiguration(
  dependencies: AppDependencies,
): AuthConfiguration | null {
  if (dependencies.authConfiguration !== undefined) {
    return dependencies.authConfiguration;
  }

  if (process.env.NODE_ENV === PRODUCTION_ENVIRONMENT) {
    return resolveAuthConfiguration();
  }

  const hasConfiguredJwtSecret =
    typeof process.env.JWT_SECRET === 'string' &&
    process.env.JWT_SECRET.length > 0;

  if (!hasConfiguredJwtSecret) {
    return null;
  }

  return resolveAuthConfiguration();
}

function createSQLiteCatalogResult(
  database: SQLiteDatabase,
  galleryRootPath: string,
): CatalogRepositoryResult {
  const repository = new SQLiteCatalogRepository(database, galleryRootPath);

  if (!repository.isAvailable()) {
    return {
      ok: false,
      error: new CatalogLoadError(
        'SQLite catalog is empty; import is required',
      ),
    };
  }

  return { ok: true, repository };
}

function isJsonSyntaxError(error: unknown): boolean {
  if (!(error instanceof SyntaxError)) {
    return false;
  }

  if (!('status' in error)) {
    return false;
  }

  return error.status === BAD_REQUEST_STATUS_CODE;
}

function sendSafeJsonError(
  error: unknown,
  _request: Request,
  response: Response<ApiErrorResponse>,
  _next: NextFunction,
): void {
  void _next;

  if (isJsonSyntaxError(error)) {
    response
      .status(BAD_REQUEST_STATUS_CODE)
      .json({ error: 'Malformed JSON request' });

    return;
  }

  response
    .status(INTERNAL_SERVER_ERROR_STATUS_CODE)
    .json({ error: 'Internal server error' });
}

function sendClientEntry(
  _request: Request,
  response: Response,
  next: NextFunction,
): void {
  response.sendFile(
    CLIENT_ENTRY_FILE,
    { root: CLIENT_DIST_PATH },
    (error: Error | undefined): void => {
      if (error === undefined) {
        return;
      }

      next(error);
    },
  );
}

export function createApp(dependencies: AppDependencies = {}): Express {
  const app: Express = express();
  const catalogPaths: CatalogPaths = resolveCatalogPaths();
  const hasInjectedPurchaseConfiguration: boolean =
    Object.prototype.hasOwnProperty.call(dependencies, 'purchaseConfiguration');
  const purchaseConfiguration: PurchaseConfiguration | null =
    hasInjectedPurchaseConfiguration
      ? (dependencies.purchaseConfiguration ?? null)
      : resolvePurchaseConfiguration();
  const database: SQLiteDatabase =
    dependencies.database ??
    openMigratedDatabase(resolveDatabasePath(process.env.SQLITE_DATABASE_PATH));
  const authConfiguration = resolveOptionalAuthConfiguration(dependencies);
  const catalogRepositoryResult: CatalogRepositoryResult =
    dependencies.catalogRepositoryResult ??
    createSQLiteCatalogResult(database, catalogPaths.galleryRootPath);

  app.disable('x-powered-by');
  app.use(setSecurityHeaders);
  app.use(express.json({ limit: '16kb' }));
  app.use(createCatalogRouter(catalogRepositoryResult));
  app.use(
    createPurchaseIntentRouter(catalogRepositoryResult, purchaseConfiguration),
  );

  app.get(
    `${API_PREFIX}/health`,
    (_request: Request, response: Response): void => {
      response.type('text/plain').send(API_STATUS_MESSAGE);
    },
  );

  if (process.env.NODE_ENV === PRODUCTION_ENVIRONMENT) {
    app.use(express.static(CLIENT_DIST_PATH));
    app.get('/admin', sendClientEntry);
    app.get('/admin/{*path}', sendClientEntry);
  }

  if (authConfiguration !== null) {
    app.use('/api/v1/admin', requireSameOrigin());
    app.use(createAdminAuthRouter(database, authConfiguration));
    app.use(
      '/api/v1/admin',
      createAdminCatalogRouter(
        database,
        authConfiguration,
        new SQLiteCatalogRepository(database, catalogPaths.galleryRootPath),
      ),
    );
  }

  app.use(API_PREFIX, (_request: Request, response: Response): void => {
    response
      .status(NOT_FOUND_STATUS_CODE)
      .json({ code: 'NOT_FOUND', message: 'API route not found' });
  });

  if (process.env.NODE_ENV === PRODUCTION_ENVIRONMENT) {
    app.get('/{*path}', sendClientEntry);
  }

  app.use(sendSafeJsonError);

  return app;
}
