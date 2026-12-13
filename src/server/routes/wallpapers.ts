import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeWebReadableStream } from 'node:stream/web';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { validator } from 'hono/validator';
import type { WallpaperItem } from '../../wallpapers/index.js';
import type { RouteContext } from './index.js';

export type PublicWallpaperItem = Pick<
  WallpaperItem,
  'id' | 'source' | 'mediaType' | 'title'
> & {
  readonly entryUrl: string;
  readonly previewUrl: string | null;
};

export function toPublicWallpaper(item: WallpaperItem): PublicWallpaperItem {
  const encodedId = encodeURIComponent(item.id);
  const hasPreview = item.mediaType === 'image' ? true : item.previewImagePath !== null;

  return {
    id: item.id,
    source: item.source,
    mediaType: item.mediaType,
    title: item.title,
    entryUrl: `/media/${encodedId}/entry`,
    previewUrl: hasPreview ? `/media/${encodedId}/preview` : null,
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
      const fileName = parseUploadFileName(c.req.header('x-filename'));
      const bodyStream = c.req.raw.body;
      if (!bodyStream) {
        throw new HTTPException(400, { message: 'Uploaded wallpaper file is empty.' });
      }

      const tempDir = await mkdtemp(path.join(os.tmpdir(), 'agy-wallpaper-upload-'));
      const tempFilePath = path.join(tempDir, fileName);

      try {
        const nodeStream = Readable.fromWeb(bodyStream as unknown as NodeWebReadableStream);
        await pipeline(nodeStream, createWriteStream(tempFilePath));

        const info = await stat(tempFilePath);
        if (info.size === 0) {
          throw new HTTPException(400, { message: 'Uploaded wallpaper file is empty.' });
        }

        const imported = await context.wallpapers.importLocalWallpaper(tempFilePath);
        return c.json({ wallpaper: toPublicWallpaper(imported) }, 201);
      } catch (error) {
        if (error instanceof HTTPException) {
          throw error;
        }

        const message = error instanceof Error ? error.message : String(error);
        throw new HTTPException(400, { message });
      } finally {
        await rm(tempDir, { recursive: true, force: true }).catch(() => {});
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
        if (message.includes('not found')) {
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

      const deleted = await context.wallpapers.deleteLocalWallpaper(wallpaperId);
      if (!deleted) {
        throw new HTTPException(404, { message: `Wallpaper not found: ${wallpaperId}` });
      }

      // Clear activeWallpaperId if the user deleted the wallpaper currently playing.
      const currentSettings = await context.settingsStore.load();
      if (currentSettings.activeWallpaperId === wallpaperId) {
        const cleared = await context.settingsStore.update({ activeWallpaperId: null });
        await context.syncToWindows(cleared);
      }

      return c.json({ deletedId: wallpaperId }, 200);
    });
}
