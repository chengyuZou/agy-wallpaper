import type { Readable } from 'node:stream';
import {
  deleteLocalWallpaper as removeLocalWallpaper,
  importLocalWallpaper as copyLocalWallpaper,
  importLocalWallpaperFolder as copyLocalWallpaperFolder,
  importLocalWallpapers as copyLocalWallpapers,
  importLocalWallpaperStream as writeLocalWallpaperStream,
  renameLocalWallpaper as updateLocalWallpaperTitle,
  saveLocalWallpaperPreview as writeLocalWallpaperPreview,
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
  importLocalWallpaperStream(
    fileName: string,
    sourceStream: Readable,
    title?: string,
  ): Promise<ImportedLocalWallpaper>;
  importLocalWallpaperFolder(sourceDirPath: string): Promise<BatchImportResult>;
  importLocalWallpapers(sourcePaths: readonly string[]): Promise<BatchImportResult>;
  renameLocalWallpaper(id: string, newTitle: string): Promise<WallpaperItem>;
  saveLocalWallpaperPreview(
    id: string,
    previewBytes: Uint8Array,
    extension?: '.jpg' | '.webp' | '.png',
  ): Promise<WallpaperItem>;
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
  // Tracks the active full scan so concurrent callers share one scan; tracks whether it was a forced refresh.
  let pendingListPromise: Promise<WallpaperItem[]> | null = null;
  let pendingIsForceRefresh = false;

  async function getSteamLibraryPaths(forceRefresh: boolean): Promise<string[]> {
    if (!forceRefresh && cachedSteamLibraryPaths) {
      return cachedSteamLibraryPaths;
    }

    const resolvedPaths = await resolveSteamLibraryPaths();
    // Only cache non-empty results so a missing Steam install can be retried later.
    cachedSteamLibraryPaths = resolvedPaths.length > 0 ? resolvedPaths : null;
    return resolvedPaths;
  }

  async function listSteamWallpapers(forceRefresh: boolean): Promise<SteamWallpaperItem[]> {
    const libraryPaths = await getSteamLibraryPaths(forceRefresh);
    if (libraryPaths.length === 0) {
      return [];
    }

    return scanSteamWorkshopWallpapers(libraryPaths);
  }

  async function scanAllWallpapers(forceRefresh: boolean): Promise<WallpaperItem[]> {
    const [localWallpapers, steamWallpapers] = await Promise.all([
      scanLocalWallpapers(localWallpapersDir),
      listSteamWallpapers(forceRefresh),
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
      if (!forceRefresh || pendingIsForceRefresh) {
        return pendingListPromise;
      }

      // A non-refresh scan is already running; wait for it to finish before starting the forced rescan.
      await pendingListPromise.catch(() => undefined);
      if (pendingListPromise && pendingIsForceRefresh) {
        return pendingListPromise;
      }
    }

    pendingIsForceRefresh = forceRefresh;
    const scanPromise = scanAllWallpapers(forceRefresh).finally(() => {
      if (pendingListPromise === scanPromise) {
        pendingListPromise = null;
        pendingIsForceRefresh = false;
      }
    });

    pendingListPromise = scanPromise;
    return scanPromise;
  }

  async function findWallpaperById(id: string): Promise<WallpaperItem | null> {
    if (!id.startsWith('local:') && !id.startsWith('steam:')) {
      return null;
    }

    if (!cachedWallpapersById) {
      await listWallpapers();
    }

    return cachedWallpapersById?.get(id) ?? null;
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

  async function importLocalWallpaperStream(
    fileName: string,
    sourceStream: Readable,
    title?: string,
  ): Promise<ImportedLocalWallpaper> {
    const imported = await writeLocalWallpaperStream(
      localWallpapersDir,
      fileName,
      sourceStream,
      title,
    );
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

  async function saveLocalWallpaperPreview(
    id: string,
    previewBytes: Uint8Array,
    extension: '.jpg' | '.webp' | '.png' = '.jpg',
  ): Promise<WallpaperItem> {
    if (!id.startsWith('local:')) {
      throw new Error(`Cannot modify preview of read-only wallpaper: ${id}`);
    }

    const updated = await writeLocalWallpaperPreview(
      localWallpapersDir,
      id,
      previewBytes,
      extension,
    );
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
    importLocalWallpaperStream,
    importLocalWallpaperFolder,
    importLocalWallpapers,
    renameLocalWallpaper,
    saveLocalWallpaperPreview,
    deleteLocalWallpaper,
  };
}
