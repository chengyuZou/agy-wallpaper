import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { WallpaperItem, WallpaperMediaType, WallpaperSource } from './types.js';

export const PROJECT_JSON_FILE_NAME = 'project.json';

export interface ReadProjectDirOptions {
  readonly source: WallpaperSource;
  readonly itemId: string;
  readonly itemDir: string;
  readonly allowedTypes: ReadonlySet<WallpaperMediaType>;
}

interface RawProjectJson {
  readonly title?: unknown;
  readonly type?: unknown;
  readonly file?: unknown;
  readonly preview?: unknown;
}

function getErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
}

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch (error) {
    const code = getErrorCode(error);
    if (code && code !== 'ENOENT' && code !== 'ENOTDIR') {
      console.warn(`[agy-wallpaper] Failed to inspect wallpaper file "${filePath}":`, error);
    }

    return false;
  }
}

// Rejects relative paths that escape the wallpaper folder (for example, "../secret").
function resolveSafeChildPath(parentDir: string, relativePath: string): string | null {
  const cleaned = relativePath.trim();
  if (!cleaned || path.isAbsolute(cleaned)) {
    return null;
  }

  const resolvedParent = path.resolve(parentDir);
  const resolvedChild = path.resolve(resolvedParent, cleaned);
  const relativeFromParent = path.relative(resolvedParent, resolvedChild);

  if (
    !relativeFromParent ||
    relativeFromParent.startsWith('..') ||
    path.isAbsolute(relativeFromParent)
  ) {
    return null;
  }

  return resolvedChild;
}

async function resolveOptionalPreviewPath(
  itemDir: string,
  rawPreview: unknown,
): Promise<string | null> {
  if (typeof rawPreview !== 'string' || rawPreview.trim().length === 0) {
    return null;
  }

  const previewPath = resolveSafeChildPath(itemDir, rawPreview);
  if (!previewPath) {
    console.warn(
      `[agy-wallpaper] Ignored unsafe preview path "${rawPreview}" in "${itemDir}".`,
    );
    return null;
  }

  if (!(await isExistingFile(previewPath))) {
    return null;
  }

  return previewPath;
}

// Reads a Wallpaper Engine style project.json folder shared by both Steam Workshop and local wallpapers.
export async function readProjectDir(
  options: ReadProjectDirOptions,
): Promise<WallpaperItem | null> {
  const { source, itemId, itemDir, allowedTypes } = options;
  const projectJsonPath = path.join(itemDir, PROJECT_JSON_FILE_NAME);

  let rawText: string;
  try {
    rawText = await readFile(projectJsonPath, 'utf8');
  } catch (error) {
    const code = getErrorCode(error);
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      console.warn(`[agy-wallpaper] Failed to read "${projectJsonPath}":`, error);
    }

    return null;
  }

  let rawProject: RawProjectJson;
  try {
    // Wallpaper Engine project.json files occasionally include a UTF-8 BOM.
    const parsed: unknown = JSON.parse(rawText.replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      console.warn(`[agy-wallpaper] Invalid JSON object in "${projectJsonPath}".`);
      return null;
    }

    rawProject = parsed as RawProjectJson;
  } catch (error) {
    console.warn(`[agy-wallpaper] Failed to parse "${projectJsonPath}":`, error);
    return null;
  }

  if (typeof rawProject.type !== 'string' || typeof rawProject.file !== 'string') {
    console.warn(
      `[agy-wallpaper] Missing required "type" or "file" field in "${projectJsonPath}".`,
    );
    return null;
  }

  const normalizedType = rawProject.type.trim().toLowerCase();
  if (
    normalizedType !== 'image' &&
    normalizedType !== 'video' &&
    normalizedType !== 'web'
  ) {
    // Unsupported wallpaper types (such as "scene" or "application" in Phase 1) are skipped quietly.
    return null;
  }

  if (!allowedTypes.has(normalizedType)) {
    return null;
  }

  const entryPath = resolveSafeChildPath(itemDir, rawProject.file);
  if (!entryPath) {
    console.warn(
      `[agy-wallpaper] Rejected unsafe entry path "${rawProject.file}" in "${projectJsonPath}".`,
    );
    return null;
  }

  if (!(await isExistingFile(entryPath))) {
    console.warn(
      `[agy-wallpaper] Entry file "${rawProject.file}" does not exist in "${itemDir}".`,
    );
    return null;
  }

  const title =
    typeof rawProject.title === 'string' && rawProject.title.trim().length > 0
      ? rawProject.title.trim()
      : itemId;

  const id = `${source}:${itemId}`;

  if (normalizedType === 'image') {
    return {
      id,
      source,
      mediaType: 'image',
      title,
      fileName: path.basename(entryPath),
      filePath: entryPath,
    };
  }

  const previewImagePath = await resolveOptionalPreviewPath(itemDir, rawProject.preview);

  if (normalizedType === 'video') {
    return {
      id,
      source,
      mediaType: 'video',
      title,
      fileName: path.basename(entryPath),
      filePath: entryPath,
      previewImagePath,
    };
  }

  const entryHtmlFile = path.relative(itemDir, entryPath).replace(/\\/g, '/');

  return {
    id,
    source,
    mediaType: 'web',
    title,
    rootDir: path.resolve(itemDir),
    entryHtmlFile,
    previewImagePath,
  };
}
