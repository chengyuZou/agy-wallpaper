import type { WallpaperPropertyValue } from '../types.js';

export interface WallpaperItemSettings {
  // Full-screen darkening veil opacity over the wallpaper (0 to 1).
  readonly darkness: number;
  // CSS filter blur radius in pixels applied directly to the wallpaper layer (0 disables blur).
  readonly blurPx: number;
  // Whether audio playback is muted for video/audio wallpapers.
  readonly muted: boolean;
  // Playback volume (0 to 1); ignored while muted is true.
  readonly volume: number;
  // User overrides for project.json general.properties (only non-default keys are persisted).
  readonly properties: Readonly<Record<string, WallpaperPropertyValue>>;
}

export type WallpaperItemSettingsPatch = Partial<WallpaperItemSettings>;

export const WALLPAPER_ITEM_SETTINGS_LIMITS = {
  darkness: { min: 0, max: 1 },
  blurPx: { min: 0, max: 20 },
  volume: { min: 0, max: 1 },
} as const;

export const DEFAULT_WALLPAPER_ITEM_SETTINGS: WallpaperItemSettings = {
  darkness: 0.35,
  blurPx: 0,
  muted: true,
  volume: 0.5,
  properties: {},
};
