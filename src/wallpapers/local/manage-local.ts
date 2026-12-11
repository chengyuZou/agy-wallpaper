import { randomBytes } from 'node:crypto';
import {
  copyFile,
  cp,
  mkdir,
  readdir,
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

export interface BatchImportFailure {
  readonly sourcePath: string;
  readonly reason: string;
}

export interface BatchImportResult {
  readonly imported: WallpaperItem[];
  readonly failed: BatchImportFailure[];
}

function getErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return String(error);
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

function isSameOrParentPath(ancestorPath: string, descendantPath: string): boolean {
  const relative = path.relative(path.resolve(ancestorPath), path.resolve(descendantPath));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function writeProjectJsonAtomically(
  projectJsonPath: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const tempPath = `${projectJsonPath}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await rename(tempPath, projectJsonPath);
}

// Imports a single local image or video into its own random-ID folder with a Wallpaper Engine style project.json.
export async function importLocalWallpaper(
  localDir: string,
  sourceFilePath: string,
  title?: string,
): Promise<ImportedLocalWallpaper> {
  const resolvedLocalDir = path.resolve(localDir);
  const resolvedSourcePath = path.resolve(sourceFilePath);

  if (isSameOrParentPath(resolvedLocalDir, resolvedSourcePath)) {
    throw new Error('Cannot import a file that is already inside the local wallpaper directory.');
  }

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

// Imports either a single project.json wallpaper folder (copied intact) or top-level media files from a plain folder.
export async function importLocalWallpaperFolder(
  localDir: string,
  sourceDirPath: string,
): Promise<BatchImportResult> {
  const resolvedLocalDir = path.resolve(localDir);
  const resolvedSourceDir = path.resolve(sourceDirPath);

  if (
    isSameOrParentPath(resolvedSourceDir, resolvedLocalDir) ||
    isSameOrParentPath(resolvedLocalDir, resolvedSourceDir)
  ) {
    return {
      imported: [],
      failed: [
        {
          sourcePath: resolvedSourceDir,
          reason:
            'Cannot import the local wallpaper storage directory, its parent, or a folder already inside it.',
        },
      ],
    };
  }

  let sourceStat;
  try {
    sourceStat = await stat(resolvedSourceDir);
  } catch (error) {
    return {
      imported: [],
      failed: [{ sourcePath: resolvedSourceDir, reason: getErrorMessage(error) }],
    };
  }

  if (!sourceStat.isDirectory()) {
    return {
      imported: [],
      failed: [{ sourcePath: resolvedSourceDir, reason: 'Path is not a directory.' }],
    };
  }

  const sourceProjectJsonPath = path.join(resolvedSourceDir, PROJECT_JSON_FILE_NAME);
  if (await isExistingFile(sourceProjectJsonPath)) {
    const validated = await readProjectDir({
      source: 'local',
      itemId: 'validate',
      itemDir: resolvedSourceDir,
      allowedTypes: LOCAL_ALLOWED_MEDIA_TYPES,
    });

    if (!validated) {
      return {
        imported: [],
        failed: [
          {
            sourcePath: resolvedSourceDir,
            reason: 'Invalid or unsupported wallpaper project.json.',
          },
        ],
      };
    }

    const localId = randomBytes(6).toString('hex');
    const destinationDir = path.join(resolvedLocalDir, localId);
    await mkdir(resolvedLocalDir, { recursive: true });

    try {
      await cp(resolvedSourceDir, destinationDir, { recursive: true });
    } catch (error) {
      await rm(destinationDir, { recursive: true, force: true }).catch(() => {});
      return {
        imported: [],
        failed: [{ sourcePath: resolvedSourceDir, reason: getErrorMessage(error) }],
      };
    }

    const copiedItem = await readProjectDir({
      source: 'local',
      itemId: localId,
      itemDir: destinationDir,
      allowedTypes: LOCAL_ALLOWED_MEDIA_TYPES,
    });

    if (!copiedItem) {
      await rm(destinationDir, { recursive: true, force: true }).catch(() => {});
      return {
        imported: [],
        failed: [
          {
            sourcePath: resolvedSourceDir,
            reason: 'Failed to read back copied wallpaper folder.',
          },
        ],
      };
    }

    return { imported: [copiedItem], failed: [] };
  }

  // Plain media folder: import top-level supported image/video files only (no deep recursion).
  let entries;
  try {
    entries = await readdir(resolvedSourceDir, { withFileTypes: true });
  } catch (error) {
    return {
      imported: [],
      failed: [{ sourcePath: resolvedSourceDir, reason: getErrorMessage(error) }],
    };
  }

  const imported: WallpaperItem[] = [];
  const failed: BatchImportFailure[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }

    const candidateFilePath = path.join(resolvedSourceDir, entry.name);
    if (!detectLocalFileMediaType(candidateFilePath)) {
      continue;
    }

    try {
      const item = await importLocalWallpaper(resolvedLocalDir, candidateFilePath);
      imported.push(item);
    } catch (error) {
      failed.push({
        sourcePath: candidateFilePath,
        reason: getErrorMessage(error),
      });
    }
  }

  if (imported.length === 0 && failed.length === 0) {
    failed.push({
      sourcePath: resolvedSourceDir,
      reason: 'No supported image or video files found in folder.',
    });
  }

  return { imported, failed };
}

// Imports multiple files and/or folders in one batch; individual failures do not abort the rest.
export async function importLocalWallpapers(
  localDir: string,
  sourcePaths: readonly string[],
): Promise<BatchImportResult> {
  const imported: WallpaperItem[] = [];
  const failed: BatchImportFailure[] = [];

  for (const rawPath of sourcePaths) {
    const resolvedPath = path.resolve(rawPath);

    let entryStat;
    try {
      entryStat = await stat(resolvedPath);
    } catch (error) {
      failed.push({
        sourcePath: resolvedPath,
        reason: getErrorMessage(error),
      });
      continue;
    }

    if (entryStat.isDirectory()) {
      const folderResult = await importLocalWallpaperFolder(localDir, resolvedPath);
      imported.push(...folderResult.imported);
      failed.push(...folderResult.failed);
      continue;
    }

    if (entryStat.isFile()) {
      try {
        const item = await importLocalWallpaper(localDir, resolvedPath);
        imported.push(item);
      } catch (error) {
        failed.push({
          sourcePath: resolvedPath,
          reason: getErrorMessage(error),
        });
      }
      continue;
    }

    failed.push({
      sourcePath: resolvedPath,
      reason: 'Unsupported filesystem entry type.',
    });
  }

  return { imported, failed };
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
