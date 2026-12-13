import { readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_SCAN_CONCURRENCY,
  getErrorCode,
  mapWithConcurrency,
  resolveSafeChildPath,
  writeJsonAtomically,
} from '../../platform/fs-helpers.js';
import {
  cloneWallpaperItemSettings,
  isWallpaperItemSettingsEqual,
  mergeWallpaperItemSettings,
} from './sanitize.js';
import type { WallpaperProperty } from '../types.js';
import { DEFAULT_WALLPAPER_ITEM_SETTINGS } from './types.js';
import type { WallpaperItemSettings } from './types.js';

const SETTINGS_FILE_SUFFIX = '.json';

function resolveSettingsFilePathForId(settingsDir: string, wallpaperId: string): string {
  const encodedFileName = `${encodeURIComponent(wallpaperId)}${SETTINGS_FILE_SUFFIX}`;
  const resolved = resolveSafeChildPath(settingsDir, encodedFileName);
  if (!resolved) {
    throw new Error(`Invalid wallpaper ID for settings storage: "${wallpaperId}".`);
  }
  return resolved;
}

function decodeWallpaperIdFromFileName(fileName: string): string | null {
  if (!fileName.endsWith(SETTINGS_FILE_SUFFIX)) {
    return null;
  }

  const encoded = fileName.slice(0, -SETTINGS_FILE_SUFFIX.length);
  if (!encoded) {
    return null;
  }

  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

export interface WallpaperItemSettingsStore {
  loadAll(): Promise<ReadonlyMap<string, WallpaperItemSettings>>;
  getForWallpaper(wallpaperId: string): Promise<WallpaperItemSettings>;
  updateForWallpaper(
    wallpaperId: string,
    rawPatch: unknown,
    customProperties?: readonly WallpaperProperty[],
  ): Promise<WallpaperItemSettings>;
  resetForWallpaper(wallpaperId: string): Promise<WallpaperItemSettings>;
  deleteForWallpaper(wallpaperId: string): Promise<void>;
}

function serializeSettingsForDisk(settings: WallpaperItemSettings): object {
  if (Object.keys(settings.properties).length === 0) {
    return {
      darkness: settings.darkness,
      blurPx: settings.blurPx,
      muted: settings.muted,
      volume: settings.volume,
    };
  }

  return settings;
}

export function resolveWallpaperSettingsDir(dataDir: string): string {
  return path.join(dataDir, 'wallpaper-settings');
}

// Stores per-wallpaper overrides as lazy per-ID JSON files (<dir>/<encodedId>.json).
// Only customized wallpapers create files on disk, and writes are serialized per wallpaper ID.
export function createWallpaperItemSettingsStore(
  settingsDir: string,
): WallpaperItemSettingsStore {
  const resolvedDir = path.resolve(settingsDir);

  let cachedOverrides: Map<string, WallpaperItemSettings> | null = null;
  let pendingLoadPromise: Promise<Map<string, WallpaperItemSettings>> | null = null;
  // Per-wallpaper write queues so edits to different wallpapers run concurrently without blocking each other.
  const writeQueuesByWallpaperId = new Map<string, Promise<void>>();

  function enqueueWriteForWallpaper<T>(
    wallpaperId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const previous = writeQueuesByWallpaperId.get(wallpaperId) ?? Promise.resolve();
    const task = previous.then(operation);
    const tail = task.then(
      () => undefined,
      () => undefined,
    );
    writeQueuesByWallpaperId.set(wallpaperId, tail);
    void tail.finally(() => {
      if (writeQueuesByWallpaperId.get(wallpaperId) === tail) {
        writeQueuesByWallpaperId.delete(wallpaperId);
      }
    });
    return task;
  }

  async function readAllOverridesFromDisk(): Promise<Map<string, WallpaperItemSettings>> {
    let entries;
    try {
      entries = await readdir(resolvedDir, { withFileTypes: true });
    } catch (error) {
      const code = getErrorCode(error);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        console.warn(
          `[agy-wallpaper] Failed to scan wallpaper settings dir "${resolvedDir}":`,
          error,
        );
      }
      return new Map();
    }

    const jsonFiles = entries.filter(
      (entry) => entry.isFile() && entry.name.endsWith(SETTINGS_FILE_SUFFIX),
    );

    const parsedEntries = await mapWithConcurrency(
      jsonFiles,
      DEFAULT_SCAN_CONCURRENCY,
      async (entry): Promise<readonly [string, WallpaperItemSettings] | null> => {
        const wallpaperId = decodeWallpaperIdFromFileName(entry.name);
        if (!wallpaperId) {
          return null;
        }

        const filePath = path.join(resolvedDir, entry.name);
        try {
          const rawText = await readFile(filePath, 'utf8');
          const parsed: unknown = JSON.parse(rawText);
          const merged = mergeWallpaperItemSettings(parsed, DEFAULT_WALLPAPER_ITEM_SETTINGS);
          if (isWallpaperItemSettingsEqual(merged, DEFAULT_WALLPAPER_ITEM_SETTINGS)) {
            return null;
          }
          return [wallpaperId, merged] as const;
        } catch (error) {
          console.warn(
            `[agy-wallpaper] Failed to load wallpaper settings "${filePath}"; ignoring:`,
            error,
          );
          return null;
        }
      },
    );

    const overrides = new Map<string, WallpaperItemSettings>();
    for (const item of parsedEntries) {
      if (item) {
        overrides.set(item[0], item[1]);
      }
    }
    return overrides;
  }

  async function ensureLoaded(): Promise<Map<string, WallpaperItemSettings>> {
    if (cachedOverrides) {
      return cachedOverrides;
    }

    if (!pendingLoadPromise) {
      const loadPromise = readAllOverridesFromDisk()
        .then((overrides) => {
          cachedOverrides = overrides;
          return overrides;
        })
        .finally(() => {
          if (pendingLoadPromise === loadPromise) {
            pendingLoadPromise = null;
          }
        });
      pendingLoadPromise = loadPromise;
    }

    return pendingLoadPromise;
  }

  async function loadAll(): Promise<ReadonlyMap<string, WallpaperItemSettings>> {
    const overrides = await ensureLoaded();
    return new Map(overrides);
  }

  async function getForWallpaper(wallpaperId: string): Promise<WallpaperItemSettings> {
    const overrides = await ensureLoaded();
    const existing = overrides.get(wallpaperId);
    return cloneWallpaperItemSettings(existing ?? DEFAULT_WALLPAPER_ITEM_SETTINGS);
  }

  function updateForWallpaper(
    wallpaperId: string,
    rawPatch: unknown,
    customProperties?: readonly WallpaperProperty[],
  ): Promise<WallpaperItemSettings> {
    return enqueueWriteForWallpaper(wallpaperId, async () => {
      const overrides = await ensureLoaded();
      const current = overrides.get(wallpaperId) ?? DEFAULT_WALLPAPER_ITEM_SETTINGS;
      const next = mergeWallpaperItemSettings(rawPatch, current, customProperties);

      if (isWallpaperItemSettingsEqual(current, next)) {
        return cloneWallpaperItemSettings(next);
      }

      const filePath = resolveSettingsFilePathForId(resolvedDir, wallpaperId);
      if (isWallpaperItemSettingsEqual(next, DEFAULT_WALLPAPER_ITEM_SETTINGS)) {
        await rm(filePath, { force: true });
        overrides.delete(wallpaperId);
      } else {
        await writeJsonAtomically(filePath, serializeSettingsForDisk(next));
        overrides.set(wallpaperId, next);
      }

      return cloneWallpaperItemSettings(next);
    });
  }

  function resetForWallpaper(wallpaperId: string): Promise<WallpaperItemSettings> {
    return enqueueWriteForWallpaper(wallpaperId, async () => {
      const overrides = await ensureLoaded();
      const filePath = resolveSettingsFilePathForId(resolvedDir, wallpaperId);
      await rm(filePath, { force: true });
      overrides.delete(wallpaperId);
      return cloneWallpaperItemSettings(DEFAULT_WALLPAPER_ITEM_SETTINGS);
    });
  }

  function deleteForWallpaper(wallpaperId: string): Promise<void> {
    return enqueueWriteForWallpaper(wallpaperId, async () => {
      const overrides = await ensureLoaded();
      const filePath = resolveSettingsFilePathForId(resolvedDir, wallpaperId);
      await rm(filePath, { force: true });
      overrides.delete(wallpaperId);
    });
  }

  return {
    loadAll,
    getForWallpaper,
    updateForWallpaper,
    resetForWallpaper,
    deleteForWallpaper,
  };
}
