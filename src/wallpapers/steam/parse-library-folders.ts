import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface ParseSteamLibraryFoldersOptions {
  // Pass true on Windows so "C:\\Steam" and "c:/steam" deduplicate to one entry.
  readonly caseInsensitive?: boolean;
}

function getErrorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }

  return undefined;
}

function unescapeVdfPath(rawPath: string): string {
  return rawPath.replace(/\\\\/g, '\\').trim();
}

function createPathDedupKey(libraryPath: string, caseInsensitive: boolean): string {
  const normalized = path.normalize(libraryPath).replace(/[\\/]+$/, '');
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

function looksLikeDirectoryPath(value: string): boolean {
  return value.includes('\\') || value.includes('/');
}

// Extracts all Steam library root paths from steamapps/libraryfolders.vdf.
// Supports both modern ("path" "D:\\SteamLibrary") and pre-2021 ("1" "D:\\SteamLibrary") VDF entries.
export function parseLibraryFoldersVdf(
  vdfContent: string,
  primarySteamPath?: string,
  options: ParseSteamLibraryFoldersOptions = {},
): string[] {
  const caseInsensitive = options.caseInsensitive ?? process.platform === 'win32';
  const results: string[] = [];
  const seenKeys = new Set<string>();

  const addCandidate = (candidatePath: string): void => {
    const cleaned = unescapeVdfPath(candidatePath);
    if (!cleaned) {
      return;
    }

    const dedupKey = createPathDedupKey(cleaned, caseInsensitive);
    if (seenKeys.has(dedupKey)) {
      return;
    }

    seenKeys.add(dedupKey);
    results.push(path.normalize(cleaned));
  };

  if (primarySteamPath) {
    addCandidate(primarySteamPath);
  }

  let matchedModernEntries = 0;
  const modernPathPattern = /"path"\s+"([^"]+)"/gi;
  for (const match of vdfContent.matchAll(modernPathPattern)) {
    if (match[1]) {
      matchedModernEntries += 1;
      addCandidate(match[1]);
    }
  }

  // Only inspect legacy numeric keys when modern "path" entries are absent, and require a path
  // separator so app-size pairs inside modern "apps" blocks (for example, "431960" "123456") are never matched.
  if (matchedModernEntries === 0) {
    const legacyNumericPathPattern = /^\s*"\d+"\s+"([^"]+)"\s*$/gm;
    for (const match of vdfContent.matchAll(legacyNumericPathPattern)) {
      if (match[1] && looksLikeDirectoryPath(match[1])) {
        addCandidate(match[1]);
      }
    }
  }

  return results;
}

export async function readSteamLibraryFolders(
  steamInstallPath: string,
  options: ParseSteamLibraryFoldersOptions = {},
): Promise<string[]> {
  const vdfPath = path.join(steamInstallPath, 'steamapps', 'libraryfolders.vdf');

  try {
    const content = await readFile(vdfPath, 'utf8');
    return parseLibraryFoldersVdf(content, steamInstallPath, options);
  } catch (error) {
    const code = getErrorCode(error);
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      console.warn(`[agy-wallpaper] Failed to read Steam library manifest "${vdfPath}":`, error);
    }

    // Missing or unreadable VDF still leaves the primary Steam installation folder usable.
    return [path.normalize(steamInstallPath)];
  }
}
