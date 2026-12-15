export type {
  ImageWallpaper,
  ScannedImageWallpaper,
  ScannedSceneWallpaper,
  ScannedVideoWallpaper,
  ScannedWallpaperItem,
  ScannedWebWallpaper,
  SceneWallpaper,
  VideoWallpaper,
  WallpaperBoolProperty,
  WallpaperColorProperty,
  WallpaperComboOption,
  WallpaperComboProperty,
  WallpaperItem,
  WallpaperMediaType,
  WallpaperProperty,
  WallpaperPropertyValue,
  WallpaperSliderProperty,
  WallpaperSource,
  WallpaperTextInputProperty,
  WebWallpaper,
} from './types.js';

export {
  DEFAULT_WALLPAPER_ITEM_SETTINGS,
  WALLPAPER_ITEM_SETTINGS_LIMITS,
} from './settings/types.js';
export type {
  WallpaperItemSettings,
  WallpaperItemSettingsPatch,
} from './settings/types.js';

export {
  cloneWallpaperItemSettings,
  isWallpaperItemSettingsEqual,
  mergeWallpaperItemSettings,
  sanitizeCustomProperties,
  sanitizeWallpaperItemSettingsPatch,
} from './settings/sanitize.js';

export {
  createWallpaperItemSettingsStore,
  resolveWallpaperSettingsDir,
} from './settings/store.js';
export type {
  WallpaperItemSettingsStore,
} from './settings/store.js';

export {
  PROJECT_JSON_FILE_NAME,
  readProjectDir,
  validateProjectDir,
} from './project/read-project-dir.js';
export type {
  ReadProjectDirOptions,
} from './project/read-project-dir.js';
export {
  parseProjectProperties,
} from './project/parse-properties.js';

export {
  MAX_LZ4_DECOMPRESSED_BYTES,
  TEX_FLAG_CLAMP_UV,
  TEX_FLAG_VIDEO_MP4,
  TEX_HEADER_PEEK_BYTES,
  createSceneReader,
  decodeTexMip,
  decompressLz4Block,
  inspectTexHeader,
  openPkgReader,
} from './scene/index.js';
export type {
  DecodedTex,
  PkgFile,
  PkgReader,
  SceneFileContent,
  SceneReader,
  SceneTexInfo,
  TexHeader,
  TexPixelFormat,
} from './scene/index.js';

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
  LOCAL_IMAGE_EXTENSION_LIST,
  LOCAL_IMAGE_EXTENSIONS,
  LOCAL_MEDIA_EXTENSION_LIST,
  LOCAL_VIDEO_EXTENSION_LIST,
  LOCAL_VIDEO_EXTENSIONS,
  detectLocalFileMediaType,
  resolveLocalWallpapersDir,
  scanLocalWallpapers,
} from './local/scan-local.js';

export {
  WallpaperNotFoundError,
  deleteLocalWallpaper,
  importLocalWallpaper,
  importLocalWallpaperFolder,
  importLocalWallpapers,
  importLocalWallpaperStream,
  renameLocalWallpaper,
  saveLocalWallpaperPreview,
} from './local/manage-local.js';
export type {
  BatchImportFailure,
  BatchImportResult,
  ImportedLocalWallpaper,
  ScannedBatchImportResult,
  ScannedImportedLocalWallpaper,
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
