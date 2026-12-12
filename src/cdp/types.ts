import type { WallpaperSettings } from '../settings/types.js';
import type { WallpaperItem } from '../wallpapers/types.js';

export type CdpConnectionState = 'waiting' | 'connected' | 'stopped';

export interface CdpWatcherStatus {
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
  readonly wallpaper:
    | (Pick<WallpaperItem, 'id' | 'mediaType'> & { readonly entryUrl: string })
    | null;
};
