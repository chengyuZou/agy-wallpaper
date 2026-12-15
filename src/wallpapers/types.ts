import type { WallpaperItemSettings } from './settings/types.js';

export type WallpaperSource = 'steam' | 'local';

export type WallpaperMediaType = 'image' | 'video' | 'web' | 'scene';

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

export type WallpaperPropertyValue = string | number | boolean;

export interface WallpaperComboOption {
  readonly label: string;
  readonly value: string;
}

interface WallpaperPropertyBase {
  readonly key: string;
  readonly label: string;
  readonly order: number;
}

export interface WallpaperSliderProperty extends WallpaperPropertyBase {
  readonly type: 'slider';
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly defaultValue: number;
}

export interface WallpaperBoolProperty extends WallpaperPropertyBase {
  readonly type: 'bool';
  readonly defaultValue: boolean;
}

export interface WallpaperComboProperty extends WallpaperPropertyBase {
  readonly type: 'combo';
  readonly options: readonly WallpaperComboOption[];
  readonly defaultValue: string;
}

export interface WallpaperColorProperty extends WallpaperPropertyBase {
  readonly type: 'color';
  // Space-separated RGB decimals in [0, 1], matching Wallpaper Engine's project.json format.
  readonly defaultValue: string;
}

export interface WallpaperTextInputProperty extends WallpaperPropertyBase {
  readonly type: 'textinput';
  readonly defaultValue: string;
}

export type WallpaperProperty =
  | WallpaperSliderProperty
  | WallpaperBoolProperty
  | WallpaperComboProperty
  | WallpaperColorProperty
  | WallpaperTextInputProperty;

// Wallpaper Engine "web" wallpapers are mini HTML/CSS/JS sites rendered inside an iframe.
export interface WebWallpaper extends WallpaperBase {
  readonly mediaType: 'web';
  // Directory containing the main HTML and its sibling CSS/JS/image assets.
  readonly rootDir: string;
  // Forward-slash path to the main HTML file, relative to rootDir.
  readonly htmlFile: string;
  readonly previewImagePath: string | null;
  // Ordered author-defined properties parsed from project.json general.properties.
  readonly customProperties: readonly WallpaperProperty[];
}

// Wallpaper Engine "scene" wallpapers bundle scene.json, textures, shaders, and audio inside a .pkg archive.
export interface SceneWallpaper extends WallpaperBase {
  readonly mediaType: 'scene';
  // Absolute path to the .pkg archive file (e.g. ".../431960/12345/scene.pkg").
  readonly pkgFilePath: string;
  // Forward-slash path to the main scene JSON inside the .pkg archive (e.g. "scene.json").
  readonly sceneFile: string;
  readonly previewImagePath: string | null;
  // Ordered author-defined properties parsed from project.json general.properties.
  readonly customProperties: readonly WallpaperProperty[];
}

export type WallpaperItem = ImageWallpaper | VideoWallpaper | WebWallpaper | SceneWallpaper;

// Disk-scanned variants before WallpaperCollection attaches per-wallpaper settings.
export type ScannedImageWallpaper = Omit<ImageWallpaper, 'settings'>;
export type ScannedVideoWallpaper = Omit<VideoWallpaper, 'settings'>;
export type ScannedWebWallpaper = Omit<WebWallpaper, 'settings'>;
export type ScannedSceneWallpaper = Omit<SceneWallpaper, 'settings'>;
export type ScannedWallpaperItem =
  | ScannedImageWallpaper
  | ScannedVideoWallpaper
  | ScannedWebWallpaper
  | ScannedSceneWallpaper;
