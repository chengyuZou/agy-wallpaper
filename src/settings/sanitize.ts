import {
  DEFAULT_WALLPAPER_SETTINGS,
  WALLPAPER_SETTINGS_LIMITS,
} from './types.js';
import type { WallpaperSettings, WallpaperSettingsPatch } from './types.js';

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

// Extracts only valid setting fields from untrusted JSON or API input and clamps numeric bounds.
export function sanitizeSettingsPatch(raw: unknown): WallpaperSettingsPatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const input = raw as Record<string, unknown>;
  const patch: { -readonly [K in keyof WallpaperSettings]?: WallpaperSettings[K] } = {};

  if (typeof input['enabled'] === 'boolean') {
    patch.enabled = input['enabled'];
  }

  const rawWallpaperId = input['activeWallpaperId'];
  if (rawWallpaperId === null) {
    patch.activeWallpaperId = null;
  } else if (typeof rawWallpaperId === 'string') {
    const trimmedId = rawWallpaperId.trim();
    if (trimmedId.length > 0) {
      patch.activeWallpaperId = trimmedId;
    }
  }

  const darkness = readClampedNumber(input, 'darkness', WALLPAPER_SETTINGS_LIMITS.darkness);
  if (darkness !== undefined) {
    patch.darkness = darkness;
  }

  const panelOverlay = readClampedNumber(
    input,
    'panelOverlay',
    WALLPAPER_SETTINGS_LIMITS.panelOverlay,
  );
  if (panelOverlay !== undefined) {
    patch.panelOverlay = panelOverlay;
  }

  const blurPx = readClampedNumber(input, 'blurPx', WALLPAPER_SETTINGS_LIMITS.blurPx);
  if (blurPx !== undefined) {
    patch.blurPx = blurPx;
  }

  if (typeof input['muted'] === 'boolean') {
    patch.muted = input['muted'];
  }

  const volume = readClampedNumber(input, 'volume', WALLPAPER_SETTINGS_LIMITS.volume);
  if (volume !== undefined) {
    patch.volume = volume;
  }

  const rawPort = input['cdpPort'];
  if (
    typeof rawPort === 'number' &&
    Number.isInteger(rawPort) &&
    rawPort >= WALLPAPER_SETTINGS_LIMITS.cdpPort.min &&
    rawPort <= WALLPAPER_SETTINGS_LIMITS.cdpPort.max
  ) {
    patch.cdpPort = rawPort;
  }

  return patch;
}

export function mergeWallpaperSettings(
  rawPatch: unknown,
  base: WallpaperSettings = DEFAULT_WALLPAPER_SETTINGS,
): WallpaperSettings {
  const sanitizedPatch = sanitizeSettingsPatch(rawPatch);

  return {
    ...base,
    ...sanitizedPatch,
  };
}
