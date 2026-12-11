import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { readProjectDir } from '../read-project-dir.js';
import type { VideoWallpaper, WallpaperMediaType, WebWallpaper } from '../types.js';

export const WALLPAPER_ENGINE_APP_ID = '431960';

export type SteamWallpaperItem = VideoWallpaper | WebWallpaper;

const STEAM_ALLOWED_MEDIA_TYPES: ReadonlySet<WallpaperMediaType> = new Set(['video', 'web']);

function getErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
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

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }

      const workshopId = entry.name;
      if (seenWorkshopIds.has(workshopId)) {
        // Deduplicate workshop IDs left behind across multiple Steam drives.
        continue;
      }

      const itemDir = path.join(workshopDir, workshopId);
      const wallpaper = await readProjectDir({
        source: 'steam',
        itemId: workshopId,
        itemDir,
        allowedTypes: STEAM_ALLOWED_MEDIA_TYPES,
      });

      if (!wallpaper || wallpaper.mediaType === 'image') {
        continue;
      }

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
