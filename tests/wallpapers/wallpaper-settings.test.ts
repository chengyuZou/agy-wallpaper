import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_WALLPAPER_ITEM_SETTINGS,
  createWallpaperItemSettingsStore,
  sanitizeWallpaperItemSettingsPatch,
} from '../../src/wallpapers/index.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-wallpaper-item-settings-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('sanitizeWallpaperItemSettingsPatch', () => {
  it('clamps numeric bounds and ignores invalid fields', () => {
    expect(
      sanitizeWallpaperItemSettingsPatch({
        darkness: 1.5,
        blurPx: 99,
        muted: false,
        volume: -0.2,
        unknown: 'ignored',
      }),
    ).toEqual({
      darkness: 1,
      blurPx: 20,
      muted: false,
      volume: 0,
    });
  });
});

describe('createWallpaperItemSettingsStore', () => {
  it('creates lazy per-ID files only for non-default settings and deletes them when reset', async () => {
    const rootDir = await createTempDir();
    const settingsDir = path.join(rootDir, 'wallpaper-settings');
    const store = createWallpaperItemSettingsStore(settingsDir);

    expect(await store.getForWallpaper('steam:100')).toEqual(DEFAULT_WALLPAPER_ITEM_SETTINGS);
    expect((await store.loadAll()).size).toBe(0);

    // Updating two different wallpapers writes two independent files.
    const [updatedA, updatedB] = await Promise.all([
      store.updateForWallpaper('steam:100', { darkness: 0.8, blurPx: 6 }),
      store.updateForWallpaper('local:abc', { muted: false, volume: 0.9 }),
    ]);

    expect(updatedA).toEqual({
      ...DEFAULT_WALLPAPER_ITEM_SETTINGS,
      darkness: 0.8,
      blurPx: 6,
    });
    expect(updatedB).toEqual({
      ...DEFAULT_WALLPAPER_ITEM_SETTINGS,
      muted: false,
      volume: 0.9,
    });

    const files = await readdir(settingsDir);
    expect(files).toHaveLength(2);

    // Fresh store instance reloads both overrides from disk.
    const reloadedStore = createWallpaperItemSettingsStore(settingsDir);
    expect(await reloadedStore.getForWallpaper('steam:100')).toEqual(updatedA);
    expect(await reloadedStore.getForWallpaper('local:abc')).toEqual(updatedB);

    // Restoring defaults removes that wallpaper's file from disk.
    const resetA = await reloadedStore.resetForWallpaper('steam:100');
    expect(resetA).toEqual(DEFAULT_WALLPAPER_ITEM_SETTINGS);
    expect(await readdir(settingsDir)).toHaveLength(1);

    // Updating back to defaults via updateForWallpaper also removes the file.
    await reloadedStore.updateForWallpaper('local:abc', DEFAULT_WALLPAPER_ITEM_SETTINGS);
    expect(await readdir(settingsDir)).toHaveLength(0);
  });

  it('serializes concurrent patches for the same wallpaper ID and deletes cleanly on deleteForWallpaper', async () => {
    const rootDir = await createTempDir();
    const settingsDir = path.join(rootDir, 'wallpaper-settings');
    const store = createWallpaperItemSettingsStore(settingsDir);

    await Promise.all([
      store.updateForWallpaper('steam:200', { darkness: 0.6 }),
      store.updateForWallpaper('steam:200', { blurPx: 10 }),
      store.updateForWallpaper('steam:200', { muted: false, volume: 0.75 }),
    ]);

    expect(await store.getForWallpaper('steam:200')).toEqual({
      darkness: 0.6,
      blurPx: 10,
      muted: false,
      volume: 0.75,
    });

    await store.deleteForWallpaper('steam:200');
    expect(await store.getForWallpaper('steam:200')).toEqual(DEFAULT_WALLPAPER_ITEM_SETTINGS);
    expect(await readdir(settingsDir)).toEqual([]);
  });
});
