import { randomBytes } from 'node:crypto';
import {
  copyFile,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { PROJECT_JSON_FILE_NAME, readProjectDir } from '../read-project-dir.js';
import type { ImageWallpaper, VideoWallpaper, WallpaperItem } from '../types.js';
import { LOCAL_ALLOWED_MEDIA_TYPES, detectLocalFileMediaType } from './scan-local.js';

export type ImportedLocalWallpaper = ImageWallpaper | VideoWallpaper;

function getErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
}

// Extracts and validates the single path segment after "local:" to block path traversal.
function extractSafeLocalId(id: string): string | null {
  if (!id.startsWith('local:')) {
    return null;
  }

  const localId = id.slice('local:'.length);
  if (
    localId.length === 0 ||
    localId === '.' ||
    localId === '..' ||
    localId.includes('/') ||
    localId.includes('\\')
  ) {
    return null;
  }

  return localId;
}

async function isExistingFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

async function writeProjectJsonAtomically(
  projectJsonPath: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const tempPath = `${projectJsonPath}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await rename(tempPath, projectJsonPath);
}

// Imports a local image or video into its own random-ID folder with a Wallpaper Engine style project.json.
export async function importLocalWallpaper(
  localDir: string,
  sourceFilePath: string,
  title?: string,
): Promise<ImportedLocalWallpaper> {
  const resolvedSourcePath = path.resolve(sourceFilePath);
  const mediaType = detectLocalFileMediaType(resolvedSourcePath);
  if (!mediaType) {
    throw new Error(`Unsupported wallpaper file type: ${path.extname(resolvedSourcePath)}`);
  }

  if (!(await isExistingFile(resolvedSourcePath))) {
    throw new Error(`Wallpaper file does not exist: ${resolvedSourcePath}`);
  }

  const originalFileName = path.basename(resolvedSourcePath);
  const normalizedTitle =
    title && title.trim().length > 0 ? title.trim() : path.parse(originalFileName).name;

  const localId = randomBytes(6).toString('hex');
  const itemDir = path.join(path.resolve(localDir), localId);
  const destinationFilePath = path.join(itemDir, originalFileName);
  const projectJsonPath = path.join(itemDir, PROJECT_JSON_FILE_NAME);

  await mkdir(itemDir, { recursive: true });

  try {
    await copyFile(resolvedSourcePath, destinationFilePath);

    const projectData: Record<string, unknown> = {
      title: normalizedTitle,
      type: mediaType,
      file: originalFileName,
    };

    await writeProjectJsonAtomically(projectJsonPath, projectData);
  } catch (error) {
    // Clean up partially created folder so failed imports never leave broken entries on disk.
    await rm(itemDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  const created = await readProjectDir({
    source: 'local',
    itemId: localId,
    itemDir,
    allowedTypes: LOCAL_ALLOWED_MEDIA_TYPES,
  });

  if (!created || created.mediaType === 'web') {
    throw new Error(`Failed to read back imported wallpaper in "${itemDir}".`);
  }

  return created;
}

// Updates only the title inside project.json so active media files remain untouched on Windows.
export async function renameLocalWallpaper(
  localDir: string,
  id: string,
  newTitle: string,
): Promise<WallpaperItem> {
  const localId = extractSafeLocalId(id);
  if (!localId) {
    throw new Error(`Invalid local wallpaper ID: ${id}`);
  }

  const cleanedTitle = newTitle.trim();
  if (!cleanedTitle) {
    throw new Error('Wallpaper title cannot be empty.');
  }

  const itemDir = path.join(path.resolve(localDir), localId);
  const projectJsonPath = path.join(itemDir, PROJECT_JSON_FILE_NAME);

  let existingProject: Record<string, unknown>;
  try {
    const rawText = await readFile(projectJsonPath, 'utf8');
    const parsed: unknown = JSON.parse(rawText.replace(/^\uFEFF/, ''));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Invalid project.json in "${itemDir}".`);
    }

    existingProject = parsed as Record<string, unknown>;
  } catch (error) {
    const code = getErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new Error(`Local wallpaper project not found: ${id}`);
    }

    console.warn(`[agy-wallpaper] Failed to read "${projectJsonPath}" before rename:`, error);
    throw error;
  }

  const updatedProject: Record<string, unknown> = {
    ...existingProject,
    title: cleanedTitle,
  };

  await writeProjectJsonAtomically(projectJsonPath, updatedProject);

  const updatedItem = await readProjectDir({
    source: 'local',
    itemId: localId,
    itemDir,
    allowedTypes: LOCAL_ALLOWED_MEDIA_TYPES,
  });

  if (!updatedItem) {
    throw new Error(`Failed to load renamed wallpaper: ${id}`);
  }

  return updatedItem;
}

export async function deleteLocalWallpaper(localDir: string, id: string): Promise<boolean> {
  const localId = extractSafeLocalId(id);
  if (!localId) {
    return false;
  }

  const targetPath = path.join(path.resolve(localDir), localId);

  let targetStat;
  try {
    targetStat = await stat(targetPath);
  } catch (error) {
    const code = getErrorCode(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false;
    }

    console.warn(`[agy-wallpaper] Failed to inspect "${targetPath}" before delete:`, error);
    throw error;
  }

  try {
    if (targetStat.isDirectory()) {
      await rm(targetPath, { recursive: true, force: false });
    } else {
      await unlink(targetPath);
    }

    return true;
  } catch (error) {
    console.warn(`[agy-wallpaper] Failed to delete local wallpaper "${targetPath}":`, error);
    throw error;
  }
}
