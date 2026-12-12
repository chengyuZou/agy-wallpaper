import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { mergeWallpaperSettings } from './sanitize.js';
import { DEFAULT_WALLPAPER_SETTINGS } from './types.js';
import type { WallpaperSettings } from './types.js';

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
    await writeFile(tempPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
    await rename(tempPath, resolvedFilePath);
  }

  async function load(): Promise<WallpaperSettings> {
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

  function update(rawPatch: unknown): Promise<WallpaperSettings> {
    return enqueueWrite(async () => {
      const current = await load();
      const next = mergeWallpaperSettings(rawPatch, current);
      await saveAtomically(next);
      return next;
    });
  }

  function reset(): Promise<WallpaperSettings> {
    return enqueueWrite(async () => {
      const defaults: WallpaperSettings = { ...DEFAULT_WALLPAPER_SETTINGS };
      await saveAtomically(defaults);
      return defaults;
    });
  }

  return {
    load,
    update,
    reset,
  };
}
