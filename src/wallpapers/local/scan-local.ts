import { readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_SCAN_CONCURRENCY,
  getErrorCode,
  mapWithConcurrency,
} from '../../platform/fs-helpers.js';
import { readProjectDir } from '../project/read-project-dir.js';
import type { ScannedWallpaperItem, WallpaperMediaType } from '../types.js';
import {
  LOCAL_IMAGE_EXTENSION_LIST,
  LOCAL_IMAGE_EXTENSIONS,
  LOCAL_MEDIA_EXTENSION_LIST,
  LOCAL_VIDEO_EXTENSION_LIST,
  LOCAL_VIDEO_EXTENSIONS,
} from './media-extensions.js';

export {
  LOCAL_IMAGE_EXTENSION_LIST,
  LOCAL_IMAGE_EXTENSIONS,
  LOCAL_MEDIA_EXTENSION_LIST,
  LOCAL_VIDEO_EXTENSION_LIST,
  LOCAL_VIDEO_EXTENSIONS,
};

export const LOCAL_ALLOWED_MEDIA_TYPES: ReadonlySet<WallpaperMediaType> = new Set([
  'image',
  'video',
  'web',
  'scene',
]);

export function resolveLocalWallpapersDir(dataDir: string): string {
  return path.join(dataDir, 'wallpapers');
}

export function detectLocalFileMediaType(filePath: string): 'image' | 'video' | null {
  const extension = path.extname(filePath).toLowerCase();
  if (LOCAL_IMAGE_EXTENSIONS.has(extension)) {
    return 'image';
  }

  if (LOCAL_VIDEO_EXTENSIONS.has(extension)) {
    return 'video';
  }

  return null;
}

// Scans project.json subdirectories inside localDir.
export async function scanLocalWallpapers(localDir: string): Promise<ScannedWallpaperItem[]> {
  const resolvedLocalDir = path.resolve(localDir);

  let dirEntries;
  try {
    dirEntries = await readdir(resolvedLocalDir, { withFileTypes: true });
  } catch (error) {
    const code = getErrorCode(error);
    // First run before any local wallpaper is imported will not have localDir yet.
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      console.warn(`[agy-wallpaper] Failed to scan local wallpaper dir "${resolvedLocalDir}":`, error);
    }
    return [];
  }

  const projectDirs = dirEntries.filter((entry) => entry.isDirectory());
  const scannedItems = await mapWithConcurrency(
    projectDirs,
    DEFAULT_SCAN_CONCURRENCY,
    (entry) =>
      readProjectDir({
        source: 'local',
        itemId: entry.name,
        itemDir: path.join(resolvedLocalDir, entry.name),
        allowedTypes: LOCAL_ALLOWED_MEDIA_TYPES,
      }),
  );

  const wallpapers = scannedItems.filter(
    (item): item is ScannedWallpaperItem => item !== null,
  );

  wallpapers.sort((left, right) => {
    const titleOrder = left.title.localeCompare(right.title);
    if (titleOrder !== 0) {
      return titleOrder;
    }

    return left.id.localeCompare(right.id);
  });

  return wallpapers;
}
