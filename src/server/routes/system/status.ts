import { Hono } from 'hono';
import type { RouteContext } from '../index.js';

export const SIDECAR_IDENTITY_HEADER = 'X-Agy-Wallpaper-Sidecar';
export const SIDECAR_IDENTITY_VALUE = '1';

// Handles GET /api/status so the Vue panel can display CDP connection state
// and a second sidecar process can detect an already-running instance on the same port.
// Keep chained return type inferred so hc<WallpaperAppType> preserves RPC types.
export function createSystemStatusRoutes(context: RouteContext) {
  return new Hono().get('/', (c) => {
    c.header(SIDECAR_IDENTITY_HEADER, SIDECAR_IDENTITY_VALUE);
    return c.json(context.getCdpStatus(), 200);
  });
}
