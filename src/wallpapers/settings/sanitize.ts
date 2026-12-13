import {
  DEFAULT_WALLPAPER_ITEM_SETTINGS,
  WALLPAPER_ITEM_SETTINGS_LIMITS,
} from './types.js';
import type { WallpaperItemSettings, WallpaperItemSettingsPatch } from './types.js';

interface NumericLimit {
  readonly min: number;
  readonly max: number;
}

function readClampedNumber(
  input: Record<string, unknown>,
  key: string,
  limits: NumericLimit,
): number | undefined {
  const value = input[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }

  return Math.min(limits.max, Math.max(limits.min, value));
}

// Extracts only valid per-wallpaper setting fields from untrusted JSON or API input and clamps numeric bounds.
export function sanitizeWallpaperItemSettingsPatch(raw: unknown): WallpaperItemSettingsPatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const input = raw as Record<string, unknown>;
  const patch: { -readonly [K in keyof WallpaperItemSettings]?: WallpaperItemSettings[K] } = {};

  const darkness = readClampedNumber(input, 'darkness', WALLPAPER_ITEM_SETTINGS_LIMITS.darkness);
  if (darkness !== undefined) {
    patch.darkness = darkness;
  }

  const blurPx = readClampedNumber(input, 'blurPx', WALLPAPER_ITEM_SETTINGS_LIMITS.blurPx);
  if (blurPx !== undefined) {
    patch.blurPx = blurPx;
  }

  if (typeof input['muted'] === 'boolean') {
    patch.muted = input['muted'];
  }

  const volume = readClampedNumber(input, 'volume', WALLPAPER_ITEM_SETTINGS_LIMITS.volume);
  if (volume !== undefined) {
    patch.volume = volume;
  }

  return patch;
}

export function mergeWallpaperItemSettings(
  rawPatch: unknown,
  base: WallpaperItemSettings = DEFAULT_WALLPAPER_ITEM_SETTINGS,
): WallpaperItemSettings {
  const sanitizedPatch = sanitizeWallpaperItemSettingsPatch(rawPatch);

  return {
    ...base,
    ...sanitizedPatch,
  };
}

export function isWallpaperItemSettingsEqual(
  left: WallpaperItemSettings,
  right: WallpaperItemSettings,
): boolean {
  return (
    left.darkness === right.darkness &&
    left.blurPx === right.blurPx &&
    left.muted === right.muted &&
    left.volume === right.volume
  );
}
