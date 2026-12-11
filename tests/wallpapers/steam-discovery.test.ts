import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  WALLPAPER_ENGINE_APP_ID,
  findSteamInstallPath,
  parseLibraryFoldersVdf,
  scanSteamWorkshopWallpapers,
} from '../../src/wallpapers/index.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-wallpaper-steam-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('findSteamInstallPath', () => {
  it('reads SteamPath from Windows registry first', async () => {
    const steamPath = await findSteamInstallPath({
      platform: 'win32',
      queryWindowsRegistry: async (key, valueName) => {
        if (key === 'HKCU\\Software\\Valve\\Steam' && valueName === 'SteamPath') {
          return 'd:/Steam';
        }
        return null;
      },
      directoryExists: async (candidate) => candidate === 'd:\\Steam',
    });

    expect(steamPath).toBe('d:\\Steam');
  });

  it('warns and continues to fallback paths when a Windows registry query throws unexpectedly', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const steamPath = await findSteamInstallPath({
      platform: 'win32',
      env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' },
      queryWindowsRegistry: async () => {
        const timeoutError = Object.assign(new Error('reg.exe timed out'), { code: 'ETIMEDOUT' });
        throw timeoutError;
      },
      directoryExists: async (candidate) => candidate === 'C:\\Program Files (x86)\\Steam',
    });

    expect(steamPath).toBe('C:\\Program Files (x86)\\Steam');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('checks standard macOS and Linux Steam directories', async () => {
    const macPath = await findSteamInstallPath({
      platform: 'darwin',
      homeDir: '/Users/alice',
      directoryExists: async (candidate) =>
        candidate === '/Users/alice/Library/Application Support/Steam',
    });
    expect(macPath).toBe('/Users/alice/Library/Application Support/Steam');

    const linuxPath = await findSteamInstallPath({
      platform: 'linux',
      homeDir: '/home/alice',
      directoryExists: async (candidate) => candidate === '/home/alice/.local/share/Steam',
    });
    expect(linuxPath).toBe('/home/alice/.local/share/Steam');
  });
});

describe('parseLibraryFoldersVdf', () => {
  it('parses modern VDF paths without misreading numeric app entries inside apps blocks', () => {
    const modernVdf = `
"libraryfolders"
{
  "0"
  {
    "path" "C:\\\\Program Files (x86)\\\\Steam"
    "apps"
    {
      "431960" "123456789"
    }
  }
  "1"
  {
    "path" "D:\\\\SteamLibrary"
    "apps"
    {
      "730" "987654321"
    }
  }
}
`;

    const folders = parseLibraryFoldersVdf(modernVdf, 'c:\\program files (x86)\\steam\\', {
      caseInsensitive: true,
    });

    expect(folders).toEqual([
      path.normalize('c:\\program files (x86)\\steam\\'),
      path.normalize('D:\\SteamLibrary'),
    ]);
  });

  it('parses pre-2021 legacy numeric library entries and preserves primarySteamPath', () => {
    const legacyVdf = `
"LibraryFolders"
{
  "TimeNextStatsReport" "1620000000"
  "1" "D:\\\\SteamLibrary"
  "2" "E:\\\\Games\\\\Steam"
}
`;

    const folders = parseLibraryFoldersVdf(legacyVdf, 'C:\\Program Files (x86)\\Steam', {
      caseInsensitive: true,
    });

    expect(folders).toEqual([
      path.normalize('C:\\Program Files (x86)\\Steam'),
      path.normalize('D:\\SteamLibrary'),
      path.normalize('E:\\Games\\Steam'),
    ]);
  });
});

describe('scanSteamWorkshopWallpapers', () => {
  it('scans video and web items, skips scene/application, warns on invalid projects, and deduplicates across drives', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const driveC = await createTempDir();
    const driveD = await createTempDir();

    const workshopC = path.join(driveC, 'steamapps', 'workshop', 'content', WALLPAPER_ENGINE_APP_ID);
    const workshopD = path.join(driveD, 'steamapps', 'workshop', 'content', WALLPAPER_ENGINE_APP_ID);

    const videoDirC = path.join(workshopC, '1001');
    await mkdir(videoDirC, { recursive: true });
    await writeFile(path.join(videoDirC, 'snow.mp4'), 'video-bytes');
    await writeFile(path.join(videoDirC, 'preview.jpg'), 'preview-bytes');
    await writeFile(
      path.join(videoDirC, 'project.json'),
      `\uFEFF${JSON.stringify({
        title: 'Snow Night',
        type: 'video',
        file: 'snow.mp4',
        preview: 'preview.jpg',
      })}`,
    );

    // Duplicate workshop ID left over on another drive should be ignored.
    const duplicateVideoDirD = path.join(workshopD, '1001');
    await mkdir(duplicateVideoDirD, { recursive: true });
    await writeFile(path.join(duplicateVideoDirD, 'snow.mp4'), 'duplicate-bytes');
    await writeFile(
      path.join(duplicateVideoDirD, 'project.json'),
      JSON.stringify({
        title: 'Duplicate Snow Night',
        type: 'video',
        file: 'snow.mp4',
      }),
    );

    const webDirD = path.join(workshopD, '2002');
    await mkdir(path.join(webDirD, 'dist'), { recursive: true });
    await writeFile(path.join(webDirD, 'dist', 'index.html'), '<html></html>');
    await writeFile(
      path.join(webDirD, 'project.json'),
      JSON.stringify({
        title: 'Clock Web',
        type: 'web',
        file: 'dist/index.html',
      }),
    );

    // Scene wallpapers must be skipped quietly in Phase 1.
    const sceneDirD = path.join(workshopD, '3003');
    await mkdir(sceneDirD, { recursive: true });
    await writeFile(path.join(sceneDirD, 'scene.pkg'), 'pkg-bytes');
    await writeFile(
      path.join(sceneDirD, 'project.json'),
      JSON.stringify({ title: 'Scene Item', type: 'scene', file: 'scene.json' }),
    );

    // Path traversal attempts in project.json must be rejected with a warning.
    const escapeDirD = path.join(workshopD, '4004');
    await mkdir(escapeDirD, { recursive: true });
    await writeFile(path.join(workshopD, 'outside.mp4'), 'outside');
    await writeFile(
      path.join(escapeDirD, 'project.json'),
      JSON.stringify({ title: 'Escape', type: 'video', file: '../outside.mp4' }),
    );

    const items = await scanSteamWorkshopWallpapers([driveC, driveD]);

    expect(items).toEqual([
      {
        id: 'steam:2002',
        source: 'steam',
        mediaType: 'web',
        title: 'Clock Web',
        rootDir: path.resolve(webDirD),
        entryHtmlFile: 'dist/index.html',
        previewImagePath: null,
      },
      {
        id: 'steam:1001',
        source: 'steam',
        mediaType: 'video',
        title: 'Snow Night',
        fileName: 'snow.mp4',
        filePath: path.join(videoDirC, 'snow.mp4'),
        previewImagePath: path.join(videoDirC, 'preview.jpg'),
      },
    ]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});
