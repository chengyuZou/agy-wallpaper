import type { WallpaperSettings } from '../settings/types.js';
import type { WallpaperItem } from '../wallpapers/types.js';

export type CdpConnectionState = 'waiting' | 'connected' | 'stopped';

export interface CdpStatus {
  readonly state: CdpConnectionState;
  readonly cdpPort: number;
  readonly connectedWindowCount: number;
  readonly lastError: string | null;
}

// Payload pushed over CDP into window.__agyWallpaper.apply(...).
export type InjectedWallpaperState = Omit<
  WallpaperSettings,
  'activeWallpaperId' | 'cdpPort'
> & {
  // Base URL of the local wallpaper control panel (e.g. "http://127.0.0.1:32190"), used by the in-app launcher.
  readonly panelUrl: string;
  readonly wallpaper:
    | (Pick<WallpaperItem, 'id' | 'mediaType'> & { readonly entryUrl: string })
    | null;
};
