import { randomBytes } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const RENAME_MAX_RETRIES = 2;
const RENAME_RETRY_DELAY_MS = 100;
const TRANSIENT_LOCK_ERROR_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

export const DEFAULT_SCAN_CONCURRENCY = 8;

// Runs async work over items with a fixed worker cap while preserving input order.
export async function mapWithConcurrency<TInput, TResult>(
  items: readonly TInput[],
  concurrency: number,
  mapper: (item: TInput) => Promise<TResult>,
): Promise<TResult[]> {
  if (items.length === 0) {
    return [];
  }

  const results = new Array<TResult>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (true) {
        const currentIndex = nextIndex;
        nextIndex += 1;
        if (currentIndex >= items.length) {
          return;
        }

        results[currentIndex] = await mapper(items[currentIndex]!);
      }
    }),
  );

  return results;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getErrorCode(error: unknown): string | number | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') {
      return code;
    }
  }

  return undefined;
}

function isRelativePathEscaping(relativePath: string): boolean {
  return (
    relativePath === '..' ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  );
}

// Returns true when targetPath is the same path as parentDir or located inside it.
export function isPathInsideOrEqual(parentDir: string, targetPath: string): boolean {
  const relative = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return relative === '' || !isRelativePathEscaping(relative);
}

// Resolves a relative child path inside parentDir and returns null if it escapes or equals parentDir.
export function resolveSafeChildPath(parentDir: string, relativePath: string): string | null {
  const cleaned = relativePath.trim();
  if (!cleaned || cleaned.includes('\0') || path.isAbsolute(cleaned)) {
    return null;
  }

  const resolvedParent = path.resolve(parentDir);
  const resolvedChild = path.resolve(resolvedParent, cleaned);
  const relativeFromParent = path.relative(resolvedParent, resolvedChild);

  if (!relativeFromParent || isRelativePathEscaping(relativeFromParent)) {
    return null;
  }

  return resolvedChild;
}

// Writes JSON via a sibling temp file and retries transient Windows file-lock errors during rename.
export async function writeJsonAtomically(filePath: string, data: unknown): Promise<void> {
  const resolvedPath = path.resolve(filePath);
  await mkdir(path.dirname(resolvedPath), { recursive: true });
  const tempPath = `${resolvedPath}.${randomBytes(4).toString('hex')}.tmp`;

  try {
    await writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');

    for (let attempt = 0; attempt <= RENAME_MAX_RETRIES; attempt++) {
      try {
        await rename(tempPath, resolvedPath);
        return;
      } catch (error) {
        const code = getErrorCode(error);
        if (
          typeof code === 'string' &&
          TRANSIENT_LOCK_ERROR_CODES.has(code) &&
          attempt < RENAME_MAX_RETRIES
        ) {
          await delay(RENAME_RETRY_DELAY_MS);
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}
