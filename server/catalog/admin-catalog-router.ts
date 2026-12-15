import {
  Router,
  type NextFunction,
  type Request,
  type Response,
} from 'express';
import { z } from 'zod';
import multer from 'multer';

import type { SQLiteDatabase } from '../db/database.js';
import { createAdminAuthMiddleware } from '../auth/auth-middleware.js';
import type { AuthConfiguration } from '../auth/auth-config.js';
import { asAuthenticatedRequest } from '../auth/auth-types.js';
import { SQLiteCatalogRepository } from './sqlite-catalog-repository.js';

const BAD_REQUEST = 400;
const CONFLICT = 409;
const NOT_FOUND = 404;
const NO_CONTENT = 204;
const CREATED = 201;
const MILLISECONDS_PER_SECOND = 1_000;
const MINIMUM_ID_LENGTH = 1;
const MAXIMUM_ID_LENGTH = 80;
const MAXIMUM_NAME_LENGTH = 120;
const MAXIMUM_DESCRIPTION_LENGTH = 2_000;
const MAXIMUM_TIMESTAMP = 253_402_300_799;
const MINIMUM_TIMESTAMP = 1;
const BYTES_PER_MEBIBYTE = 1_048_576;
const MAXIMUM_UPLOAD_SIZE_MEBIBYTES = 5;
const MAXIMUM_UPLOAD_BYTES = MAXIMUM_UPLOAD_SIZE_MEBIBYTES * BYTES_PER_MEBIBYTE;

const itemIdSchema = z
  .string()
  .min(MINIMUM_ID_LENGTH)
  .max(MAXIMUM_ID_LENGTH)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
const itemFieldsSchema = z.strictObject({
  id: itemIdSchema,
  name: z.string().trim().min(1).max(MAXIMUM_NAME_LENGTH),
  description: z.string().trim().min(1).max(MAXIMUM_DESCRIPTION_LENGTH),
  amountMinor: z.number().int().nonnegative().safe(),
  currency: z.literal('RUB'),
  paintedAt: z.number().int().min(MINIMUM_TIMESTAMP).max(MAXIMUM_TIMESTAMP),
  isVisible: z.boolean(),
});
const patchSchema = itemFieldsSchema.omit({ id: true }).partial();
const revisionSchema = z.number().int().positive();

function nowSeconds(): number {
  return Math.floor(Date.now() / MILLISECONDS_PER_SECOND);
}

function readRevision(request: Request): unknown {
  const header = request.get('If-Match-Revision');
  if (header !== undefined) {
    return Number(header);
  }

  const body = request.body as unknown;
  if (typeof body !== 'object' || body === null || !('revision' in body)) {
    return undefined;
  }

  return body.revision;
}

function audit(
  database: SQLiteDatabase,
  adminUserId: number,
  eventType: string,
  itemId: string,
  oldRevision: number,
  newRevision: number,
  fields?: readonly string[],
): void {
  database
    .prepare(
      'INSERT INTO audit_events (admin_user_id, event_type, entity_type, entity_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      adminUserId,
      eventType,
      'catalog_item',
      itemId,
      JSON.stringify({ oldRevision, newRevision, fields }),
      nowSeconds(),
    );
}

export function createAdminCatalogRouter(
  database: SQLiteDatabase,
  configuration: AuthConfiguration,
  repository: SQLiteCatalogRepository,
): Router {
  const router = Router();
  router.use(createAdminAuthMiddleware(database, configuration));
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAXIMUM_UPLOAD_BYTES, files: 1 },
  });

  router.get(
    '/api/v1/admin/catalog/items',
    (_request: Request, response: Response): void => {
      response.json({ items: repository.listAdminItems() });
    },
  );

  router.get(
    '/api/v1/admin/catalog/items/:id',
    (request: Request<{ id: string }>, response: Response): void => {
      const item = repository.getAdminItem(request.params.id);
      if (item === null) {
        response.status(NOT_FOUND).json({ error: 'Catalog item not found' });
        return;
      }
      response.json(item);
    },
  );

  router.post(
    '/api/v1/admin/catalog/items',
    (request: Request, response: Response): void => {
      const parsed = itemFieldsSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(BAD_REQUEST).json({ error: 'Invalid catalog item' });
        return;
      }
      const result = repository.createItem(parsed.data, nowSeconds());
      if (!result.ok) {
        response
          .status(CONFLICT)
          .json({ error: 'Catalog item already exists' });
        return;
      }
      const authenticated = asAuthenticatedRequest(request);
      audit(
        database,
        authenticated.auth.adminUserId,
        'catalog_item_create',
        result.item.id,
        result.oldRevision,
        result.item.revision,
        Object.keys(parsed.data),
      );
      response.status(CREATED).json(result.item);
    },
  );

  router.patch(
    '/api/v1/admin/catalog/items/:id',
    (request: Request<{ id: string }>, response: Response): void => {
      const expectedRevision = revisionSchema.safeParse(readRevision(request));
      const parsed = patchSchema.safeParse(request.body);
      if (!expectedRevision.success || !parsed.success) {
        response
          .status(BAD_REQUEST)
          .json({ error: 'Invalid catalog item patch' });
        return;
      }
      const result = repository.patchItem(
        request.params.id,
        parsed.data,
        expectedRevision.data,
        nowSeconds(),
      );
      if (!result.ok) {
        response
          .status(result.reason === 'not_found' ? NOT_FOUND : CONFLICT)
          .json({
            error:
              result.reason === 'not_found'
                ? 'Catalog item not found'
                : 'Catalog item revision conflict',
          });
        return;
      }
      const authenticated = asAuthenticatedRequest(request);
      audit(
        database,
        authenticated.auth.adminUserId,
        'catalog_item_update',
        result.item.id,
        result.oldRevision,
        result.item.revision,
        Object.keys(parsed.data),
      );
      response.json(result.item);
    },
  );

  function visibilityRoute(
    visible: boolean,
  ): (request: Request<{ id: string }>, response: Response) => void {
    return (request: Request<{ id: string }>, response: Response): void => {
      const expectedRevision = revisionSchema.safeParse(readRevision(request));
      if (!expectedRevision.success) {
        response.status(BAD_REQUEST).json({ error: 'Revision is required' });
        return;
      }
      const result = repository.setVisibility(
        request.params.id,
        expectedRevision.data,
        visible,
        nowSeconds(),
      );
      if (!result.ok) {
        response
          .status(result.reason === 'not_found' ? NOT_FOUND : CONFLICT)
          .json({
            error:
              result.reason === 'not_found'
                ? 'Catalog item not found'
                : 'Catalog item revision conflict',
          });
        return;
      }
      const authenticated = asAuthenticatedRequest(request);
      audit(
        database,
        authenticated.auth.adminUserId,
        visible ? 'catalog_item_show' : 'catalog_item_hide',
        result.item.id,
        result.oldRevision,
        result.item.revision,
        ['isVisible'],
      );
      response.status(NO_CONTENT).send();
    };
  }

  router.post('/api/v1/admin/catalog/items/:id/hide', visibilityRoute(false));
  router.post('/api/v1/admin/catalog/items/:id/show', visibilityRoute(true));

  router.post(
    '/api/v1/admin/catalog/items/:id/images',
    upload.single('image'),
    async (
      request: Request<{ id: string }>,
      response: Response,
    ): Promise<void> => {
      const file = request.file;
      const revision = revisionSchema.safeParse(readRevision(request));
      if (file === undefined || !revision.success) {
        response
          .status(BAD_REQUEST)
          .json({ error: 'WebP image and revision are required' });
        return;
      }
      try {
        const result = await repository.uploadImage(
          request.params.id,
          file.buffer,
          file.mimetype,
          revision.data,
          nowSeconds(),
        );
        if (result === null) {
          response.status(NOT_FOUND).json({ error: 'Catalog item not found' });
          return;
        }
        const authenticated = asAuthenticatedRequest(request);
        auditImage(
          database,
          authenticated.auth.adminUserId,
          'image_upload',
          request.params.id,
          result.id,
          result.ordinal,
          result.byteSize,
          result.revision - 1,
          result.revision,
        );
        response.status(CREATED).json({ image: result });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : '';
        const status = message.includes('conflict') ? CONFLICT : BAD_REQUEST;
        response.status(status).json({
          error:
            status === CONFLICT
              ? 'Catalog item revision conflict'
              : 'Invalid WebP image',
        });
      }
    },
  );

  router.delete(
    '/api/v1/admin/catalog/items/:id/images/:imageId',
    (
      request: Request<{ id: string; imageId: string }>,
      response: Response,
    ): void => {
      const imageId = Number(request.params.imageId);
      const revision = revisionSchema.safeParse(readRevision(request));
      if (!Number.isSafeInteger(imageId) || !revision.success) {
        response
          .status(BAD_REQUEST)
          .json({ error: 'Image id and revision are required' });
        return;
      }
      const result = repository.deleteImage(
        request.params.id,
        imageId,
        revision.data,
        nowSeconds(),
      );
      if (!result.ok) {
        response
          .status(result.reason === 'not_found' ? NOT_FOUND : CONFLICT)
          .json({
            error:
              result.reason === 'not_found'
                ? 'Image not found'
                : 'Catalog item revision conflict',
          });
        return;
      }
      const authenticated = asAuthenticatedRequest(request);
      auditImage(
        database,
        authenticated.auth.adminUserId,
        'image_delete',
        request.params.id,
        imageId,
        null,
        null,
        result.oldRevision,
        result.item.revision,
      );
      response.status(NO_CONTENT).send();
    },
  );

  router.patch(
    '/api/v1/admin/catalog/items/:id/images/:imageId',
    (
      request: Request<{ id: string; imageId: string }>,
      response: Response,
    ): void => {
      const imageId = Number(request.params.imageId);
      const revision = revisionSchema.safeParse(readRevision(request));
      const body = request.body as unknown;
      const rawOrdinal =
        typeof body === 'object' && body !== null && 'ordinal' in body
          ? body.ordinal
          : undefined;
      const ordinal = z.number().int().nonnegative().safeParse(rawOrdinal);
      if (
        !Number.isSafeInteger(imageId) ||
        !revision.success ||
        !ordinal.success
      ) {
        response
          .status(BAD_REQUEST)
          .json({ error: 'Image ordinal and revision are required' });
        return;
      }
      const result = repository.reorderImage(
        request.params.id,
        imageId,
        ordinal.data,
        revision.data,
        nowSeconds(),
      );
      if (!result.ok) {
        response
          .status(result.reason === 'not_found' ? NOT_FOUND : CONFLICT)
          .json({
            error:
              result.reason === 'not_found'
                ? 'Image not found'
                : 'Catalog item revision conflict',
          });
        return;
      }
      const authenticated = asAuthenticatedRequest(request);
      auditImage(
        database,
        authenticated.auth.adminUserId,
        'image_reorder',
        request.params.id,
        imageId,
        ordinal.data,
        null,
        result.oldRevision,
        result.item.revision,
      );
      response.json(result.item);
    },
  );

  router.use(
    (
      error: unknown,
      _request: Request,
      response: Response,
      next: NextFunction,
    ): void => {
      if (error instanceof multer.MulterError) {
        response.status(BAD_REQUEST).json({ error: 'Invalid image upload' });
        return;
      }
      next(error);
    },
  );
  return router;
}

function auditImage(
  database: SQLiteDatabase,
  adminUserId: number,
  eventType: string,
  itemId: string,
  imageId: number,
  ordinal: number | null,
  byteSize: number | null,
  oldRevision: number,
  newRevision: number,
): void {
  database
    .prepare(
      'INSERT INTO audit_events (admin_user_id, event_type, entity_type, entity_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      adminUserId,
      eventType,
      'catalog_image',
      String(imageId),
      JSON.stringify({
        itemId,
        imageId,
        ordinal,
        byteSize,
        oldRevision,
        newRevision,
      }),
      nowSeconds(),
    );
}
