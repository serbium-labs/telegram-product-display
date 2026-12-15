import 'dotenv/config';

import { importCatalog } from '../server/catalog/catalog-importer.js';
import {
  openMigratedDatabase,
  resolveDatabasePath,
} from '../server/db/database.js';
import { resolveCatalogPaths } from '../server/config.js';

const databasePath = resolveDatabasePath(process.env.SQLITE_DATABASE_PATH);
const catalogPaths = resolveCatalogPaths();
const database = openMigratedDatabase(databasePath);

try {
  const result = importCatalog(
    database,
    catalogPaths.catalogFilePath,
    catalogPaths.galleryRootPath,
  );

  console.info(`SQLite database ready: ${databasePath}`);
  console.info(JSON.stringify(result));
} finally {
  database.close();
}
