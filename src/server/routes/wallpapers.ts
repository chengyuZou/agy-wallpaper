import path from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validator } from 'hono/validator';
import { buildMediaPreviewPath, buildWallpaperMediaPath } from '../../media/index.js';
import {
  WallpaperNotFoundError,
  detectLocalFileMediaType,
  mergeWallpaperItemSettings,
} from '../../wallpapers/index.js';
import type {
  WallpaperItem,
  WallpaperItemSettingsPatch,
  WallpaperProperty,
} from '../../wallpapers/index.js';
import { UPLOAD_FILENAME_HEADER } from '../http/headers.js';
import type { RouteContext } from './index.js';

export type PublicWallpaperItem = Pick<
  WallpaperItem,
  'id' | 'source' | 'mediaType' | 'title' | 'settings'
> & {
  readonly mediaUrl: string;
  readonly previewUrl: string | null;
  readonly customProperties: readonly WallpaperProperty[];
};

export function toPublicWallpaper(item: WallpaperItem): PublicWallpaperItem {
  const hasPreview = item.mediaType === 'image' ? true : item.previewImagePath !== null;

  return {
    id: item.id,
    source: item.source,
    mediaType: item.mediaType,
    title: item.title,
    settings: item.settings,
    mediaUrl: buildWallpaperMediaPath(item.id),
    previewUrl: hasPreview ? buildMediaPreviewPath(item.id) : null,
    customProperties:
      item.mediaType === 'web' || item.mediaType === 'scene' ? item.customProperties : [],
  };
}

function parseUploadFileName(rawHeader: string | undefined): string {
  if (!rawHeader || !rawHeader.trim()) {
    throw new HTTPException(400, { message: 'Missing X-Filename header for file upload.' });
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawHeader.trim());
  } catch {
    throw new HTTPException(400, { message: 'Malformed URL encoding in X-Filename header.' });
  }

  const baseName = path.basename(decoded);
  if (!baseName || baseName === '.' || baseName === '..') {
    throw new HTTPException(400, { message: 'Invalid filename in X-Filename header.' });
  }

  return baseName;
}

const renameWallpaperValidator = validator('json', (value: { readonly title: string }, c) => {
  const rawTitle =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as { title?: unknown }).title
      : undefined;

  if (typeof rawTitle !== 'string' || rawTitle.trim().length === 0) {
    return c.json({ error: 'Expected non-empty "title" string.' }, 400);
  }

  return { title: rawTitle.trim() };
});

const itemSettingsPatchValidator = validator('json', (value: WallpaperItemSettingsPatch, c) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return c.json({ error: 'Expected a JSON object.' }, 400);
  }

  return value;
});

const previewQueryValidator = validator(
  'query',
  (value: { readonly preview?: string }) => ({
    preview: value.preview === 'true',
  }),
);

const listWallpapersQueryValidator = validator(
  'query',
  (value: { readonly forceRefresh?: string }) => ({
    forceRefresh: value.forceRefresh === 'true',
  }),
);

// Handles GET /api/wallpapers, POST /api/wallpapers/import, PATCH / DELETE /api/wallpapers/:id.
// Keep chained return type inferred so hc<WallpaperAppType> preserves RPC input and output types.
export function createWallpaperRoutes(context: RouteContext) {
  return new Hono()
    .get('/', listWallpapersQueryValidator, async (c) => {
      const { forceRefresh } = c.req.valid('query');
      const items = await context.wallpapers.listWallpapers({ forceRefresh });
      return c.json({ wallpapers: items.map(toPublicWallpaper) }, 200);
    })
    .post('/import', async (c) => {
      const contentType = (c.req.header('content-type') ?? '').toLowerCase();

      if (contentType.startsWith('application/json')) {
        let body: unknown;
        try {
          body = await c.req.json();
        } catch {
          throw new HTTPException(400, { message: 'Request body must be valid JSON.' });
        }

        if (
          !body ||
          typeof body !== 'object' ||
          Array.isArray(body) ||
          !Array.isArray((body as { paths?: unknown }).paths)
        ) {
          throw new HTTPException(400, {
            message: 'Expected JSON body with a "paths" string array.',
          });
        }

        const paths = (body as { paths: unknown[] }).paths.filter(
          (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
        );

        const result = await context.wallpapers.importLocalWallpapers(paths);
        return c.json(
          {
            imported: result.imported.map(toPublicWallpaper),
            failed: result.failed,
          },
          200,
        );
      }

      // Raw binary upload from browser <input type="file"> using X-Filename header.
      const fileName = parseUploadFileName(c.req.header(UPLOAD_FILENAME_HEADER));
      // Reject unsupported extensions before reading the request stream or creating disk folders.
      if (!detectLocalFileMediaType(fileName)) {
        throw new HTTPException(400, {
          message: `Unsupported wallpaper file type: ${path.extname(fileName)}`,
        });
      }

      const bodyStream = c.req.raw.body;
      if (!bodyStream) {
        throw new HTTPException(400, { message: 'Uploaded wallpaper file is empty.' });
      }

      try {
        const nodeStream = Readable.fromWeb(bodyStream as unknown as NodeWebReadableStream);
        const imported = await context.wallpapers.importLocalWallpaperStream(fileName, nodeStream);
        return c.json({ wallpaper: toPublicWallpaper(imported) }, 201);
      } catch (error) {
        if (error instanceof HTTPException) {
          throw error;
        }

        const message = error instanceof Error ? error.message : String(error);
        throw new HTTPException(400, { message });
      }
    })
    // Updates per-wallpaper settings; with ?preview=true pushes live slider values without writing disk.
    .patch('/:id/settings', previewQueryValidator, itemSettingsPatchValidator, async (c) => {
      const wallpaperId = c.req.param('id');
      const { preview } = c.req.valid('query');
      const body = c.req.valid('json');

      if (preview) {
        const existing = await context.wallpapers.findWallpaperById(wallpaperId);
        if (!existing) {
          throw new HTTPException(404, { message: `Wallpaper not found: ${wallpaperId}` });
        }

        const customProps =
          existing.mediaType === 'web' || existing.mediaType === 'scene'
            ? existing.customProperties
            : [];
        const previewSettings = mergeWallpaperItemSettings(body, existing.settings, customProps);
        const currentGlobal = await context.settingsStore.load();
        if (currentGlobal.activeWallpaperId === wallpaperId) {
          await context.syncToWindows(currentGlobal, {
            wallpaperId,
            settings: previewSettings,
          });
        }

        return c.json(
          { wallpaper: toPublicWallpaper({ ...existing, settings: previewSettings }) },
          200,
        );
      }

      try {
        const updated = await context.wallpapers.updateWallpaperSettings(wallpaperId, body);
        const currentGlobal = await context.settingsStore.load();
        if (currentGlobal.activeWallpaperId === wallpaperId) {
          await context.syncToWindows(currentGlobal);
        }
        return c.json({ wallpaper: toPublicWallpaper(updated) }, 200);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof WallpaperNotFoundError) {
          throw new HTTPException(404, { message });
        }

        throw new HTTPException(400, { message });
      }
    })
    .post('/:id/settings/reset', async (c) => {
      const wallpaperId = c.req.param('id');

      try {
        const updated = await context.wallpapers.resetWallpaperSettings(wallpaperId);
        const currentGlobal = await context.settingsStore.load();
        if (currentGlobal.activeWallpaperId === wallpaperId) {
          await context.syncToWindows(currentGlobal);
        }
        return c.json({ wallpaper: toPublicWallpaper(updated) }, 200);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof WallpaperNotFoundError) {
          throw new HTTPException(404, { message });
        }

        throw new HTTPException(400, { message });
      }
    })
    .patch('/:id', renameWallpaperValidator, async (c) => {
      const wallpaperId = c.req.param('id');
      const { title } = c.req.valid('json');

      if (!wallpaperId.startsWith('local:')) {
        throw new HTTPException(403, {
          message: 'Only locally imported wallpapers can be renamed.',
        });
      }

      try {
        const updated = await context.wallpapers.renameLocalWallpaper(wallpaperId, title);
        return c.json({ wallpaper: toPublicWallpaper(updated) }, 200);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof WallpaperNotFoundError) {
          throw new HTTPException(404, { message });
        }

        throw new HTTPException(400, { message });
      }
    })
    .put('/:id/preview', async (c) => {
      const wallpaperId = c.req.param('id');

      if (!wallpaperId.startsWith('local:')) {
        throw new HTTPException(403, {
          message: 'Only locally imported wallpapers can update thumbnails.',
        });
      }

      const contentType = (c.req.header('content-type') ?? '').toLowerCase();
      let extension: '.jpg' | '.webp' | '.png';
      if (contentType.startsWith('image/webp')) {
        extension = '.webp';
      } else if (contentType.startsWith('image/png')) {
        extension = '.png';
      } else if (contentType.startsWith('image/jpeg') || contentType.startsWith('image/jpg')) {
        extension = '.jpg';
      } else {
        throw new HTTPException(400, {
          message: 'Preview image must use image/jpeg, image/webp, or image/png.',
        });
      }

      const buffer = await c.req.arrayBuffer();
      if (buffer.byteLength === 0) {
        throw new HTTPException(400, { message: 'Preview image payload is empty.' });
      }

      try {
        const updated = await context.wallpapers.saveLocalWallpaperPreview(
          wallpaperId,
          new Uint8Array(buffer),
          extension,
        );
        return c.json({ wallpaper: toPublicWallpaper(updated) }, 200);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof WallpaperNotFoundError) {
          throw new HTTPException(404, { message });
        }

        throw new HTTPException(400, { message });
      }
    })
    .delete('/:id', async (c) => {
      const wallpaperId = c.req.param('id');

      if (!wallpaperId.startsWith('local:')) {
        throw new HTTPException(403, {
          message: 'Only locally imported wallpapers can be deleted.',
        });
      }

      const existing = await context.wallpapers.findWallpaperById(wallpaperId);
      if (!existing) {
        throw new HTTPException(404, { message: `Wallpaper not found: ${wallpaperId}` });
      }

      // Stop playback in Antigravity windows before deleting files on disk so active media streams close first.
      const currentSettings = await context.settingsStore.load();
      if (currentSettings.activeWallpaperId === wallpaperId) {
        const cleared = await context.settingsStore.update({ activeWallpaperId: null });
        await context.syncToWindows(cleared);
      }

      const deleted = await context.wallpapers.deleteLocalWallpaper(wallpaperId);
      if (!deleted) {
        throw new HTTPException(404, { message: `Wallpaper not found: ${wallpaperId}` });
      }

      return c.json({ deletedId: wallpaperId }, 200);
    });
}
