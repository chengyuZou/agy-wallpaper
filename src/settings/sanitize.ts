import {
  DEFAULT_GLOBAL_SETTINGS,
  GLOBAL_SETTINGS_LIMITS,
} from './types.js';
import type { GlobalSettings, GlobalSettingsPatch } from './types.js';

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

// Extracts only valid global setting fields from untrusted JSON or API input and clamps numeric bounds.
export function sanitizeGlobalSettingsPatch(raw: unknown): GlobalSettingsPatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const input = raw as Record<string, unknown>;
  const patch: { -readonly [K in keyof GlobalSettings]?: GlobalSettings[K] } = {};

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

  const panelOverlay = readClampedNumber(
    input,
    'panelOverlay',
    GLOBAL_SETTINGS_LIMITS.panelOverlay,
  );
  if (panelOverlay !== undefined) {
    patch.panelOverlay = panelOverlay;
  }

  const rawPort = input['cdpPort'];
  if (
    typeof rawPort === 'number' &&
    Number.isInteger(rawPort) &&
    rawPort >= GLOBAL_SETTINGS_LIMITS.cdpPort.min &&
    rawPort <= GLOBAL_SETTINGS_LIMITS.cdpPort.max
  ) {
    patch.cdpPort = rawPort;
  }

  return patch;
}

export function mergeGlobalSettings(
  rawPatch: unknown,
  base: GlobalSettings = DEFAULT_GLOBAL_SETTINGS,
): GlobalSettings {
  const sanitizedPatch = sanitizeGlobalSettingsPatch(rawPatch);

  return {
    ...base,
    ...sanitizedPatch,
  };
}
