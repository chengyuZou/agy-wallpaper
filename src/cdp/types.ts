import type { GlobalSettings } from '../settings/types.js';
import type { WallpaperItem } from '../wallpapers/types.js';

export type CdpConnectionState = 'waiting' | 'connected' | 'stopped';

export interface CdpStatus {
  readonly state: CdpConnectionState;
  readonly cdpPort: number;
  readonly connectedWindowCount: number;
  readonly lastError: string | null;
}

export type InjectedActiveWallpaper = Pick<WallpaperItem, 'id' | 'mediaType' | 'settings'> & {
  // Full HTTP URL for loading the wallpaper media (image, video stream, or web index.html).
  readonly mediaUrl: string;
};

// Payload pushed over CDP into window.__agyWallpaper.apply(...).
export type InjectedWallpaperState = Pick<GlobalSettings, 'enabled' | 'panelOverlay'> & {
  // Base URL of the local wallpaper control panel (e.g. "http://127.0.0.1:32190"), used by the in-app launcher.
  readonly panelUrl: string;
  // Active wallpaper carrying its own display/audio settings; null when disabled or none selected.
  readonly wallpaper: InjectedActiveWallpaper | null;
};
