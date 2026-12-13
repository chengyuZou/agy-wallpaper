import path from 'node:path';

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
