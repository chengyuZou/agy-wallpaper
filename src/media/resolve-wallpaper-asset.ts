import { resolveSafeChildPath } from '../platform/fs-helpers.js';
import type { WallpaperItem } from '../wallpapers/types.js';

export type WallpaperAssetRequest =
  // Main playable file rendered in the Antigravity background (image, video, or web entry HTML).
  | { readonly kind: 'entry' }
  // Thumbnail image shown on wallpaper cards in the control panel (images reuse their entry file).
  | { readonly kind: 'preview' }
  // Relative JS/CSS/image asset loaded by a "web" wallpaper's iframe; rejected for image/video wallpapers.
  | { readonly kind: 'web-file'; readonly relativePath: string };

// Builds the HTTP path for a wallpaper's playable media asset, shared by API responses and CDP payloads.
export function buildWallpaperMediaPath(wallpaperId: string): string {
  return `/media/${encodeURIComponent(wallpaperId)}/entry`;
}

// Builds the HTTP path for a wallpaper's thumbnail preview asset.
export function buildMediaPreviewPath(wallpaperId: string): string {
  return `/media/${encodeURIComponent(wallpaperId)}/preview`;
}

// Maps a wallpaper and logical asset request (entry, preview, or web sub-file) to a verified disk path.
export function resolveWallpaperAsset(
  wallpaper: WallpaperItem,
  request: WallpaperAssetRequest,
): string | null {
  if (request.kind === 'entry') {
    if (wallpaper.mediaType === 'web') {
      return resolveSafeChildPath(wallpaper.rootDir, wallpaper.entryHtmlFile);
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
