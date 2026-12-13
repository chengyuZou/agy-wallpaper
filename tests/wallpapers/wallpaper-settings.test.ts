import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_WALLPAPER_ITEM_SETTINGS,
  createWallpaperItemSettingsStore,
  mergeWallpaperItemSettings,
  sanitizeWallpaperItemSettingsPatch,
} from '../../src/wallpapers/index.js';
import type { WallpaperProperty } from '../../src/wallpapers/index.js';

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
        properties: {
          speed: 2,
          showClock: false,
          ignoredNested: { a: 1 },
          ignoredNaN: Number.NaN,
          __proto__: 'evil',
        },
        unknown: 'ignored',
      }),
    ).toEqual({
      darkness: 1,
      blurPx: 20,
      muted: false,
      volume: 0,
      properties: {
        speed: 2,
        showClock: false,
      },
    });
  });
});

describe('mergeWallpaperItemSettings with customProperties', () => {
  const sampleCustomProperties: readonly WallpaperProperty[] = [
    { key: 'speed', label: 'Speed', order: 1, type: 'slider', min: 0, max: 5, step: 0.1, defaultValue: 1 },
    { key: 'showHud', label: 'Show HUD', order: 2, type: 'bool', defaultValue: true },
    {
      key: 'theme',
      label: 'Theme',
      order: 3,
      type: 'combo',
      options: [
        { label: 'Day', value: 'day' },
        { label: 'Night', value: 'night' },
      ],
      defaultValue: 'day',
    },
    { key: 'accent', label: 'Accent', order: 4, type: 'color', defaultValue: '1 1 1' },
    { key: 'greeting', label: 'Greeting', order: 5, type: 'textinput', defaultValue: '' },
  ];

  it('validates against customProperties, keeps untouched overrides, and drops keys restored to defaultValue', () => {
    const first = mergeWallpaperItemSettings(
      { properties: { speed: 9, showHud: false, theme: 'night', accent: '2 -0.5 0.5', unknown: 123 } },
      DEFAULT_WALLPAPER_ITEM_SETTINGS,
      sampleCustomProperties,
    );
    expect(first.properties).toEqual({
      speed: 5,
      showHud: false,
      theme: 'night',
      accent: '1 0 0.5',
    });

    // Updating one key leaves other keys intact, and setting a key back to defaultValue removes it.
    const second = mergeWallpaperItemSettings(
      { properties: { speed: 1, greeting: 'Hi', theme: 'invalid-option' } },
      first,
      sampleCustomProperties,
    );
    expect(second.properties).toEqual({
      showHud: false,
      theme: 'night',
      accent: '1 0 0.5',
      greeting: 'Hi',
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
      store.updateForWallpaper('steam:200', { properties: { speed: 2 } }),
      store.updateForWallpaper('steam:200', { properties: { label: 'Live' } }),
    ]);

    expect(await store.getForWallpaper('steam:200')).toEqual({
      darkness: 0.6,
      blurPx: 10,
      muted: false,
      volume: 0.75,
      properties: { speed: 2, label: 'Live' },
    });

    await store.deleteForWallpaper('steam:200');
    expect(await store.getForWallpaper('steam:200')).toEqual(DEFAULT_WALLPAPER_ITEM_SETTINGS);
    expect(await readdir(settingsDir)).toEqual([]);
  });

  it('persists custom properties across reloads and removes the file once reverted to defaults', async () => {
    const rootDir = await createTempDir();
    const settingsDir = path.join(rootDir, 'wallpaper-settings');
    const customProperties: readonly WallpaperProperty[] = [
      { key: 'speed', label: 'Speed', order: 1, type: 'slider', min: 0, max: 3, step: 0.1, defaultValue: 1 },
    ];
    const store = createWallpaperItemSettingsStore(settingsDir);

    const updated = await store.updateForWallpaper(
      'steam:300',
      { properties: { speed: 2.5 } },
      customProperties,
    );
    expect(updated.properties).toEqual({ speed: 2.5 });
    expect(await readdir(settingsDir)).toHaveLength(1);

    const reloaded = createWallpaperItemSettingsStore(settingsDir);
    expect((await reloaded.getForWallpaper('steam:300')).properties).toEqual({ speed: 2.5 });

    // Returning the single overridden property to its defaultValue drops the override file.
    const reverted = await reloaded.updateForWallpaper(
      'steam:300',
      { properties: { speed: 1 } },
      customProperties,
    );
    expect(reverted).toEqual(DEFAULT_WALLPAPER_ITEM_SETTINGS);
    expect(await readdir(settingsDir)).toEqual([]);
  });
});
