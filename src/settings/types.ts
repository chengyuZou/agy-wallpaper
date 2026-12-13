export interface WallpaperSettings {
  readonly enabled: boolean;
  readonly activeWallpaperId: string | null;
  // Full-screen darkening veil opacity over the wallpaper (0 to 1).
  readonly darkness: number;
  // Translucent panel backdrop opacity applied across Antigravity UI surfaces (0 to 0.85).
  readonly panelOverlay: number;
  // CSS filter blur radius in pixels applied directly to the wallpaper layer (0 disables blur).
  readonly blurPx: number;
  // Whether video wallpaper audio playback is muted.
  readonly muted: boolean;
  // Video wallpaper playback volume (0 to 1); ignored while muted is true.
  readonly volume: number;
  // Local Chromium remote debugging port used to connect to Antigravity windows (1024 to 65535).
  readonly cdpPort: number;
}

export type WallpaperSettingsPatch = Partial<WallpaperSettings>;

export const WALLPAPER_SETTINGS_LIMITS = {
  darkness: { min: 0, max: 1 },
  panelOverlay: { min: 0, max: 0.85 },
  blurPx: { min: 0, max: 20 },
  volume: { min: 0, max: 1 },
  cdpPort: { min: 1024, max: 65535 },
} as const;

export const DEFAULT_WALLPAPER_SETTINGS: WallpaperSettings = {
  enabled: true,
  activeWallpaperId: null,
  darkness: 0.35,
  panelOverlay: 0.45,
  blurPx: 0,
  muted: true,
  volume: 0.5,
  cdpPort: 9222,
};
