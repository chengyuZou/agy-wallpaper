import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import type { CdpStatus, PreviewWallpaperSettingsOverride } from '../../cdp/index.js';
import { resolveSafeChildPath } from '../../platform/fs-helpers.js';
import type { GlobalSettings, SettingsStore } from '../../settings/index.js';
import type { WallpaperCollection } from '../../wallpapers/index.js';
import { TEX_EXPOSED_HEADERS, UPLOAD_FILENAME_HEADER } from '../http/headers.js';
import { createDiskFileResponse } from '../http/send-file.js';
import { createMediaRoutes } from './media.js';
import { createSettingsRoutes } from './settings/values.js';
import { createSystemStatusRoutes } from './system/status.js';
import { createWallpaperRoutes } from './wallpapers.js';

export interface RouteContext {
  readonly wallpapers: WallpaperCollection;
  readonly settingsStore: SettingsStore;
  readonly getCdpStatus: () => CdpStatus;
  readonly syncToWindows: (
    settings: GlobalSettings,
    previewWallpaperSettings?: PreviewWallpaperSettingsOverride,
  ) => Promise<void>;
  readonly updateCdpPort: (nextPort: number) => Promise<void>;
  readonly uiDistDir: string | null;
  readonly getAllowedPort?: () => number | null;
}

function isAllowedHostHeader(
  rawHost: string | undefined, 
  allowedPort: number | null
): boolean {
  if (!rawHost) {
    return false;
  }

  const normalizedHost = rawHost.trim().toLowerCase();
  if (allowedPort !== null) {
    return (
      normalizedHost === `127.0.0.1:${allowedPort}` ||
      normalizedHost === `localhost:${allowedPort}`
    );
  }

  return /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(normalizedHost);
}

function isAllowedLocalOrigin(
  rawOrigin: string | undefined,
  allowedPort: number | null,
): boolean {
  if (rawOrigin === undefined) {
    return true;
  }

  const normalized = rawOrigin.trim().toLowerCase();
  if (allowedPort !== null) {
    return (
      normalized === `http://127.0.0.1:${allowedPort}` ||
      normalized === `http://localhost:${allowedPort}`
    );
  }

  return /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(normalized);
}

const HEARTBEAT_PING_INTERVAL_MS = 15_000;
const HEARTBEAT_ENCODER = new TextEncoder();

function isCrossOriginReadPath(pathname: string): boolean {
  return pathname.startsWith('/media/') || pathname === '/heartbeat';
}

// Read-only SSE keepalive stream consumed by the injected window script so disabling/killing the
// sidecar on Windows (where SIGTERM does not run) triggers automatic DOM cleanup in the host window.
function createHeartbeatResponse(signal: AbortSignal): Response {
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const stopTimer = () => {
    closed = true;
    if (pingTimer !== null) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
  };

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enqueueComment = (comment: string) => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(HEARTBEAT_ENCODER.encode(`: ${comment}\n\n`));
        } catch {
          stopTimer();
        }
      };

      enqueueComment('connected');
      pingTimer = setInterval(() => enqueueComment('ping'), HEARTBEAT_PING_INTERVAL_MS);
      if (typeof pingTimer.unref === 'function') {
        pingTimer.unref();
      }

      const handleAbort = () => {
        stopTimer();
        try {
          controller.close();
        } catch {
          // Stream may already be closed by the client.
        }
      };

      if (signal.aborted) {
        handleAbort();
      } else {
        signal.addEventListener('abort', handleAbort, { once: true });
      }
    },
    cancel() {
      stopTimer();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

function resolveSafeUiFilePath(uiDistDir: string, pathname: string): string | null {
  const relativeUrlPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');

  let decodedRelativePath: string;
  try {
    decodedRelativePath = relativeUrlPath
      .split('/')
      .map((segment) => decodeURIComponent(segment))
      .join('/');
  } catch {
    return null;
  }

  return resolveSafeChildPath(uiDistDir, decodedRelativePath);
}

// Keep API route registration chained so ui/src/api/client.ts can infer routes via hc<WallpaperAppType>.
function createApiRoutes(context: RouteContext) {
  return new Hono()
    .use('*', async (c, next) => {
      const allowedPort = context.getAllowedPort?.() ?? null;
      if (!isAllowedHostHeader(c.req.header('host'), allowedPort)) {
        throw new HTTPException(403, { message: 'Forbidden host.' });
      }
      await next();
    })
    .use('/api/*', async (c, next) => {
      const rawOrigin = c.req.header('origin');
      const allowedPort = context.getAllowedPort?.() ?? null;
      if (rawOrigin !== undefined && !isAllowedLocalOrigin(rawOrigin, allowedPort)) {
        throw new HTTPException(403, { message: 'Forbidden origin.' });
      }
      await next();
    })
    .use(
      '*',
      cors({
        origin: (origin, c) => {
          // Read-only /media/* and /heartbeat routes are fetched cross-origin by sandboxed web iframes
          // and the Antigravity window injector; /api/* stays restricted to localhost.
          if (isCrossOriginReadPath(c.req.path)) {
            return '*';
          }
          const allowedPort = context.getAllowedPort?.() ?? null;
          return isAllowedLocalOrigin(origin, allowedPort) ? origin : null;
        },
        allowMethods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowHeaders: ['Content-Type', 'Range', UPLOAD_FILENAME_HEADER],
        exposeHeaders: [
          'Content-Range',
          'Accept-Ranges',
          'Content-Length',
          'ETag',
          ...TEX_EXPOSED_HEADERS,
        ],
      }),
    )
    .get('/heartbeat', (c) => createHeartbeatResponse(c.req.raw.signal))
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
