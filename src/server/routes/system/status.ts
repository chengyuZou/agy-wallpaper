import { Hono } from 'hono';
import type { RouteContext } from '../index.js';

// Handles GET /api/status so the Vue panel can display CDP connection state.
// Keep chained return type inferred so hc<WallpaperAppType> preserves RPC types.
export function createSystemStatusRoutes(context: RouteContext) {
  return new Hono().get('/', (c) => {
    return c.json(context.getCdpStatus(), 200);
  });
}
