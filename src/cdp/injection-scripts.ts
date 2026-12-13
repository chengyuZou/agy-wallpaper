import { buildMediaEntryPath } from '../media/index.js';
import { DEFAULT_WALLPAPER_SETTINGS } from '../settings/types.js';
import type { WallpaperSettings } from '../settings/types.js';
import type { WallpaperItem } from '../wallpapers/types.js';
import type { InjectedWallpaperState } from './types.js';

export interface BuildInjectedWallpaperStateOptions {
  readonly settings: WallpaperSettings;
  readonly findWallpaperById: (id: string) => Promise<WallpaperItem | null>;
  readonly serverBaseUrl: string;
}

// Resolves user settings and the active wallpaper into the payload pushed into Antigravity windows.
export async function buildInjectedWallpaperState(
  options: BuildInjectedWallpaperStateOptions,
): Promise<InjectedWallpaperState> {
  const { settings, findWallpaperById, serverBaseUrl } = options;
  let activeWallpaper: InjectedWallpaperState['wallpaper'] = null;

  if (settings.enabled && settings.activeWallpaperId) {
    const found = await findWallpaperById(settings.activeWallpaperId);
    if (found) {
      activeWallpaper = {
        id: found.id,
        mediaType: found.mediaType,
        entryUrl: `${serverBaseUrl}${buildMediaEntryPath(found.id)}`,
      };
    }
  }

  return {
    enabled: settings.enabled,
    darkness: settings.darkness,
    panelOverlay: settings.panelOverlay,
    blurPx: settings.blurPx,
    muted: settings.muted,
    volume: settings.volume,
    panelUrl: serverBaseUrl,
    wallpaper: activeWallpaper,
  };
}

// Default disabled payload used before the initial wallpaper state is resolved on startup.
export const DISABLED_WALLPAPER_STATE: InjectedWallpaperState = {
  enabled: false,
  darkness: DEFAULT_WALLPAPER_SETTINGS.darkness,
  panelOverlay: DEFAULT_WALLPAPER_SETTINGS.panelOverlay,
  blurPx: DEFAULT_WALLPAPER_SETTINGS.blurPx,
  muted: DEFAULT_WALLPAPER_SETTINGS.muted,
  volume: DEFAULT_WALLPAPER_SETTINGS.volume,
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
