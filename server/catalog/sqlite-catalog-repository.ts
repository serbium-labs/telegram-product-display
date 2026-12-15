import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';

import type {
  CatalogItemSummary,
  CatalogResponse,
  ItemDetails,
  Money,
} from '../../src/types/catalog.js';
import type { SQLiteDatabase } from '../db/database.js';
import { CatalogLoadError } from './catalog-errors.js';

const MEDIA_ROUTE_PREFIX = '/media/items';
const PREVIEW_ORDINAL = 0;
const HIDDEN_ITEM_FILTER = ' AND i.is_visible = 1';
const IMAGE_FILE_NAME_PATTERN = /^(0|[1-9][0-9]*)\.webp$/u;
const BYTES_PER_MEBIBYTE = 1_048_576;
const MAXIMUM_IMAGE_SIZE_MEBIBYTES = 5;
const MAXIMUM_IMAGE_BYTES = MAXIMUM_IMAGE_SIZE_MEBIBYTES * BYTES_PER_MEBIBYTE;
const MAXIMUM_IMAGE_WIDTH = 10_000;
const MAXIMUM_IMAGE_HEIGHT = 10_000;
const MAXIMUM_IMAGE_PIXELS = 25_000_000;
const WEBP_HEADER_LENGTH = 12;
const RIFF_HEADER = 'RIFF';
const WEBP_HEADER_OFFSET = 8;
const WEBP_HEADER = 'WEBP';

interface CatalogItemRow {
  id: string;
  name: string;
  description: string;
  amount_minor: number;
  currency: 'RUB';
  painted_at: number;
  asset_key: string;
  is_visible: number;
  revision: number;
  created_at: number;
  updated_at: number;
}

interface CatalogImageRow {
  id: number;
  item_id: string;
  ordinal: number;
  storage_key: string;
  mime_type: 'image/webp';
  byte_size: number;
}

export interface AdminCatalogImage {
  readonly id: number;
  readonly ordinal: number;
  readonly url: string;
  readonly mimeType: string;
  readonly byteSize: number;
}

export interface AdminCatalogItem {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly price: Money;
  readonly paintedAt: number;
  readonly isVisible: boolean;
  readonly revision: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly images: readonly AdminCatalogImage[];
}

export interface CatalogItemMutation {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly amountMinor: number;
  readonly currency: 'RUB';
  readonly paintedAt: number;
  readonly isVisible: boolean;
}

export interface CatalogPatch {
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly amountMinor?: number | undefined;
  readonly currency?: 'RUB' | undefined;
  readonly paintedAt?: number | undefined;
  readonly isVisible?: boolean | undefined;
}

export type CatalogMutationResult =
  | {
      readonly ok: true;
      readonly item: AdminCatalogItem;
      readonly oldRevision: number;
    }
  | { readonly ok: false; readonly reason: 'not_found' | 'conflict' };

export interface ImageMutationResult {
  readonly id: number;
  readonly ordinal: number;
  readonly byteSize: number;
  readonly mimeType: string;
  readonly revision: number;
}

function money(row: CatalogItemRow): Money {
  return { amountMinor: row.amount_minor, currency: row.currency };
}

function publicImageUrl(itemId: string, storageKey: string): string {
  const fileName = path.basename(storageKey);
  return `${MEDIA_ROUTE_PREFIX}/${encodeURIComponent(itemId)}/${fileName}`;
}

export class SQLiteCatalogRepository {
  readonly #database: SQLiteDatabase;
  readonly #galleryRootPath: string;

  public constructor(database: SQLiteDatabase, galleryRootPath: string) {
    this.#database = database;
    this.#galleryRootPath = path.resolve(galleryRootPath);
  }

  public isAvailable(): boolean {
    const row = this.#database
      .prepare('SELECT COUNT(*) AS count FROM catalog_items')
      .get() as { count: number };
    return row.count > 0;
  }

  public getCatalog(): CatalogResponse {
    const rows = this.#database
      .prepare(
        `SELECT i.* FROM catalog_items i WHERE i.is_visible = 1 AND i.deleted_at IS NULL ORDER BY i.created_at, i.id`,
      )
      .all() as CatalogItemRow[];

    return {
      items: rows.flatMap((row): CatalogItemSummary[] => {
        const preview = this.getImages(row.id)[0];
        if (preview === undefined) {
          return [];
        }

        return [
          {
            id: row.id,
            name: row.name,
            price: money(row),
            paintedAt: row.painted_at,
            previewUrl: publicImageUrl(row.id, preview.storage_key),
          },
        ];
      }),
    };
  }

  public getItem(itemId: string): ItemDetails | null {
    const row = this.getItemRow(itemId, true);
    if (row === undefined) {
      return null;
    }

    const images = this.getImages(itemId);
    const preview = images.find(
      (image): boolean => image.ordinal === PREVIEW_ORDINAL,
    );
    if (preview === undefined) {
      return null;
    }

    return {
      id: row.id,
      name: row.name,
      price: money(row),
      description: row.description,
      paintedAt: row.painted_at,
      previewUrl: publicImageUrl(row.id, preview.storage_key),
      galleryUrls: images
        .filter((image): boolean => image.ordinal !== PREVIEW_ORDINAL)
        .map((image): string => publicImageUrl(row.id, image.storage_key)),
    };
  }

  public getImageFilePath(itemId: string, fileName: string): string | null {
    if (!IMAGE_FILE_NAME_PATTERN.test(fileName)) {
      return null;
    }

    const row = this.#database
      .prepare(
        `SELECT ci.storage_key FROM catalog_images ci JOIN catalog_items i ON i.id = ci.item_id
         WHERE ci.item_id = ? AND i.is_visible = 1 AND i.deleted_at IS NULL
         AND ci.storage_key = i.asset_key || '/' || ?`,
      )
      .get(itemId, fileName) as { storage_key: string } | undefined;
    if (row === undefined) {
      return null;
    }

    const filePath = path.resolve(this.#galleryRootPath, row.storage_key);
    const rootPrefix = `${this.#galleryRootPath}${path.sep}`;
    if (!filePath.startsWith(rootPrefix) || !fs.existsSync(filePath)) {
      return null;
    }

    return filePath;
  }

  public listAdminItems(): readonly AdminCatalogItem[] {
    const rows = this.#database
      .prepare(
        'SELECT * FROM catalog_items WHERE deleted_at IS NULL ORDER BY created_at DESC, id',
      )
      .all() as CatalogItemRow[];
    return rows.map((row): AdminCatalogItem => this.toAdminItem(row));
  }

  public getAdminItem(itemId: string): AdminCatalogItem | null {
    const row = this.getItemRow(itemId, false);
    return row === undefined ? null : this.toAdminItem(row);
  }

  public createItem(
    item: CatalogItemMutation,
    now: number,
  ): CatalogMutationResult {
    const transaction = this.#database.transaction(
      (): CatalogMutationResult => {
        const result = this.#database
          .prepare(
            `INSERT OR IGNORE INTO catalog_items
           (id, name, description, amount_minor, currency, painted_at, asset_key, is_visible, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          )
          .run(
            item.id,
            item.name,
            item.description,
            item.amountMinor,
            item.currency,
            item.paintedAt,
            item.id,
            item.isVisible ? 1 : 0,
            now,
            now,
          );
        if (result.changes === 0) {
          return { ok: false, reason: 'conflict' };
        }

        const row = this.getItemRow(item.id, false);
        if (row === undefined) {
          throw new CatalogLoadError(
            'Created catalog item could not be loaded',
          );
        }
        return { ok: true, item: this.toAdminItem(row), oldRevision: 0 };
      },
    );
    return transaction();
  }

  public patchItem(
    itemId: string,
    patch: CatalogPatch,
    expectedRevision: number,
    now: number,
  ): CatalogMutationResult {
    const current = this.getItemRow(itemId, false);
    if (current === undefined) {
      return { ok: false, reason: 'not_found' };
    }
    if (current.revision !== expectedRevision) {
      return { ok: false, reason: 'conflict' };
    }

    const nextVisibility =
      patch.isVisible === undefined
        ? current.is_visible
        : Number(patch.isVisible);
    const next = {
      name: patch.name ?? current.name,
      description: patch.description ?? current.description,
      amountMinor: patch.amountMinor ?? current.amount_minor,
      currency: patch.currency ?? current.currency,
      paintedAt: patch.paintedAt ?? current.painted_at,
      isVisible: nextVisibility,
    };
    const transaction = this.#database.transaction(
      (): CatalogMutationResult => {
        const result = this.#database
          .prepare(
            `UPDATE catalog_items SET name = ?, description = ?, amount_minor = ?, currency = ?, painted_at = ?, is_visible = ?, revision = revision + 1, updated_at = ?
           WHERE id = ? AND revision = ? AND deleted_at IS NULL`,
          )
          .run(
            next.name,
            next.description,
            next.amountMinor,
            next.currency,
            next.paintedAt,
            next.isVisible,
            now,
            itemId,
            expectedRevision,
          );
        if (result.changes === 0) {
          return { ok: false, reason: 'conflict' };
        }
        const row = this.getItemRow(itemId, false);
        if (row === undefined) {
          throw new CatalogLoadError(
            'Updated catalog item could not be loaded',
          );
        }
        return {
          ok: true,
          item: this.toAdminItem(row),
          oldRevision: expectedRevision,
        };
      },
    );
    return transaction();
  }

  public setVisibility(
    itemId: string,
    expectedRevision: number,
    visible: boolean,
    now: number,
  ): CatalogMutationResult {
    return this.patchItem(
      itemId,
      { isVisible: visible },
      expectedRevision,
      now,
    );
  }

  public async uploadImage(
    itemId: string,
    buffer: Buffer,
    mimeType: string,
    expectedRevision: number,
    now: number,
  ): Promise<ImageMutationResult | null> {
    const item = this.getItemRow(itemId, false);
    if (item === undefined) {
      return null;
    }
    if (item.revision !== expectedRevision) {
      throw new Error('Catalog item revision conflict');
    }
    if (mimeType !== 'image/webp' || buffer.byteLength > MAXIMUM_IMAGE_BYTES) {
      throw new Error('Invalid image upload');
    }

    const hasWebpHeader =
      buffer.length >= WEBP_HEADER_LENGTH &&
      buffer.toString('ascii', 0, RIFF_HEADER.length) === RIFF_HEADER &&
      buffer.toString('ascii', WEBP_HEADER_OFFSET, WEBP_HEADER_LENGTH) ===
        WEBP_HEADER;
    const metadata = await sharp(buffer).metadata();
    const width = metadata.width ?? 0;
    const height = metadata.height ?? 0;
    if (
      !hasWebpHeader ||
      metadata.format !== 'webp' ||
      width < 1 ||
      height < 1 ||
      width > MAXIMUM_IMAGE_WIDTH ||
      height > MAXIMUM_IMAGE_HEIGHT ||
      width * height > MAXIMUM_IMAGE_PIXELS
    ) {
      throw new Error('Invalid image upload');
    }

    const images = this.getImages(itemId);
    const ordinal = images.length;
    const itemDirectory = path.resolve(this.#galleryRootPath, item.asset_key);
    const rootPrefix = `${this.#galleryRootPath}${path.sep}`;
    if (!itemDirectory.startsWith(rootPrefix)) {
      throw new Error('Invalid image storage path');
    }
    fs.mkdirSync(itemDirectory, { recursive: true });
    const storageKey = `${item.asset_key}/${ordinal}.webp`;
    const finalPath = path.resolve(this.#galleryRootPath, storageKey);
    const temporaryPath = path.join(itemDirectory, `.${randomUUID()}.tmp`);
    fs.writeFileSync(temporaryPath, buffer, { flag: 'wx' });

    try {
      const transaction = this.#database.transaction(
        (): ImageMutationResult => {
          fs.renameSync(temporaryPath, finalPath);
          const insert = this.#database
            .prepare(
              'INSERT INTO catalog_images (item_id, ordinal, storage_key, mime_type, byte_size, width, height, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            )
            .run(
              itemId,
              ordinal,
              storageKey,
              'image/webp',
              buffer.byteLength,
              width,
              height,
              now,
            );
          const revisionUpdate = this.#database
            .prepare(
              'UPDATE catalog_items SET revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
            )
            .run(now, itemId, expectedRevision);
          if (revisionUpdate.changes !== 1) {
            throw new Error('Catalog item revision conflict');
          }
          const revisionRow = this.#database
            .prepare('SELECT revision FROM catalog_items WHERE id = ?')
            .get(itemId) as { revision: number };
          return {
            id: Number(insert.lastInsertRowid),
            ordinal,
            byteSize: buffer.byteLength,
            mimeType: 'image/webp',
            revision: revisionRow.revision,
          };
        },
      );
      return transaction();
    } catch (error: unknown) {
      fs.rmSync(temporaryPath, { force: true });
      fs.rmSync(finalPath, { force: true });
      throw error;
    }
  }

  public deleteImage(
    itemId: string,
    imageId: number,
    expectedRevision: number,
    now: number,
  ): CatalogMutationResult {
    const item = this.getItemRow(itemId, false);
    const image = this.#database
      .prepare(
        'SELECT storage_key FROM catalog_images WHERE id = ? AND item_id = ?',
      )
      .get(imageId, itemId) as { storage_key: string } | undefined;
    if (item === undefined || image === undefined) {
      return { ok: false, reason: 'not_found' };
    }
    if (item.revision !== expectedRevision) {
      return { ok: false, reason: 'conflict' };
    }
    const transaction = this.#database.transaction(
      (): CatalogMutationResult => {
        this.#database
          .prepare('DELETE FROM catalog_images WHERE id = ? AND item_id = ?')
          .run(imageId, itemId);
        this.normalizeOrdinals(itemId);
        this.#database
          .prepare(
            'UPDATE catalog_items SET revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
          )
          .run(now, itemId, expectedRevision);
        const row = this.getItemRow(itemId, false);
        if (row === undefined) {
          throw new CatalogLoadError('Deleted image item could not be loaded');
        }
        return {
          ok: true,
          item: this.toAdminItem(row),
          oldRevision: expectedRevision,
        };
      },
    );
    const result = transaction();
    const filePath = path.resolve(this.#galleryRootPath, image.storage_key);
    const rootPrefix = `${this.#galleryRootPath}${path.sep}`;
    if (filePath.startsWith(rootPrefix)) {
      fs.rmSync(filePath, { force: true });
    }
    return result;
  }

  public reorderImage(
    itemId: string,
    imageId: number,
    ordinal: number,
    expectedRevision: number,
    now: number,
  ): CatalogMutationResult {
    const item = this.getItemRow(itemId, false);
    const images = this.getImages(itemId);
    const imageIndex = images.findIndex(
      (image): boolean => image.id === imageId,
    );
    if (
      item === undefined ||
      imageIndex < 0 ||
      ordinal < 0 ||
      ordinal >= images.length
    ) {
      return { ok: false, reason: 'not_found' };
    }
    if (item.revision !== expectedRevision) {
      return { ok: false, reason: 'conflict' };
    }
    const reordered = [...images];
    const [selected] = reordered.splice(imageIndex, 1);
    if (selected === undefined) {
      return { ok: false, reason: 'not_found' };
    }
    reordered.splice(ordinal, 0, selected);
    const transaction = this.#database.transaction(
      (): CatalogMutationResult => {
        this.#database
          .prepare(
            'UPDATE catalog_images SET ordinal = ordinal + 1000000 WHERE item_id = ?',
          )
          .run(itemId);
        reordered.forEach((image, index): void => {
          this.#database
            .prepare(
              'UPDATE catalog_images SET ordinal = ? WHERE id = ? AND item_id = ?',
            )
            .run(index, image.id, itemId);
        });
        this.#database
          .prepare(
            'UPDATE catalog_items SET revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ?',
          )
          .run(now, itemId, expectedRevision);
        const row = this.getItemRow(itemId, false);
        if (row === undefined) {
          throw new CatalogLoadError(
            'Reordered image item could not be loaded',
          );
        }
        return {
          ok: true,
          item: this.toAdminItem(row),
          oldRevision: expectedRevision,
        };
      },
    );
    return transaction();
  }

  private normalizeOrdinals(itemId: string): void {
    const images = this.getImages(itemId);
    this.#database
      .prepare(
        'UPDATE catalog_images SET ordinal = ordinal + 1000000 WHERE item_id = ?',
      )
      .run(itemId);
    images.forEach((image, index): void => {
      this.#database
        .prepare(
          'UPDATE catalog_images SET ordinal = ? WHERE id = ? AND item_id = ?',
        )
        .run(index, image.id, itemId);
    });
  }

  private getItemRow(
    itemId: string,
    visibleOnly: boolean,
  ): CatalogItemRow | undefined {
    const row = this.#database
      .prepare(
        `SELECT i.* FROM catalog_items i WHERE i.id = ? AND i.deleted_at IS NULL${visibleOnly ? HIDDEN_ITEM_FILTER : ''}`,
      )
      .get(itemId) as CatalogItemRow | undefined;
    return row;
  }

  private getImages(itemId: string): CatalogImageRow[] {
    return this.#database
      .prepare(
        'SELECT id, item_id, ordinal, storage_key, mime_type, byte_size FROM catalog_images WHERE item_id = ? ORDER BY ordinal',
      )
      .all(itemId) as CatalogImageRow[];
  }

  private toAdminItem(row: CatalogItemRow): AdminCatalogItem {
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      price: money(row),
      paintedAt: row.painted_at,
      isVisible: row.is_visible === 1,
      revision: row.revision,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      images: this.getImages(row.id).map((image): AdminCatalogImage => ({
        id: image.id,
        ordinal: image.ordinal,
        url: publicImageUrl(row.id, image.storage_key),
        mimeType: image.mime_type,
        byteSize: image.byte_size,
      })),
    };
  }
}
