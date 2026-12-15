import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { getErrorCode, resolveSafeChildPath } from '../../platform/fs-helpers.js';
import { openPkgReader } from '../scene/pkg-reader.js';
import type {
  ScannedWallpaperItem,
  WallpaperMediaType,
  WallpaperSource,
} from '../types.js';
import { parseProjectProperties } from './parse-properties.js';

export const PROJECT_JSON_FILE_NAME = 'project.json';
const DEFAULT_SCENE_PKG_FILE_NAME = 'scene.pkg';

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
  readonly general?: unknown;
}

type ValidatedProjectDir =
  | {
      readonly mediaType: 'image' | 'video' | 'web';
      readonly title: string | null;
      readonly mainFilePath: string;
      readonly rawPreview: unknown;
      readonly rawGeneral: unknown;
    }
  | {
      readonly mediaType: 'scene';
      readonly title: string | null;
      readonly pkgFilePath: string;
      readonly sceneFile: string;
      readonly rawPreview: unknown;
      readonly rawGeneral: unknown;
    };

// Reads and parses <itemDir>/project.json; returns null only when the file/dir does not exist,
// and throws if the file exists with malformed JSON or a non-object root.
export async function readRawProjectJson(
  itemDir: string,
): Promise<Record<string, unknown> | null> {
  const projectJsonPath = path.join(itemDir, PROJECT_JSON_FILE_NAME);

  let rawText: string;
  try {
    rawText = await readFile(projectJsonPath, 'utf8');
  } catch (error) {
    const code = getErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null;
    }
    throw error;
  }

  // Wallpaper Engine project.json files occasionally include a UTF-8 BOM.
  const parsed: unknown = JSON.parse(rawText.replace(/^\uFEFF/, ''));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid JSON object in "${projectJsonPath}".`);
  }

  return parsed as Record<string, unknown>;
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

async function resolveScenePkgFilePath(
  itemDir: string,
  sceneVirtualPath: string,
): Promise<string | null> {
  const sceneFileExt = path.extname(sceneVirtualPath);
  const matchingPkgPath = sceneFileExt
    ? `${sceneVirtualPath.slice(0, -sceneFileExt.length)}.pkg`
    : `${sceneVirtualPath}.pkg`;

  if (await isExistingFile(matchingPkgPath)) {
    return matchingPkgPath;
  }

  const defaultPkgPath = path.join(itemDir, DEFAULT_SCENE_PKG_FILE_NAME);
  if (defaultPkgPath !== matchingPkgPath && (await isExistingFile(defaultPkgPath))) {
    return defaultPkgPath;
  }

  return null;
}

async function parseAndValidateProjectDir(
  itemDir: string,
  allowedTypes: ReadonlySet<WallpaperMediaType>,
): Promise<ValidatedProjectDir | null> {
  const projectJsonPath = path.join(itemDir, PROJECT_JSON_FILE_NAME);

  let rawProject: RawProjectJson;
  try {
    const loaded = await readRawProjectJson(itemDir);
    if (!loaded) {
      return null;
    }
    rawProject = loaded as RawProjectJson;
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
    normalizedType !== 'web' &&
    normalizedType !== 'scene'
  ) {
    // Unsupported wallpaper types (such as "application") are skipped quietly.
    return null;
  }

  if (!allowedTypes.has(normalizedType)) {
    return null;
  }

  const mainFilePath = resolveSafeChildPath(itemDir, rawProject.file);
  if (!mainFilePath) {
    console.warn(
      `[agy-wallpaper] Rejected unsafe file path "${rawProject.file}" in "${projectJsonPath}".`,
    );
    return null;
  }

  const title =
    typeof rawProject.title === 'string' && rawProject.title.trim().length > 0
      ? rawProject.title.trim()
      : null;

  if (normalizedType === 'scene') {
    // Scene wallpapers must be packaged inside a .pkg archive; loose unpacked scene directories are ignored.
    const pkgFilePath = await resolveScenePkgFilePath(itemDir, mainFilePath);
    if (!pkgFilePath) {
      console.warn(
        `[agy-wallpaper] Scene .pkg archive not found for "${rawProject.file}" in "${itemDir}".`,
      );
      return null;
    }

    const sceneFile = path.relative(itemDir, mainFilePath).replace(/\\/g, '/');
    try {
      const reader = await openPkgReader(pkgFilePath);
      if (!reader.findFile(sceneFile)) {
        console.warn(
          `[agy-wallpaper] Scene file "${sceneFile}" not found inside "${pkgFilePath}".`,
        );
        return null;
      }
    } catch (error) {
      console.warn(`[agy-wallpaper] Failed to read scene package "${pkgFilePath}":`, error);
      return null;
    }

    return {
      mediaType: 'scene',
      title,
      pkgFilePath: path.resolve(pkgFilePath),
      sceneFile,
      rawPreview: rawProject.preview,
      rawGeneral: rawProject.general,
    };
  }

  if (!(await isExistingFile(mainFilePath))) {
    console.warn(
      `[agy-wallpaper] Wallpaper file "${rawProject.file}" does not exist in "${itemDir}".`,
    );
    return null;
  }

  return {
    mediaType: normalizedType,
    title,
    mainFilePath,
    rawPreview: rawProject.preview,
    rawGeneral: rawProject.general,
  };
}

// Validates that a folder contains a supported project.json and its declared wallpaper file or .pkg archive.
export async function validateProjectDir(
  itemDir: string,
  allowedTypes: ReadonlySet<WallpaperMediaType>,
): Promise<boolean> {
  return (await parseAndValidateProjectDir(itemDir, allowedTypes)) !== null;
}

// Reads a Wallpaper Engine style project.json folder shared by both Steam Workshop and local wallpapers.
export async function readProjectDir(
  options: ReadProjectDirOptions,
): Promise<ScannedWallpaperItem | null> {
  const { source, itemId, itemDir, allowedTypes } = options;
  const validated = await parseAndValidateProjectDir(itemDir, allowedTypes);
  if (!validated) {
    return null;
  }

  const title = validated.title ?? itemId;
  const id = `${source}:${itemId}`;
  const previewImagePath = await resolveOptionalPreviewPath(itemDir, validated.rawPreview);

  if (validated.mediaType === 'image') {
    return {
      id,
      source,
      mediaType: 'image',
      title,
      filePath: validated.mainFilePath,
      previewImagePath,
    };
  }

  if (validated.mediaType === 'video') {
    return {
      id,
      source,
      mediaType: 'video',
      title,
      filePath: validated.mainFilePath,
      previewImagePath,
    };
  }

  if (validated.mediaType === 'scene') {
    return {
      id,
      source,
      mediaType: 'scene',
      title,
      pkgFilePath: validated.pkgFilePath,
      sceneFile: validated.sceneFile,
      previewImagePath,
      customProperties: parseProjectProperties(validated.rawGeneral),
    };
  }

  const htmlFile = path.relative(itemDir, validated.mainFilePath).replace(/\\/g, '/');

  return {
    id,
    source,
    mediaType: 'web',
    title,
    rootDir: path.resolve(itemDir),
    htmlFile,
    previewImagePath,
    customProperties: parseProjectProperties(validated.rawGeneral),
  };
}
