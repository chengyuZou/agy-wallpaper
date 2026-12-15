import path from 'node:path';
import { resolveSafeChildPath } from '../platform/fs-helpers.js';
import type { WallpaperItem, WebWallpaper } from '../wallpapers/types.js';

export type WallpaperAssetRequest =
  // Main playable file rendered in the Antigravity background (image, video, or web HTML).
  | { readonly kind: 'main' }
  // Thumbnail image shown on wallpaper cards in the control panel (images reuse their main file).
  | { readonly kind: 'preview' }
  // Relative JS/CSS/image asset loaded by a "web" wallpaper's iframe; rejected for image/video wallpapers.
  | { readonly kind: 'web-file'; readonly relativePath: string };

// Builds the HTTP base href for a web wallpaper's HTML so relative ./assets resolve under /media/:id/files/.
export function buildWebWallpaperBaseHref(
  wallpaper: Pick<WebWallpaper, 'id' | 'htmlFile'>,
): string {
  const encodedId = encodeURIComponent(wallpaper.id);
  const normalizedHtmlFile = wallpaper.htmlFile.replace(/\\/g, '/').replace(/^\/+/, '');
  const htmlDir = path.posix.dirname(normalizedHtmlFile);
  if (!htmlDir || htmlDir === '.') {
    return `/media/${encodedId}/files/`;
  }

  const encodedDir = htmlDir
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.')
    .map((segment) => encodeURIComponent(segment))
    .join('/');

  return encodedDir ? `/media/${encodedId}/files/${encodedDir}/` : `/media/${encodedId}/files/`;
}

// Builds the HTTP path for a wallpaper's playable media asset, shared by API responses and CDP payloads.
export function buildWallpaperMediaPath(wallpaperId: string): string {
  return `/media/${encodeURIComponent(wallpaperId)}`;
}

// Builds the HTTP path for a wallpaper's thumbnail preview asset.
export function buildMediaPreviewPath(wallpaperId: string): string {
  return `/media/${encodeURIComponent(wallpaperId)}/preview`;
}

// Maps a wallpaper and logical asset request (main, preview, or web sub-file) to a verified disk path.
export function resolveWallpaperAsset(
  wallpaper: WallpaperItem,
  request: WallpaperAssetRequest,
): string | null {
  if (request.kind === 'main') {
    if (wallpaper.mediaType === 'web') {
      return resolveSafeChildPath(wallpaper.rootDir, wallpaper.htmlFile);
    }

    if (wallpaper.mediaType === 'scene') {
      // Scene files live inside .pkg archives and are served through SceneReader, not as loose disk files.
      return null;
    }

    return wallpaper.filePath;
  }

  if (request.kind === 'preview') {
    if (wallpaper.mediaType === 'image') {
      return wallpaper.previewImagePath ?? wallpaper.filePath;
    }

    return wallpaper.previewImagePath ?? null;
  }

  if (wallpaper.mediaType !== 'web') {
    return null;
  }

  return resolveSafeChildPath(wallpaper.rootDir, request.relativePath);
}
