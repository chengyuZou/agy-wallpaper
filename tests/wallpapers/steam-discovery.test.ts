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
});

describe('scanSteamWorkshopWallpapers', () => {
  it('scans video, web, and scene items, skips application, warns on invalid projects, and deduplicates across drives', async () => {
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

    // Packaged scene wallpapers are scanned alongside video and web items.
    const sceneDirD = path.join(workshopD, '3003');
    await mkdir(sceneDirD, { recursive: true });
    const pkgVersion = Buffer.from('PKGV0001', 'utf8');
    const pkgEntryPath = Buffer.from('scene.json', 'utf8');
    const pkgPayload = Buffer.from('{"objects":[]}', 'utf8');
    const pkgHeader = Buffer.alloc(4 + pkgVersion.length + 4 + 4 + pkgEntryPath.length + 8);
    let offset = 0;
    pkgHeader.writeInt32LE(pkgVersion.length, offset);
    offset += 4;
    pkgVersion.copy(pkgHeader, offset);
    offset += pkgVersion.length;
    pkgHeader.writeInt32LE(1, offset);
    offset += 4;
    pkgHeader.writeInt32LE(pkgEntryPath.length, offset);
    offset += 4;
    pkgEntryPath.copy(pkgHeader, offset);
    offset += pkgEntryPath.length;
    pkgHeader.writeInt32LE(0, offset);
    offset += 4;
    pkgHeader.writeInt32LE(pkgPayload.length, offset);
    await writeFile(path.join(sceneDirD, 'scene.pkg'), Buffer.concat([pkgHeader, pkgPayload]));
    await writeFile(
      path.join(sceneDirD, 'project.json'),
      JSON.stringify({ title: 'Scene Item', type: 'scene', file: 'scene.json' }),
    );

    // Unsupported application wallpapers must be skipped quietly.
    const appDirD = path.join(workshopD, '5005');
    await mkdir(appDirD, { recursive: true });
    await writeFile(path.join(appDirD, 'app.exe'), 'exe');
    await writeFile(
      path.join(appDirD, 'project.json'),
      JSON.stringify({ title: 'App Item', type: 'application', file: 'app.exe' }),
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
        htmlFile: 'dist/index.html',
        previewImagePath: null,
        customProperties: [],
      },
      {
        id: 'steam:3003',
        source: 'steam',
        mediaType: 'scene',
        title: 'Scene Item',
        pkgFilePath: path.resolve(path.join(sceneDirD, 'scene.pkg')),
        sceneFile: 'scene.json',
        previewImagePath: null,
        customProperties: [],
      },
      {
        id: 'steam:1001',
        source: 'steam',
        mediaType: 'video',
        title: 'Snow Night',
        filePath: path.join(videoDirC, 'snow.mp4'),
        previewImagePath: path.join(videoDirC, 'preview.jpg'),
      },
    ]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('parses ordered customProperties for web wallpapers, strips HTML labels, and skips schemecolor/display-only entries', async () => {
    const libraryDir = await createTempDir();
    const webDir = path.join(libraryDir, 'steamapps', 'workshop', 'content', WALLPAPER_ENGINE_APP_ID, '2830');
    await mkdir(webDir, { recursive: true });
    await writeFile(path.join(webDir, 'index.html'), '<html></html>');
    await writeFile(
      path.join(webDir, 'project.json'),
      JSON.stringify({
        title: 'Hina',
        type: 'Web',
        file: 'index.html',
        general: {
          properties: {
            schemecolor: {
              order: 0,
              text: 'ui_browse_properties_scheme_color',
              type: 'color',
              value: '1 1 1',
            },
            note: {
              order: 1,
              text: 'Author note only',
              type: 'text',
            },
            bgmvolume: {
              order: 102,
              text: '<b>BGM</b> Volume',
              type: 'slider',
              min: 0,
              max: 1,
              fraction: true,
              value: 0.3,
            },
            skippv: {
              order: 100,
              text: 'Skip Intro',
              type: 'bool',
              value: true,
            },
            texttype: {
              order: 103,
              text: 'Language',
              type: 'combo',
              value: 2,
              options: [
                { label: 'JP', value: 1 },
                { label: '<span>ZH</span>', value: 2 },
              ],
            },
            accent: {
              order: 104,
              text: 'Accent',
              type: 'color',
              value: '0.2 0.5 1.5',
            },
            greeting: {
              index: 105,
              text: 'Greeting',
              type: 'textinput',
              value: 'Sensei',
            },
          },
        },
      }),
    );

    const items = await scanSteamWorkshopWallpapers([libraryDir]);
    expect(items).toHaveLength(1);
    const webItem = items[0];
    expect(webItem?.mediaType).toBe('web');
    if (webItem?.mediaType === 'web') {
      expect(webItem.customProperties).toEqual([
        {
          key: 'skippv',
          label: 'Skip Intro',
          order: 100,
          type: 'bool',
          defaultValue: true,
        },
        {
          key: 'bgmvolume',
          label: 'BGM Volume',
          order: 102,
          type: 'slider',
          min: 0,
          max: 1,
          step: 0.01,
          defaultValue: 0.3,
        },
        {
          key: 'texttype',
          label: 'Language',
          order: 103,
          type: 'combo',
          options: [
            { label: 'JP', value: '1' },
            { label: 'ZH', value: '2' },
          ],
          defaultValue: '2',
        },
        {
          key: 'accent',
          label: 'Accent',
          order: 104,
          type: 'color',
          defaultValue: '0.2 0.5 1',
        },
        {
          key: 'greeting',
          label: 'Greeting',
          order: 105,
          type: 'textinput',
          defaultValue: 'Sensei',
        },
      ]);
    }
  });
});
