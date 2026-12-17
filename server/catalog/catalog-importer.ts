import fs from 'node:fs';
import path from 'node:path';

import type { Catalog, Item } from '../../src/types/catalog.js';
import { parseCatalogJson } from './catalog-validator.js';
import type { SQLiteDatabase } from '../db/database.js';

const GALLERY_FILE_NAME_PATTERN = /^(0|[1-9][0-9]*)\.webp$/u;
const WEBP_HEADER_LENGTH = 12;
const RIFF_HEADER = 'RIFF';
const WEBP_HEADER = 'WEBP';
const WEBP_HEADER_OFFSET = 8;
const MIME_TYPE_WEBP = 'image/webp';
const WEBP_FILE_NAME_SUFFIX_LENGTH = 5;
const MILLISECONDS_PER_SECOND = 1_000;

interface GalleryImage {
  readonly ordinal: number;
  readonly storageKey: string;
  readonly byteSize: number;
}

export interface CatalogImportResult {
  readonly insertedItems: number;
  readonly skippedItems: number;
  readonly insertedImages: number;
  readonly skippedImages: number;
}

function readCatalog(catalogFilePath: string): Catalog {
  return parseCatalogJson(fs.readFileSync(catalogFilePath, 'utf8'));
}

function assertWebp(data: Buffer, filePath: string): void {
  const hasHeader =
    data.length >= WEBP_HEADER_LENGTH &&
    data.toString('ascii', 0, RIFF_HEADER.length) === RIFF_HEADER &&
    data.toString('ascii', WEBP_HEADER_OFFSET, WEBP_HEADER_LENGTH) ===
      WEBP_HEADER;

  if (!hasHeader) {
    throw new Error(`Invalid WebP image: ${filePath}`);
  }
}

function readGallery(
  item: Item,
  galleryRootPath: string,
): readonly GalleryImage[] {
  const itemDirectory = path.resolve(galleryRootPath, item.assetKey);
  const fileNames = fs
    .readdirSync(itemDirectory, { withFileTypes: true })
    .filter(
      (entry): boolean =>
        entry.isFile() && GALLERY_FILE_NAME_PATTERN.test(entry.name),
    )
    .map((entry): string => entry.name)
    .sort(
      (first, second): number =>
        Number(first.slice(0, -WEBP_FILE_NAME_SUFFIX_LENGTH)) -
        Number(second.slice(0, -WEBP_FILE_NAME_SUFFIX_LENGTH)),
    );

  if (fileNames.length === 0) {
    throw new Error(`Gallery is empty: ${item.assetKey}`);
  }

  return fileNames.map((fileName, expectedOrdinal): GalleryImage => {
    const ordinal = Number(fileName.slice(0, -WEBP_FILE_NAME_SUFFIX_LENGTH));

    if (ordinal !== expectedOrdinal) {
      throw new Error(`Gallery ordinals are not contiguous: ${item.assetKey}`);
    }

    const filePath = path.join(itemDirectory, fileName);
    const imageData = fs.readFileSync(filePath);
    assertWebp(imageData, filePath);

    return {
      ordinal,
      storageKey: `${item.assetKey}/${fileName}`,
      byteSize: imageData.byteLength,
    };
  });
}

export function importCatalog(
  database: SQLiteDatabase,
  catalogFilePath: string,
  galleryRootPath: string,
  now: number = Math.floor(Date.now() / MILLISECONDS_PER_SECOND),
): CatalogImportResult {
  const catalog = readCatalog(catalogFilePath);
  let insertedItems = 0;
  let skippedItems = 0;
  let insertedImages = 0;
  let skippedImages = 0;

  const importTransaction = database.transaction((): void => {
    const insertItem = database.prepare(`
      INSERT OR IGNORE INTO catalog_items
        (id, name, description, amount_minor, currency, painted_at, asset_key, is_visible, revision, created_at, updated_at)
      VALUES (@id, @name, @description, @amountMinor, @currency, @paintedAt, @assetKey, 1, 1, @now, @now)
    `);
    const insertImage = database.prepare(`
      INSERT OR IGNORE INTO catalog_images
        (item_id, ordinal, storage_key, mime_type, byte_size, created_at)
      VALUES (@itemId, @ordinal, @storageKey, @mimeType, @byteSize, @now)
    `);

    catalog.items.forEach((item: Item): void => {
      const itemResult = insertItem.run({
        id: item.id,
        name: item.name,
        description: item.description,
        amountMinor: item.price.amountMinor,
        currency: item.price.currency,
        paintedAt: item.paintedAt,
        assetKey: item.assetKey,
        now,
      });

      if (itemResult.changes === 0) {
        skippedItems += 1;
      } else {
        insertedItems += 1;
      }

      readGallery(item, galleryRootPath).forEach(
        (image: GalleryImage): void => {
          const imageResult = insertImage.run({
            itemId: item.id,
            ordinal: image.ordinal,
            storageKey: image.storageKey,
            mimeType: MIME_TYPE_WEBP,
            byteSize: image.byteSize,
            now,
          });

          if (imageResult.changes === 0) {
            skippedImages += 1;
          } else {
            insertedImages += 1;
          }
        },
      );
    });
  });

  importTransaction();

  return { insertedItems, skippedItems, insertedImages, skippedImages };
}
