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

export interface WallpaperCollectionOptions {
  readonly localWallpapersDir: string;
  // Optional override for tests or custom setups; when omitted, Steam is discovered automatically.
  readonly resolveSteamLibraryPaths?: () => Promise<string[]>;
}

export interface WallpaperCollection {
  listWallpapers(): Promise<WallpaperItem[]>;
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

  async function listSteamWallpapers(): Promise<SteamWallpaperItem[]> {
    const libraryPaths = await resolveSteamLibraryPaths();
    if (libraryPaths.length === 0) {
      return [];
    }

    return scanSteamWorkshopWallpapers(libraryPaths);
  }

  // Returns local wallpapers first and Steam Workshop wallpapers second, each sorted by title.
  async function listWallpapers(): Promise<WallpaperItem[]> {
    const [localWallpapers, steamWallpapers] = await Promise.all([
      scanLocalWallpapers(localWallpapersDir),
      listSteamWallpapers(),
    ]);

    return [...localWallpapers, ...steamWallpapers];
  }

  async function findWallpaperById(id: string): Promise<WallpaperItem | null> {
    if (id.startsWith('local:')) {
      const localWallpapers = await scanLocalWallpapers(localWallpapersDir);
      return localWallpapers.find((item) => item.id === id) ?? null;
    }

    if (id.startsWith('steam:')) {
      const steamWallpapers = await listSteamWallpapers();
      return steamWallpapers.find((item) => item.id === id) ?? null;
    }

    return null;
  }

  async function importLocalWallpaper(
    sourceFilePath: string,
    title?: string,
  ): Promise<ImportedLocalWallpaper> {
    return copyLocalWallpaper(localWallpapersDir, sourceFilePath, title);
  }

  async function importLocalWallpaperFolder(sourceDirPath: string): Promise<BatchImportResult> {
    return copyLocalWallpaperFolder(localWallpapersDir, sourceDirPath);
  }

  async function importLocalWallpapers(
    sourcePaths: readonly string[],
  ): Promise<BatchImportResult> {
    return copyLocalWallpapers(localWallpapersDir, sourcePaths);
  }

  async function renameLocalWallpaper(id: string, newTitle: string): Promise<WallpaperItem> {
    if (!id.startsWith('local:')) {
      throw new Error(`Cannot rename read-only wallpaper: ${id}`);
    }

    return updateLocalWallpaperTitle(localWallpapersDir, id, newTitle);
  }

  async function deleteLocalWallpaper(id: string): Promise<boolean> {
    if (!id.startsWith('local:')) {
      throw new Error(`Cannot delete read-only wallpaper: ${id}`);
    }

    return removeLocalWallpaper(localWallpapersDir, id);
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
