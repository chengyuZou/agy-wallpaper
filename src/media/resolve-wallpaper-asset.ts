import path from 'node:path';
import type { WallpaperItem } from '../wallpapers/types.js';
import { getMediaMimeType } from './mime-types.js';

export type WallpaperAssetRequest =
  // Main playable file rendered in the Antigravity background (image, video, or web entry HTML).
  | { readonly kind: 'entry' }
  // Thumbnail image shown on wallpaper cards in the control panel (images reuse their entry file).
  | { readonly kind: 'preview' }
  // Relative JS/CSS/image asset loaded by a "web" wallpaper's iframe; rejected for image/video wallpapers.
  | { readonly kind: 'web-file'; readonly relativePath: string };

export interface ResolvedWallpaperAsset {
  readonly filePath: string;
  readonly mimeType: string;
}

// Ensures requested relative web assets stay inside the wallpaper's rootDir.
function resolveSafeChildFile(rootDir: string, relativePath: string): string | null {
  const cleaned = relativePath.trim();
  if (!cleaned || cleaned.includes('\0') || path.isAbsolute(cleaned)) {
    return null;
  }

  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, cleaned);
  const relativeFromRoot = path.relative(resolvedRoot, resolvedTarget);

  if (
    !relativeFromRoot ||
    relativeFromRoot.startsWith('..') ||
    path.isAbsolute(relativeFromRoot)
  ) {
    return null;
  }

  return resolvedTarget;
}

function toResolvedAsset(filePath: string): ResolvedWallpaperAsset {
  return {
    filePath,
    mimeType: getMediaMimeType(filePath),
  };
}

// Maps a wallpaper and logical asset request (entry, preview, or web sub-file) to a verified disk path.
export function resolveWallpaperAsset(
  wallpaper: WallpaperItem,
  request: WallpaperAssetRequest,
): ResolvedWallpaperAsset | null {
  if (request.kind === 'entry') {
    if (wallpaper.mediaType === 'web') {
      const entryPath = resolveSafeChildFile(wallpaper.rootDir, wallpaper.entryHtmlFile);
      return entryPath ? toResolvedAsset(entryPath) : null;
    }

    return toResolvedAsset(wallpaper.filePath);
  }

  if (request.kind === 'preview') {
    if (wallpaper.mediaType === 'image') {
      return toResolvedAsset(wallpaper.filePath);
    }

    if (!wallpaper.previewImagePath) {
      return null;
    }

    return toResolvedAsset(wallpaper.previewImagePath);
  }

  if (wallpaper.mediaType !== 'web') {
    return null;
  }

  const subFilePath = resolveSafeChildFile(wallpaper.rootDir, request.relativePath);
  return subFilePath ? toResolvedAsset(subFilePath) : null;
}
