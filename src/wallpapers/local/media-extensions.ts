// Shared local media extensions (Node-free so both backend upload checks and Vue <input accept> reuse one list).
export const LOCAL_IMAGE_EXTENSION_LIST = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.bmp',
] as const;

export const LOCAL_VIDEO_EXTENSION_LIST = ['.mp4', '.webm', '.m4v', '.mov'] as const;

export const LOCAL_MEDIA_EXTENSION_LIST = [
  ...LOCAL_IMAGE_EXTENSION_LIST,
  ...LOCAL_VIDEO_EXTENSION_LIST,
] as const;

export const LOCAL_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(LOCAL_IMAGE_EXTENSION_LIST);
export const LOCAL_VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(LOCAL_VIDEO_EXTENSION_LIST);
