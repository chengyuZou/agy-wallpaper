import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { readProjectDir } from '../read-project-dir.js';
import type { WallpaperItem, WallpaperMediaType } from '../types.js';

export const LOCAL_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
export const LOCAL_VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.m4v', '.mov']);

export const LOCAL_ALLOWED_MEDIA_TYPES: ReadonlySet<WallpaperMediaType> = new Set([
  'image',
  'video',
  'web',
]);

function getErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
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

// Scans project.json subdirectories as well as loose image/video files placed directly in localDir.
export async function scanLocalWallpapers(localDir: string): Promise<WallpaperItem[]> {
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

  const wallpapers: WallpaperItem[] = [];

  for (const entry of dirEntries) {
    if (entry.isDirectory()) {
      const itemDir = path.join(resolvedLocalDir, entry.name);
      const item = await readProjectDir({
        source: 'local',
        itemId: entry.name,
        itemDir,
        allowedTypes: LOCAL_ALLOWED_MEDIA_TYPES,
      });

      if (item) {
        wallpapers.push(item);
      }
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    const mediaType = detectLocalFileMediaType(entry.name);
    if (!mediaType) {
      continue;
    }

    const filePath = path.join(resolvedLocalDir, entry.name);
    const title = path.parse(entry.name).name;
    const id = `local:${entry.name}`;

    if (mediaType === 'image') {
      wallpapers.push({
        id,
        source: 'local',
        mediaType: 'image',
        title,
        fileName: entry.name,
        filePath,
      });
    } else {
      wallpapers.push({
        id,
        source: 'local',
        mediaType: 'video',
        title,
        fileName: entry.name,
        filePath,
        previewImagePath: null,
      });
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
