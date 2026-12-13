import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { mergeWallpaperSettings } from './sanitize.js';
import { DEFAULT_WALLPAPER_SETTINGS } from './types.js';
import type { WallpaperSettings } from './types.js';

const RENAME_MAX_RETRIES = 2;
const RENAME_RETRY_DELAY_MS = 100;
const TRANSIENT_LOCK_ERROR_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSettingsEqual(left: WallpaperSettings, right: WallpaperSettings): boolean {
  return (
    left.enabled === right.enabled &&
    left.activeWallpaperId === right.activeWallpaperId &&
    left.darkness === right.darkness &&
    left.panelOverlay === right.panelOverlay &&
    left.blurPx === right.blurPx &&
    left.muted === right.muted &&
    left.volume === right.volume &&
    left.cdpPort === right.cdpPort
  );
}

export interface SettingsStore {
  load(): Promise<WallpaperSettings>;
  update(rawPatch: unknown): Promise<WallpaperSettings>;
  reset(): Promise<WallpaperSettings>;
}

function getErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
}

export function createSettingsStore(settingsFilePath: string): SettingsStore {
  const resolvedFilePath = path.resolve(settingsFilePath);

  let cachedSettings: WallpaperSettings | null = null;
  let pendingLoadPromise: Promise<WallpaperSettings> | null = null;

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

  async function saveAtomically(settings: WallpaperSettings): Promise<void> {
    await mkdir(path.dirname(resolvedFilePath), { recursive: true });
    const tempPath = `${resolvedFilePath}.${randomBytes(4).toString('hex')}.tmp`;

    try {
      await writeFile(tempPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');

      for (let attempt = 0; attempt <= RENAME_MAX_RETRIES; attempt++) {
        try {
          await rename(tempPath, resolvedFilePath);
          return;
        } catch (error) {
          const code = getErrorCode(error);
          if (code && TRANSIENT_LOCK_ERROR_CODES.has(code) && attempt < RENAME_MAX_RETRIES) {
            await delay(RENAME_RETRY_DELAY_MS);
            continue;
          }
          throw error;
        }
      }
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function readSettingsFromDisk(): Promise<WallpaperSettings> {
    let rawText: string;
    try {
      rawText = await readFile(resolvedFilePath, 'utf8');
    } catch (error) {
      const code = getErrorCode(error);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        console.warn(`[agy-wallpaper] Failed to read settings "${resolvedFilePath}":`, error);
      }

      return { ...DEFAULT_WALLPAPER_SETTINGS };
    }

    try {
      const parsed: unknown = JSON.parse(rawText);
      return mergeWallpaperSettings(parsed, DEFAULT_WALLPAPER_SETTINGS);
    } catch (error) {
      console.warn(
        `[agy-wallpaper] Failed to parse settings "${resolvedFilePath}"; using defaults:`,
        error,
      );
      return { ...DEFAULT_WALLPAPER_SETTINGS };
    }
  }

  async function load(): Promise<WallpaperSettings> {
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

  function update(rawPatch: unknown): Promise<WallpaperSettings> {
    return enqueueWrite(async () => {
      const current = await load();
      const next = mergeWallpaperSettings(rawPatch, current);
      if (!isSettingsEqual(current, next)) {
        await saveAtomically(next);
        cachedSettings = next;
      }
      return { ...next };
    });
  }

  function reset(): Promise<WallpaperSettings> {
    return enqueueWrite(async () => {
      const defaults: WallpaperSettings = { ...DEFAULT_WALLPAPER_SETTINGS };
      await saveAtomically(defaults);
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
