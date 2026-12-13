export {
  DEFAULT_WALLPAPER_SETTINGS,
  WALLPAPER_SETTINGS_LIMITS,
} from './types.js';
export type {
  WallpaperSettings,
  WallpaperSettingsPatch,
} from './types.js';

export {
  mergeWallpaperSettings,
  sanitizeSettingsPatch,
} from './sanitize.js';

export {
  createSettingsStore,
  resolveSettingsFilePath,
} from './store.js';
export type {
  SettingsStore,
} from './store.js';
