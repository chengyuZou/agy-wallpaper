import { Hono } from 'hono';
import type { RouteContext } from '../index.js';

// Handles GET /api/status so the Vue panel can display CDP connection state.
export function createSystemStatusRoutes(context: RouteContext): Hono {
  const app = new Hono();

  app.get('/', (c) => {
    return c.json(context.getCdpStatus());
  });

  return app;
}
