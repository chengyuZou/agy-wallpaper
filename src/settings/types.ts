export interface WallpaperSettings {
  readonly enabled: boolean;
  readonly activeWallpaperId: string | null;
  // Full-screen darkening veil opacity over the wallpaper (0 to 1).
  readonly darkness: number;
  // Translucent backdrop opacity behind text-heavy reading panels (0 to 0.85).
  readonly panelOverlay: number;
  // Optional CSS backdrop blur radius in pixels (0 disables blur).
  readonly blurPx: number;
  readonly muted: boolean;
  readonly volume: number;
  readonly cdpPort: number;
}

export interface WallpaperSettingsPatch {
  enabled?: boolean;
  activeWallpaperId?: string | null;
  darkness?: number;
  panelOverlay?: number;
  blurPx?: number;
  muted?: boolean;
  volume?: number;
  cdpPort?: number;
}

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
