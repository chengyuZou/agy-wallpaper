import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getErrorCode, writeJsonAtomically } from '../platform/fs-helpers.js';
import { mergeGlobalSettings } from './sanitize.js';
import { DEFAULT_GLOBAL_SETTINGS } from './types.js';
import type { GlobalSettings } from './types.js';

function isGlobalSettingsEqual(left: GlobalSettings, right: GlobalSettings): boolean {
  return (
    left.enabled === right.enabled &&
    left.activeWallpaperId === right.activeWallpaperId &&
    left.panelOverlay === right.panelOverlay &&
    left.cdpPort === right.cdpPort
  );
}

export interface SettingsStore {
  load(): Promise<GlobalSettings>;
  update(rawPatch: unknown): Promise<GlobalSettings>;
  reset(): Promise<GlobalSettings>;
}

export function resolveSettingsFilePath(dataDir: string): string {
  return path.join(dataDir, 'settings.json');
}

export function createSettingsStore(settingsFilePath: string): SettingsStore {
  const resolvedFilePath = path.resolve(settingsFilePath);

  let cachedSettings: GlobalSettings | null = null;
  let pendingLoadPromise: Promise<GlobalSettings> | null = null;

  // Serialize read-modify-write disk updates so concurrent PATCH requests never clobber each other.
  let writeQueue: Promise<void> = Promise.resolve();

  function enqueueWrite<T>(operation: () => Promise<T>): Promise<T> {
    const task = writeQueue.then(operation);
    writeQueue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }

  async function readSettingsFromDisk(): Promise<GlobalSettings> {
    let rawText: string;
    try {
      rawText = await readFile(resolvedFilePath, 'utf8');
    } catch (error) {
      const code = getErrorCode(error);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        console.warn(`[agy-wallpaper] Failed to read settings "${resolvedFilePath}":`, error);
      }

      return { ...DEFAULT_GLOBAL_SETTINGS };
    }

    try {
      const parsed: unknown = JSON.parse(rawText);
      return mergeGlobalSettings(parsed, DEFAULT_GLOBAL_SETTINGS);
    } catch (error) {
      console.warn(
        `[agy-wallpaper] Failed to parse settings "${resolvedFilePath}"; using defaults:`,
        error,
      );
      return { ...DEFAULT_GLOBAL_SETTINGS };
    }
  }

  async function load(): Promise<GlobalSettings> {
    if (cachedSettings) {
      return { ...cachedSettings };
    }

    if (!pendingLoadPromise) {
      const loadPromise = readSettingsFromDisk()
        .then((settings) => {
          cachedSettings = settings;
          return settings;
        })
        .finally(() => {
          if (pendingLoadPromise === loadPromise) {
            pendingLoadPromise = null;
          }
        });
      pendingLoadPromise = loadPromise;
    }

    return { ...(await pendingLoadPromise) };
  }

  function update(rawPatch: unknown): Promise<GlobalSettings> {
    return enqueueWrite(async () => {
      const current = await load();
      const next = mergeGlobalSettings(rawPatch, current);
      if (!isGlobalSettingsEqual(current, next)) {
        await writeJsonAtomically(resolvedFilePath, next);
        cachedSettings = next;
      }
      return { ...next };
    });
  }

  function reset(): Promise<GlobalSettings> {
    return enqueueWrite(async () => {
      const defaults: GlobalSettings = { ...DEFAULT_GLOBAL_SETTINGS };
      await writeJsonAtomically(resolvedFilePath, defaults);
      cachedSettings = defaults;
      return { ...defaults };
    });
  }

  return {
    load,
    update,
    reset,
  };
}
