import { Hono } from 'hono';
import { validator } from 'hono/validator';
import { mergeGlobalSettings } from '../../../settings/index.js';
import type { GlobalSettingsPatch } from '../../../settings/types.js';
import type { RouteContext } from '../index.js';

const previewQueryValidator = validator(
  'query',
  (value: { readonly preview?: string }) => ({
    preview: value.preview === 'true',
  }),
);

const globalSettingsPatchValidator = validator('json', (value: GlobalSettingsPatch, c) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return c.json({ error: 'Expected a JSON object.' }, 400);
  }

  return value;
});

// Handles GET / PATCH /api/settings (with optional ?preview=true) and POST /api/settings/reset.
// Keep chained return type inferred so hc<WallpaperAppType> preserves RPC input and output types.
export function createSettingsRoutes(context: RouteContext) {
  return new Hono()
    .get('/', async (c) => {
      const current = await context.settingsStore.load();
      return c.json(current, 200);
    })
    .patch('/', previewQueryValidator, globalSettingsPatchValidator, async (c) => {
      const { preview } = c.req.valid('query');
      const body = c.req.valid('json');
      const previous = await context.settingsStore.load();

      if (preview) {
        // Push transient global slider changes to Antigravity windows without writing settings.json.
        const previewSettings = mergeGlobalSettings(
          { ...body, cdpPort: previous.cdpPort },
          previous,
        );
        await context.syncToWindows(previewSettings);
        return c.json(previewSettings, 200);
      }

      const updated = await context.settingsStore.update(body);

      if (updated.cdpPort !== previous.cdpPort) {
        await context.updateCdpPort(updated.cdpPort);
      }

      await context.syncToWindows(updated);
      return c.json(updated, 200);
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
