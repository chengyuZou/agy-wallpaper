import { buildWallpaperMediaPath } from '../media/index.js';
import { DEFAULT_GLOBAL_SETTINGS } from '../settings/types.js';
import type { GlobalSettings } from '../settings/types.js';
import type {
  WallpaperItem,
  WallpaperItemSettings,
  WallpaperPropertyValue,
} from '../wallpapers/index.js';
import type { InjectedActiveWallpaper, InjectedWallpaperState } from './types.js';

export interface PreviewWallpaperSettingsOverride {
  readonly wallpaperId: string;
  readonly settings: WallpaperItemSettings;
}

export interface BuildInjectedWallpaperStateOptions {
  readonly settings: GlobalSettings;
  readonly findWallpaperById: (id: string) => Promise<WallpaperItem | null>;
  readonly serverBaseUrl: string;
  // Optional transient per-wallpaper settings override while dragging a slider without writing disk.
  readonly previewWallpaperSettings?: PreviewWallpaperSettingsOverride | undefined;
}

// Expands web/scene customProperties with defaults overlaid by saved/preview overrides so the
// renderer receives every declared property on initial load while image/video pass through unchanged.
function resolveInjectedSettings(
  wallpaper: WallpaperItem,
  settings: WallpaperItemSettings,
): WallpaperItemSettings {
  if (
    (wallpaper.mediaType !== 'web' && wallpaper.mediaType !== 'scene') ||
    wallpaper.customProperties.length === 0
  ) {
    return settings;
  }

  const resolvedProperties: Record<string, WallpaperPropertyValue> = {};
  for (const property of wallpaper.customProperties) {
    resolvedProperties[property.key] =
      settings.properties[property.key] ?? property.defaultValue;
  }

  return {
    ...settings,
    properties: resolvedProperties,
  };
}

// Resolves global settings and the active wallpaper (with its own settings) into the CDP payload.
export async function buildInjectedWallpaperState(
  options: BuildInjectedWallpaperStateOptions,
): Promise<InjectedWallpaperState> {
  const { settings, findWallpaperById, serverBaseUrl, previewWallpaperSettings } = options;
  let activeWallpaper: InjectedActiveWallpaper | null = null;

  if (settings.enabled && settings.activeWallpaperId) {
    const found = await findWallpaperById(settings.activeWallpaperId);
    if (found) {
      const effectiveSettings =
        previewWallpaperSettings && previewWallpaperSettings.wallpaperId === found.id
          ? previewWallpaperSettings.settings
          : found.settings;

      activeWallpaper = {
        id: found.id,
        mediaType: found.mediaType,
        mediaUrl: `${serverBaseUrl}${buildWallpaperMediaPath(found.id)}`,
        settings: resolveInjectedSettings(found, effectiveSettings),
      };
    }
  }

  return {
    enabled: settings.enabled,
    panelOverlay: settings.panelOverlay,
    panelUrl: serverBaseUrl,
    wallpaper: activeWallpaper,
  };
}

// Default disabled payload used before the initial wallpaper state is resolved on startup.
export const DISABLED_WALLPAPER_STATE: InjectedWallpaperState = {
  enabled: false,
  panelOverlay: DEFAULT_GLOBAL_SETTINGS.panelOverlay,
  panelUrl: '',
  wallpaper: null,
};

export const DESTROY_WALLPAPER_EXPRESSION =
  'window.__agyWallpaper?.destroy(); delete window.__agyWallpaper;';

// Wraps the compiled injector bundle without embedding mutable state so Chromium only needs
// to register it once per window via Page.addScriptToEvaluateOnNewDocument.
export function buildBootstrapScript(injectorBundleCode: string): string {
  return `(() => {
  // Page.addScriptToEvaluateOnNewDocument also runs inside nested iframes; only inject into the top-level window.
  if (window.top !== window) return;

  const installController = () => {
    ${injectorBundleCode}
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', installController, { once: true });
    return;
  }

  installController();
})();`;
}

// Builds a lightweight expression that applies the latest wallpaper state in the top-level window.
export function buildUpdateWallpaperExpression(state: InjectedWallpaperState): string {
  const serializedState = JSON.stringify(state);

  return `(() => {
  if (window.top !== window) return;

  const applyNow = () => {
    window.__agyWallpaper?.apply(${serializedState});
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyNow, { once: true });
    return;
  }

  applyNow();
})();`;
}
