import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { RouteContext } from '../index.js';

async function parseJsonObject(request: Request): Promise<Record<string, unknown>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new HTTPException(400, { message: 'Request body must be valid JSON.' });
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HTTPException(400, { message: 'Expected a JSON object.' });
  }

  return body as Record<string, unknown>;
}

// Handles GET / PATCH /api/settings and POST /api/settings/reset.
export function createSettingsRoutes(context: RouteContext): Hono {
  const app = new Hono();

  app.get('/', async (c) => {
    const current = await context.settingsStore.load();
    return c.json(current);
  });

  app.patch('/', async (c) => {
    const [previous, body] = await Promise.all([
      context.settingsStore.load(),
      parseJsonObject(c.req.raw),
    ]);
    const updated = await context.settingsStore.update(body);

    if (updated.cdpPort !== previous.cdpPort) {
      await context.updateCdpPort(updated.cdpPort);
    }

    await context.syncToWindows(updated);
    return c.json(updated);
  });

  app.post('/reset', async (c) => {
    const previous = await context.settingsStore.load();
    const resetSettings = await context.settingsStore.reset();

    if (resetSettings.cdpPort !== previous.cdpPort) {
      await context.updateCdpPort(resetSettings.cdpPort);
    }

    await context.syncToWindows(resetSettings);
    return c.json(resetSettings);
  });

  return app;
}
