import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { resolveWallpaperAsset } from '../../media/index.js';
import type { WallpaperAssetRequest } from '../../media/index.js';
import { createDiskFileResponse } from '../http/send-file.js';
import type { RouteContext } from './index.js';

function decodePathSegments(rawPath: string): string {
  try {
    return rawPath
      .split('/')
      .map((segment) => decodeURIComponent(segment))
      .join('/');
  } catch {
    throw new HTTPException(400, { message: 'Malformed URL encoding in media asset path.' });
  }
}

async function serveWallpaperAsset(
  request: Request,
  context: RouteContext,
  wallpaperId: string,
  assetRequest: WallpaperAssetRequest,
): Promise<Response> {
  const wallpaper = await context.wallpapers.findWallpaperById(wallpaperId);
  if (!wallpaper) {
    throw new HTTPException(404, { message: `Wallpaper not found: ${wallpaperId}` });
  }

  const resolved = resolveWallpaperAsset(wallpaper, assetRequest);
  if (!resolved) {
    throw new HTTPException(404, { message: 'Requested wallpaper asset is unavailable.' });
  }

  const fileResponse = await createDiskFileResponse(request, resolved.filePath);
  if (!fileResponse) {
    throw new HTTPException(404, { message: 'Wallpaper asset file not found on disk.' });
  }

  return fileResponse;
}

// Handles GET / HEAD for /media/:id/entry, /media/:id/preview, and /media/:id/files/*.
export function createMediaRoutes(context: RouteContext): Hono {
  const app = new Hono();

  app.get('/:id/entry', (c) => {
    return serveWallpaperAsset(c.req.raw, context, c.req.param('id'), { kind: 'entry' });
  });

  app.get('/:id/preview', (c) => {
    return serveWallpaperAsset(c.req.raw, context, c.req.param('id'), { kind: 'preview' });
  });

  app.get('/:id/files/*', (c) => {
    const marker = '/files/';
    const markerIndex = c.req.path.indexOf(marker);
    const rawRelativePath = markerIndex >= 0 ? c.req.path.slice(markerIndex + marker.length) : '';
    const relativePath = decodePathSegments(rawRelativePath);

    return serveWallpaperAsset(c.req.raw, context, c.req.param('id'), {
      kind: 'web-file',
      relativePath,
    });
  });

  return app;
}
