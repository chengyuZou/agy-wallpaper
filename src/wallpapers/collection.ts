import {
  deleteLocalWallpaper as removeLocalWallpaper,
  importLocalWallpaper as copyLocalWallpaper,
  importLocalWallpaperFolder as copyLocalWallpaperFolder,
  importLocalWallpapers as copyLocalWallpapers,
  renameLocalWallpaper as updateLocalWallpaperTitle,
} from './local/manage-local.js';
import type { BatchImportResult, ImportedLocalWallpaper } from './local/manage-local.js';
import { scanLocalWallpapers } from './local/scan-local.js';
import { findSteamInstallPath } from './steam/find-steam-install-path.js';
import { readSteamLibraryFolders } from './steam/parse-library-folders.js';
import { scanSteamWorkshopWallpapers } from './steam/scan-workshop.js';
import type { SteamWallpaperItem } from './steam/scan-workshop.js';
import type { WallpaperItem } from './types.js';

export interface ListWallpapersOptions {
  readonly forceRefresh?: boolean;
}

export interface WallpaperCollectionOptions {
  readonly localWallpapersDir: string;
  // Optional override for tests or custom setups; when omitted, Steam is discovered automatically.
  readonly resolveSteamLibraryPaths?: () => Promise<string[]>;
}

export interface WallpaperCollection {
  listWallpapers(options?: ListWallpapersOptions): Promise<WallpaperItem[]>;
  findWallpaperById(id: string): Promise<WallpaperItem | null>;
  importLocalWallpaper(sourceFilePath: string, title?: string): Promise<ImportedLocalWallpaper>;
  importLocalWallpaperFolder(sourceDirPath: string): Promise<BatchImportResult>;
  importLocalWallpapers(sourcePaths: readonly string[]): Promise<BatchImportResult>;
  renameLocalWallpaper(id: string, newTitle: string): Promise<WallpaperItem>;
  deleteLocalWallpaper(id: string): Promise<boolean>;
}

async function defaultResolveSteamLibraryPaths(): Promise<string[]> {
  const steamInstallPath = await findSteamInstallPath();
  if (!steamInstallPath) {
    return [];
  }

  return readSteamLibraryFolders(steamInstallPath);
}

export function createWallpaperCollection(
  options: WallpaperCollectionOptions,
): WallpaperCollection {
  const { localWallpapersDir } = options;
  const resolveSteamLibraryPaths =
    options.resolveSteamLibraryPaths ?? defaultResolveSteamLibraryPaths;

  let cachedSteamLibraryPaths: string[] | null = null;
  let cachedWallpapersById: Map<string, WallpaperItem> | null = null;
  let pendingListPromise: Promise<WallpaperItem[]> | null = null;

  async function getSteamLibraryPaths(): Promise<string[]> {
    if (cachedSteamLibraryPaths) {
      return cachedSteamLibraryPaths;
    }

    const resolvedPaths = await resolveSteamLibraryPaths();
    cachedSteamLibraryPaths = resolvedPaths;
    return resolvedPaths;
  }

  async function listSteamWallpapers(): Promise<SteamWallpaperItem[]> {
    const libraryPaths = await getSteamLibraryPaths();
    if (libraryPaths.length === 0) {
      return [];
    }

    return scanSteamWorkshopWallpapers(libraryPaths);
  }

  async function scanAllWallpapers(): Promise<WallpaperItem[]> {
    const [localWallpapers, steamWallpapers] = await Promise.all([
      scanLocalWallpapers(localWallpapersDir),
      listSteamWallpapers(),
    ]);

    const allWallpapers = [...localWallpapers, ...steamWallpapers];

    cachedWallpapersById = new Map(allWallpapers.map((item) => [item.id, item]));
    return allWallpapers;
  }

  async function listWallpapers(options?: ListWallpapersOptions): Promise<WallpaperItem[]> {
    const forceRefresh = options?.forceRefresh ?? false;

    if (!forceRefresh && cachedWallpapersById) {
      return Array.from(cachedWallpapersById.values());
    }

    if (pendingListPromise) {
      return pendingListPromise;
    }

    const scanPromise = scanAllWallpapers()
      .then((wallpapers) => {
        return wallpapers;
      })
      .finally(() => {
        if (pendingListPromise === scanPromise) {
          pendingListPromise = null;
        }
      });

    pendingListPromise = scanPromise;
    return scanPromise;
  }

  async function findWallpaperById(id: string): Promise<WallpaperItem | null> {
    if (!id.startsWith('local:') && !id.startsWith('steam:')) {
      return null;
    }

    const wallpapers = await listWallpapers();
    return wallpapers.find((item) => item.id === id) ?? null;
  }

  async function upsertCachedLocalWallpapers(updatedItems: readonly WallpaperItem[]): Promise<void> {
    if (updatedItems.length === 0) {
      return;
    }

    if (pendingListPromise !== null) {
      await pendingListPromise;
    }

    if (!cachedWallpapersById) {
      return;
    }

    for (const item of updatedItems) {
      if (item.id.startsWith('local:')) {
        cachedWallpapersById.set(item.id, item);
      }
    }
  }

  async function importLocalWallpaper(
    sourceFilePath: string,
    title?: string,
  ): Promise<ImportedLocalWallpaper> {
    const imported = await copyLocalWallpaper(localWallpapersDir, sourceFilePath, title);
    await upsertCachedLocalWallpapers([imported]);
    return imported;
  }

  async function importLocalWallpaperFolder(sourceDirPath: string): Promise<BatchImportResult> {
    const result = await copyLocalWallpaperFolder(localWallpapersDir, sourceDirPath);
    await upsertCachedLocalWallpapers(result.imported);
    return result;
  }

  async function importLocalWallpapers(
    sourcePaths: readonly string[],
  ): Promise<BatchImportResult> {
    const result = await copyLocalWallpapers(localWallpapersDir, sourcePaths);
    await upsertCachedLocalWallpapers(result.imported);
    return result;
  }

  async function renameLocalWallpaper(id: string, newTitle: string): Promise<WallpaperItem> {
    if (!id.startsWith('local:')) {
      throw new Error(`Cannot rename read-only wallpaper: ${id}`);
    }

    const updated = await updateLocalWallpaperTitle(localWallpapersDir, id, newTitle);
    await upsertCachedLocalWallpapers([updated]);
    return updated;
  }

  async function deleteLocalWallpaper(id: string): Promise<boolean> {
    if (!id.startsWith('local:')) {
      throw new Error(`Cannot delete read-only wallpaper: ${id}`);
    }

    const deleted = await removeLocalWallpaper(localWallpapersDir, id);
    if (deleted) {
      if (pendingListPromise !== null) {
        await pendingListPromise;
      }
      cachedWallpapersById?.delete(id);
    }
    return deleted;
  }

  return {
    listWallpapers,
    findWallpaperById,
    importLocalWallpaper,
    importLocalWallpaperFolder,
    importLocalWallpapers,
    renameLocalWallpaper,
    deleteLocalWallpaper,
  };
}
