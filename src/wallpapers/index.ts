export type {
  ImageWallpaper,
  VideoWallpaper,
  WallpaperItem,
  WallpaperMediaType,
  WallpaperSource,
  WebWallpaper,
} from './types.js';

export {
  PROJECT_JSON_FILE_NAME,
  readProjectDir,
} from './read-project-dir.js';
export type {
  ReadProjectDirOptions,
} from './read-project-dir.js';

export {
  createWallpaperCollection,
} from './collection.js';
export type {
  ListWallpapersOptions,
  WallpaperCollection,
  WallpaperCollectionOptions,
} from './collection.js';

export {
  LOCAL_ALLOWED_MEDIA_TYPES,
  LOCAL_IMAGE_EXTENSIONS,
  LOCAL_VIDEO_EXTENSIONS,
  detectLocalFileMediaType,
  scanLocalWallpapers,
} from './local/scan-local.js';

export {
  deleteLocalWallpaper,
  importLocalWallpaper,
  importLocalWallpaperFolder,
  importLocalWallpapers,
  renameLocalWallpaper,
} from './local/manage-local.js';
export type {
  BatchImportFailure,
  BatchImportResult,
  ImportedLocalWallpaper,
} from './local/manage-local.js';

export {
  findSteamInstallPath,
} from './steam/find-steam-install-path.js';
export type {
  FindSteamInstallPathOptions,
} from './steam/find-steam-install-path.js';

export {
  parseLibraryFoldersVdf,
  readSteamLibraryFolders,
} from './steam/parse-library-folders.js';
export type {
  ParseSteamLibraryFoldersOptions,
} from './steam/parse-library-folders.js';

export {
  WALLPAPER_ENGINE_APP_ID,
  scanSteamWorkshopWallpapers,
} from './steam/scan-workshop.js';
export type {
  SteamWallpaperItem,
} from './steam/scan-workshop.js';
