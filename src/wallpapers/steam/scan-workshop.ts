import { readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_SCAN_CONCURRENCY,
  getErrorCode,
  mapWithConcurrency,
} from '../../platform/fs-helpers.js';
import { readProjectDir } from '../project/read-project-dir.js';
import type {
  ScannedSceneWallpaper,
  ScannedVideoWallpaper,
  ScannedWallpaperItem,
  ScannedWebWallpaper,
  WallpaperMediaType,
} from '../types.js';

export const WALLPAPER_ENGINE_APP_ID = '431960';

export type SteamWallpaperItem =
  | ScannedVideoWallpaper
  | ScannedWebWallpaper
  | ScannedSceneWallpaper;

const STEAM_ALLOWED_MEDIA_TYPES: ReadonlySet<WallpaperMediaType> = new Set([
  'video',
  'web',
  'scene',
]);

function isSteamWallpaperItem(
  item: ScannedWallpaperItem | null,
): item is SteamWallpaperItem {
  return (
    item !== null &&
    (item.mediaType === 'video' || item.mediaType === 'web' || item.mediaType === 'scene')
  );
}

export async function scanSteamWorkshopWallpapers(
  steamLibraryPaths: readonly string[],
): Promise<SteamWallpaperItem[]> {
  const wallpapers: SteamWallpaperItem[] = [];
  const seenWorkshopIds = new Set<string>();

  for (const libraryPath of steamLibraryPaths) {
    const workshopDir = path.join(
      libraryPath,
      'steamapps',
      'workshop',
      'content',
      WALLPAPER_ENGINE_APP_ID,
    );

    let entries;
    try {
      entries = await readdir(workshopDir, { withFileTypes: true });
    } catch (error) {
      const code = getErrorCode(error);
      // Extra Steam libraries often do not contain Wallpaper Engine workshop items.
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        console.warn(`[agy-wallpaper] Failed to scan Steam workshop dir "${workshopDir}":`, error);
      }
      continue;
    }

    const pendingDirs = entries.filter(
      (entry) => entry.isDirectory() && !seenWorkshopIds.has(entry.name),
    );

    const scannedItems = await mapWithConcurrency(
      pendingDirs,
      DEFAULT_SCAN_CONCURRENCY,
      async (entry) => ({
        workshopId: entry.name,
        wallpaper: await readProjectDir({
          source: 'steam',
          itemId: entry.name,
          itemDir: path.join(workshopDir, entry.name),
          allowedTypes: STEAM_ALLOWED_MEDIA_TYPES,
        }),
      }),
    );

    for (const { workshopId, wallpaper } of scannedItems) {
      if (!isSteamWallpaperItem(wallpaper)) {
        continue;
      }

      // Deduplicate workshop IDs left behind across multiple Steam drives.
      seenWorkshopIds.add(workshopId);
      wallpapers.push(wallpaper);
    }
  }

  wallpapers.sort((left, right) => {
    const titleOrder = left.title.localeCompare(right.title);
    if (titleOrder !== 0) {
      return titleOrder;
    }

    return left.id.localeCompare(right.id);
  });

  return wallpapers;
}
