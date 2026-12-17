import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import { importCatalog } from '../server/catalog/catalog-importer.js';
import {
  openMigratedDatabase,
  resolveDatabasePath,
} from '../server/db/database.js';
import { resolveCatalogPaths } from '../server/config.js';

const testDatabase = openMigratedDatabase(
  resolveDatabasePath(process.env.SQLITE_DATABASE_PATH),
);
const testCatalogPaths = resolveCatalogPaths();
importCatalog(
  testDatabase,
  testCatalogPaths.catalogFilePath,
  testCatalogPaths.galleryRootPath,
);
testDatabase.close();

afterEach((): void => {
  cleanup();
});
