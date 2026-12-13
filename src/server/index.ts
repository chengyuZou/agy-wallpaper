export {
  DEFAULT_MAX_RANGE_CHUNK_BYTES,
  parseHttpRange,
} from './http/parse-range.js';

export { createDiskFileResponse } from './http/send-file.js';
export type { SendFileOptions } from './http/send-file.js';

export {
  SIDECAR_IDENTITY_HEADER,
  SIDECAR_IDENTITY_VALUE,
} from './routes/system/status.js';

export { toPublicWallpaper } from './routes/wallpapers.js';
export type { PublicWallpaperItem } from './routes/wallpapers.js';

export { createWallpaperApp } from './routes/index.js';
export type { RouteContext, WallpaperAppType } from './routes/index.js';

export { startWallpaperServer } from './create-server.js';
export type {
  WallpaperServer,
  StartWallpaperServerOptions,
} from './create-server.js';
