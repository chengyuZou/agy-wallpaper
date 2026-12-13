import type { WallpaperItemSettings } from './settings/types.js';

export type WallpaperSource = 'steam' | 'local';

export type WallpaperMediaType = 'image' | 'video' | 'web';

interface WallpaperBase {
  // Prefixed by source ("steam:<workshopId>" or "local:<id>") to prevent ID collisions across sources.
  readonly id: string;
  readonly source: WallpaperSource;
  readonly title: string;
  // Per-wallpaper display and audio overrides merged with defaults.
  readonly settings: WallpaperItemSettings;
}

export interface ImageWallpaper extends WallpaperBase {
  readonly mediaType: 'image';
  readonly filePath: string;
  // Optional generated small thumbnail (e.g. preview.jpg); falls back to filePath when null.
  readonly previewImagePath: string | null;
}

export interface VideoWallpaper extends WallpaperBase {
  readonly mediaType: 'video';
  readonly filePath: string;
  // Steam video wallpapers usually ship a preview image; imported local videos have null.
  readonly previewImagePath: string | null;
}

// Wallpaper Engine "web" wallpapers are mini HTML/CSS/JS sites rendered inside an iframe.
export interface WebWallpaper extends WallpaperBase {
  readonly mediaType: 'web';
  // Directory containing the entry HTML and its sibling CSS/JS/image assets.
  readonly rootDir: string;
  // Forward-slash path to the entry HTML file, relative to rootDir.
  readonly entryHtmlFile: string;
  readonly previewImagePath: string | null;
}

export type WallpaperItem = ImageWallpaper | VideoWallpaper | WebWallpaper;

// Disk-scanned variants before WallpaperCollection attaches per-wallpaper settings.
export type ScannedImageWallpaper = Omit<ImageWallpaper, 'settings'>;
export type ScannedVideoWallpaper = Omit<VideoWallpaper, 'settings'>;
export type ScannedWebWallpaper = Omit<WebWallpaper, 'settings'>;
export type ScannedWallpaperItem =
  | ScannedImageWallpaper
  | ScannedVideoWallpaper
  | ScannedWebWallpaper;
