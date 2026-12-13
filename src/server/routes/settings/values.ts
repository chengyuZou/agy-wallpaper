import { Hono } from 'hono';
import { validator } from 'hono/validator';
import { mergeWallpaperSettings } from '../../../settings/index.js';
import type { WallpaperSettingsPatch } from '../../../settings/types.js';
import type { RouteContext } from '../index.js';

const settingsPatchValidator = validator('json', (value: WallpaperSettingsPatch, c) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return c.json({ error: 'Expected a JSON object.' }, 400);
  }

  return value;
});

// Handles GET / PATCH /api/settings and POST /api/settings/reset.
// Keep chained return type inferred so hc<WallpaperAppType> preserves RPC input and output types.
export function createSettingsRoutes(context: RouteContext) {
  return new Hono()
    .get('/', async (c) => {
      const current = await context.settingsStore.load();
      return c.json(current, 200);
    })
    .patch('/', settingsPatchValidator, async (c) => {
      const body = c.req.valid('json');
      const previous = await context.settingsStore.load();
      const updated = await context.settingsStore.update(body);

      if (updated.cdpPort !== previous.cdpPort) {
        await context.updateCdpPort(updated.cdpPort);
      }

      await context.syncToWindows(updated);
      return c.json(updated, 200);
    })
    // Pushes transient visual/audio slider values to Antigravity windows without writing settings.json.
    .post('/preview', settingsPatchValidator, async (c) => {
      const body = c.req.valid('json');
      const current = await context.settingsStore.load();
      const previewSettings = mergeWallpaperSettings(
        { ...body, cdpPort: current.cdpPort },
        current,
      );

      await context.syncToWindows(previewSettings);
      return c.json(previewSettings, 200);
    })
    .post('/reset', async (c) => {
      const previous = await context.settingsStore.load();
      const resetSettings = await context.settingsStore.reset();

      if (resetSettings.cdpPort !== previous.cdpPort) {
        await context.updateCdpPort(resetSettings.cdpPort);
      }

      await context.syncToWindows(resetSettings);
      return c.json(resetSettings, 200);
    });
}
