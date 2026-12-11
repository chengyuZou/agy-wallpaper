import {
  DEFAULT_WALLPAPER_SETTINGS,
  WALLPAPER_SETTINGS_LIMITS,
} from './types.js';
import type { WallpaperSettings, WallpaperSettingsPatch } from './types.js';

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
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

  if (isFiniteNumber(input['darkness'])) {
    patch.darkness = clampNumber(
      input['darkness'],
      WALLPAPER_SETTINGS_LIMITS.darkness.min,
      WALLPAPER_SETTINGS_LIMITS.darkness.max,
    );
  }

  if (isFiniteNumber(input['panelOverlay'])) {
    patch.panelOverlay = clampNumber(
      input['panelOverlay'],
      WALLPAPER_SETTINGS_LIMITS.panelOverlay.min,
      WALLPAPER_SETTINGS_LIMITS.panelOverlay.max,
    );
  }

  if (isFiniteNumber(input['blurPx'])) {
    patch.blurPx = clampNumber(
      input['blurPx'],
      WALLPAPER_SETTINGS_LIMITS.blurPx.min,
      WALLPAPER_SETTINGS_LIMITS.blurPx.max,
    );
  }

  if (typeof input['muted'] === 'boolean') {
    patch.muted = input['muted'];
  }

  if (isFiniteNumber(input['volume'])) {
    patch.volume = clampNumber(
      input['volume'],
      WALLPAPER_SETTINGS_LIMITS.volume.min,
      WALLPAPER_SETTINGS_LIMITS.volume.max,
    );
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
