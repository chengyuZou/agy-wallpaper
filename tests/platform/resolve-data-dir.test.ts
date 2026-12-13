import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDataDir } from '../../src/platform/resolve-data-dir.js';
import { resolveSettingsFilePath } from '../../src/settings/index.js';
import { resolveLocalWallpapersDir } from '../../src/wallpapers/index.js';

describe('resolveDataDir', () => {
  it('resolves Windows data dir from LOCALAPPDATA or home fallback', () => {
    expect(
      resolveDataDir({
        platform: 'win32',
        homeDir: 'C:\\Users\\Alice',
        env: { LOCALAPPDATA: 'D:\\LocalData' },
      }),
    ).toBe('D:\\LocalData\\agy-wallpaper');

    expect(
      resolveDataDir({
        platform: 'win32',
        homeDir: 'C:\\Users\\Alice',
        env: {},
      }),
    ).toBe('C:\\Users\\Alice\\AppData\\Local\\agy-wallpaper');
  });

  it('resolves macOS and Linux data dirs', () => {
    expect(
      resolveDataDir({
        platform: 'darwin',
        homeDir: '/Users/alice',
        env: {},
      }),
    ).toBe('/Users/alice/Library/Application Support/agy-wallpaper');

    expect(
      resolveDataDir({
        platform: 'linux',
        homeDir: '/home/alice',
        env: { XDG_DATA_HOME: '/mnt/data' },
      }),
    ).toBe('/mnt/data/agy-wallpaper');

    expect(
      resolveDataDir({
        platform: 'linux',
        homeDir: '/home/alice',
        env: {},
      }),
    ).toBe('/home/alice/.local/share/agy-wallpaper');

    expect(resolveLocalWallpapersDir('/data/agy-wallpaper')).toBe(
      path.join('/data/agy-wallpaper', 'wallpapers'),
    );
    expect(resolveSettingsFilePath('/data/agy-wallpaper')).toBe(
      path.join('/data/agy-wallpaper', 'settings.json'),
    );
  });
});
