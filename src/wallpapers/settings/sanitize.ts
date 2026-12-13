import type { WallpaperProperty, WallpaperPropertyValue } from '../types.js';
import {
  DEFAULT_WALLPAPER_ITEM_SETTINGS,
  WALLPAPER_ITEM_SETTINGS_LIMITS,
} from './types.js';
import type { WallpaperItemSettings, WallpaperItemSettingsPatch } from './types.js';

interface NumericLimit {
  readonly min: number;
  readonly max: number;
}

const DISALLOWED_PROPERTY_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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

// Parses Wallpaper Engine "r g b" decimal strings (each channel 0..1); returns null on invalid input.
export function parseClampedRgbColor(rawValue: unknown): string | null {
  if (typeof rawValue !== 'string') {
    return null;
  }

  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }

  const parts = trimmed.split(/\s+/).map(Number);
  if (parts.length !== 3 || parts.some((channel) => !Number.isFinite(channel))) {
    return null;
  }

  return parts.map((channel) => Math.min(1, Math.max(0, channel))).join(' ');
}

function isPrimitivePropertyValue(value: unknown): value is WallpaperPropertyValue {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function sanitizeRawPropertiesMap(
  raw: unknown,
): Readonly<Record<string, WallpaperPropertyValue>> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }

  const cleaned: Record<string, WallpaperPropertyValue> = {};
  let hasEntry = false;

  for (const [key, value] of Object.entries(raw)) {
    if (!key || DISALLOWED_PROPERTY_KEYS.has(key) || !isPrimitivePropertyValue(value)) {
      continue;
    }

    cleaned[key] = value;
    hasEntry = true;
  }

  return hasEntry ? cleaned : undefined;
}

function validateCustomPropertyValue(
  property: WallpaperProperty,
  rawValue: WallpaperPropertyValue,
): WallpaperPropertyValue | null {
  switch (property.type) {
    case 'slider':
      if (typeof rawValue !== 'number' || !Number.isFinite(rawValue)) {
        return null;
      }
      return Math.min(property.max, Math.max(property.min, rawValue));

    case 'bool':
      return typeof rawValue === 'boolean' ? rawValue : null;

    case 'combo':
      if (typeof rawValue !== 'string') {
        return null;
      }
      return property.options.some((option) => option.value === rawValue) ? rawValue : null;

    case 'color':
      return parseClampedRgbColor(rawValue);

    case 'textinput':
      return typeof rawValue === 'string' ? rawValue : null;
  }
}

// Filters and clamps a property override map against declared general.properties, omitting values equal to defaultValue.
export function sanitizeCustomProperties(
  rawProperties: Readonly<Record<string, WallpaperPropertyValue>>,
  customProperties: readonly WallpaperProperty[],
): Readonly<Record<string, WallpaperPropertyValue>> {
  const rawKeys = Object.keys(rawProperties);
  if (rawKeys.length === 0 || customProperties.length === 0) {
    return {};
  }

  const propertiesByKey = new Map(customProperties.map((property) => [property.key, property]));
  const overrides: Record<string, WallpaperPropertyValue> = {};

  for (const key of rawKeys) {
    const rawValue = rawProperties[key];
    const property = propertiesByKey.get(key);
    if (rawValue === undefined || !property) {
      continue;
    }

    const validated = validateCustomPropertyValue(property, rawValue);
    if (validated === null || validated === property.defaultValue) {
      continue;
    }

    overrides[key] = validated;
  }

  return overrides;
}

export function cloneWallpaperItemSettings(
  settings: WallpaperItemSettings,
): WallpaperItemSettings {
  return {
    ...settings,
    properties: { ...settings.properties },
  };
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

  const properties = sanitizeRawPropertiesMap(input['properties']);
  if (properties !== undefined) {
    patch.properties = properties;
  }

  return patch;
}

export function mergeWallpaperItemSettings(
  rawPatch: unknown,
  base: WallpaperItemSettings = DEFAULT_WALLPAPER_ITEM_SETTINGS,
  customProperties?: readonly WallpaperProperty[],
): WallpaperItemSettings {
  const sanitizedPatch = sanitizeWallpaperItemSettingsPatch(rawPatch);

  let properties: Readonly<Record<string, WallpaperPropertyValue>>;
  if (!customProperties) {
    properties = {
      ...base.properties,
      ...sanitizedPatch.properties,
    };
  } else {
    const propertiesByKey = new Map(customProperties.map((property) => [property.key, property]));
    // Start with valid non-default overrides from base so stale keys are dropped before applying the patch.
    const nextProperties: Record<string, WallpaperPropertyValue> = {
      ...sanitizeCustomProperties(base.properties, customProperties),
    };

    if (sanitizedPatch.properties) {
      for (const [key, rawValue] of Object.entries(sanitizedPatch.properties)) {
        const property = propertiesByKey.get(key);
        if (!property) {
          continue;
        }

        const validated = validateCustomPropertyValue(property, rawValue);
        if (validated === null) {
          // Ignore invalid incoming values so valid existing overrides stay intact.
          continue;
        }

        if (validated === property.defaultValue) {
          delete nextProperties[key];
        } else {
          nextProperties[key] = validated;
        }
      }
    }

    properties = nextProperties;
  }

  return {
    darkness: sanitizedPatch.darkness ?? base.darkness,
    blurPx: sanitizedPatch.blurPx ?? base.blurPx,
    muted: sanitizedPatch.muted ?? base.muted,
    volume: sanitizedPatch.volume ?? base.volume,
    properties,
  };
}

function arePropertiesEqual(
  left: Readonly<Record<string, WallpaperPropertyValue>>,
  right: Readonly<Record<string, WallpaperPropertyValue>>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }

  return leftKeys.every((key) => right[key] === left[key]);
}

export function isWallpaperItemSettingsEqual(
  left: WallpaperItemSettings,
  right: WallpaperItemSettings,
): boolean {
  return (
    left.darkness === right.darkness &&
    left.blurPx === right.blurPx &&
    left.muted === right.muted &&
    left.volume === right.volume &&
    arePropertiesEqual(left.properties, right.properties)
  );
}
