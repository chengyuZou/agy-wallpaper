import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import type { CdpWatcherStatus } from '../../cdp/index.js';
import type { SettingsStore, WallpaperSettings } from '../../settings/index.js';
import type { WallpaperCollection } from '../../wallpapers/index.js';
import { createDiskFileResponse } from '../http/send-file.js';
import { createMediaRoutes } from './media.js';
import { createSettingsRoutes } from './settings/values.js';
import { createSystemStatusRoutes } from './system/status.js';
import { createWallpaperRoutes } from './wallpapers.js';

export interface RouteContext {
  readonly wallpapers: WallpaperCollection;
  readonly settingsStore: SettingsStore;
  readonly getCdpStatus: () => CdpWatcherStatus;
  readonly syncToWindows: (settings: WallpaperSettings) => Promise<void>;
  readonly updateCdpPort: (nextPort: number) => Promise<void>;
  readonly uiDistDir: string | null;
}

function resolveSafeUiFilePath(uiDistDir: string, pathname: string): string | null {
  const relativeUrlPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');

  let decodedSegments: string[];
  try {
    decodedSegments = relativeUrlPath.split('/').map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }

  const resolvedRoot = path.resolve(uiDistDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...decodedSegments);
  const relativeFromRoot = path.relative(resolvedRoot, resolvedTarget);

  if (
    !relativeFromRoot ||
    relativeFromRoot.startsWith('..') ||
    path.isAbsolute(relativeFromRoot)
  ) {
    return null;
  }

  return resolvedTarget;
}

// Keep API route registration chained so ui/src/api/client.ts can infer routes via hc<WallpaperAppType>.
function createApiRoutes(context: RouteContext) {
  return new Hono()
    .use(
      '*',
      cors({
        origin: '*',
        allowMethods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Range', 'X-Filename'],
        exposeHeaders: ['Content-Range', 'Accept-Ranges', 'Content-Length', 'ETag'],
      }),
    )
    // Required by Chromium Private Network Access when the injected workbench fetches localhost media.
    .use('*', async (c, next) => {
      await next();
      c.header('Access-Control-Allow-Private-Network', 'true');
    })
    .route('/api/status', createSystemStatusRoutes(context))
    .route('/api/settings', createSettingsRoutes(context))
    .route('/api/wallpapers', createWallpaperRoutes(context))
    .route('/media', createMediaRoutes(context));
}

export type WallpaperAppType = ReturnType<typeof createApiRoutes>;

export function createWallpaperApp(context: RouteContext) {
  const app = createApiRoutes(context);

  if (context.uiDistDir) {
    const uiDistDir = context.uiDistDir;

    app.get('*', async (c) => {
      const uiFilePath = resolveSafeUiFilePath(uiDistDir, c.req.path);
      if (!uiFilePath) {
        return c.json({ error: 'Not found.' }, 404);
      }

      const fileResponse = await createDiskFileResponse(c.req.raw, uiFilePath, {
        cacheControl: c.req.path === '/' ? 'no-cache' : 'public, max-age=3600',
      });
      if (!fileResponse) {
        return c.json({ error: 'Not found.' }, 404);
      }

      return fileResponse;
    });
  }

  app.notFound((c) => c.json({ error: 'Not found.' }, 404));

  app.onError((error, c) => {
    if (error instanceof HTTPException) {
      return c.json({ error: error.message }, error.status);
    }

    console.warn('[agy-wallpaper] Unexpected HTTP server error:', error);
    return c.json({ error: 'Internal server error.' }, 500);
  });

  return app;
}
