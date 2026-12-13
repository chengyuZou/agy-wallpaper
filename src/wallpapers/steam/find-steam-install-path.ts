import { exec } from 'node:child_process';
import { stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execAsync = promisify(exec);

const WINDOWS_STEAM_REGISTRY_KEYS: ReadonlyArray<{
  readonly key: string;
  readonly valueName: string;
}> = [
  { key: 'HKCU\\Software\\Valve\\Steam', valueName: 'SteamPath' },
  { key: 'HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', valueName: 'InstallPath' },
  { key: 'HKLM\\SOFTWARE\\Valve\\Steam', valueName: 'InstallPath' },
];

export interface FindSteamInstallPathOptions {
  readonly platform?: NodeJS.Platform;
  readonly homeDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly queryWindowsRegistry?: (key: string, valueName: string) => Promise<string | null>;
  readonly directoryExists?: (candidatePath: string) => Promise<boolean>;
}

function getErrorCode(error: unknown): string | number | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') {
      return code;
    }
  }

  return undefined;
}

async function defaultDirectoryExists(candidatePath: string): Promise<boolean> {
  const info = await stat(candidatePath);
  return info.isDirectory();
}

async function defaultQueryWindowsRegistry(
  key: string,
  valueName: string,
): Promise<string | null> {
  const { stdout } = await execAsync(
    `chcp 65001>nul 2>nul & reg.exe query "${key}" /v "${valueName}"`,
    { encoding: 'utf8', timeout: 3000, windowsHide: true },
  );

  const escapedValueName = valueName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`${escapedValueName}\\s+REG_\\w+\\s+(.+)`, 'i');
  const match = stdout.match(pattern);
  if (!match?.[1]) {
    return null;
  }

  return match[1].trim();
}

async function checkDirectorySafely(
  candidatePath: string,
  directoryExists: (candidate: string) => Promise<boolean>,
): Promise<boolean> {
  try {
    return await directoryExists(candidatePath);
  } catch (error) {
    const code = getErrorCode(error);
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      console.warn(
        `[agy-wallpaper] Failed to check Steam directory "${candidatePath}":`,
        error,
      );
    }

    return false;
  }
}

async function findWindowsSteamPath(
  env: NodeJS.ProcessEnv,
  queryWindowsRegistry: (key: string, valueName: string) => Promise<string | null>,
  directoryExists: (candidatePath: string) => Promise<boolean>,
): Promise<string | null> {
  for (const entry of WINDOWS_STEAM_REGISTRY_KEYS) {
    let rawValue: string | null = null;
    try {
      rawValue = await queryWindowsRegistry(entry.key, entry.valueName);
    } catch (error) {
      const code = getErrorCode(error);
      // reg.exe exits with code 1 when the registry key or value does not exist (Steam not installed).
      if (code !== 1) {
        console.warn(
          `[agy-wallpaper] Failed to query Windows registry "${entry.key}\\${entry.valueName}":`,
          error,
        );
      }
      continue;
    }

    if (!rawValue) {
      continue;
    }

    const normalizedPath = path.win32.normalize(rawValue.replace(/\//g, '\\'));
    if (await checkDirectorySafely(normalizedPath, directoryExists)) {
      return normalizedPath;
    }
  }

  const fallbackCandidates = [
    env['ProgramFiles(x86)'] ? path.win32.join(env['ProgramFiles(x86)'], 'Steam') : null,
    env['ProgramFiles'] ? path.win32.join(env['ProgramFiles'], 'Steam') : null,
    'C:\\Program Files (x86)\\Steam',
    'C:\\Steam',
    'D:\\Steam',
  ];

  for (const candidate of fallbackCandidates) {
    if (candidate && (await checkDirectorySafely(candidate, directoryExists))) {
      return candidate;
    }
  }

  return null;
}

async function findMacosSteamPath(
  homeDir: string,
  directoryExists: (candidatePath: string) => Promise<boolean>,
): Promise<string | null> {
  const candidate = path.posix.join(homeDir, 'Library', 'Application Support', 'Steam');
  if (await checkDirectorySafely(candidate, directoryExists)) {
    return candidate;
  }

  return null;
}

async function findLinuxSteamPath(
  homeDir: string,
  directoryExists: (candidatePath: string) => Promise<boolean>,
): Promise<string | null> {
  const candidates = [
    path.posix.join(homeDir, '.local', 'share', 'Steam'),
    path.posix.join(homeDir, '.steam', 'steam'),
    path.posix.join(
      homeDir,
      '.var',
      'app',
      'com.valvesoftware.Steam',
      '.local',
      'share',
      'Steam',
    ),
  ];

  for (const candidate of candidates) {
    if (await checkDirectorySafely(candidate, directoryExists)) {
      return candidate;
    }
  }

  return null;
}

export async function findSteamInstallPath(
  options: FindSteamInstallPathOptions = {},
): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();
  const env = options.env ?? process.env;
  const queryWindowsRegistry = options.queryWindowsRegistry ?? defaultQueryWindowsRegistry;
  const directoryExists = options.directoryExists ?? defaultDirectoryExists;

  switch (platform) {
    case 'win32':
      return findWindowsSteamPath(env, queryWindowsRegistry, directoryExists);
    case 'darwin':
      return findMacosSteamPath(homeDir, directoryExists);
    case 'linux':
      return findLinuxSteamPath(homeDir, directoryExists);
    default:
      return null;
  }
}
