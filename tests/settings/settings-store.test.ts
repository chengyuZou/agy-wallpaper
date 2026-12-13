import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_WALLPAPER_SETTINGS,
  createSettingsStore,
  sanitizeSettingsPatch,
} from '../../src/settings/index.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-wallpaper-settings-test-'));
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

describe('sanitizeSettingsPatch', () => {
  it('clamps numeric bounds and ignores invalid types or ports', () => {
    const patch = sanitizeSettingsPatch({
      enabled: false,
      activeWallpaperId: '  steam:1001  ',
      darkness: 1.8,
      panelOverlay: 0.99,
      blurPx: 40,
      muted: false,
      volume: -0.5,
      cdpPort: 80,
    });

    expect(patch).toEqual({
      enabled: false,
      activeWallpaperId: 'steam:1001',
      darkness: 1,
      panelOverlay: 0.85,
      blurPx: 20,
      muted: false,
      volume: 0,
    });

    expect(sanitizeSettingsPatch({ cdpPort: 9223.5, activeWallpaperId: '   ' })).toEqual({});
    expect(sanitizeSettingsPatch({ cdpPort: 9223, activeWallpaperId: null })).toEqual({
      cdpPort: 9223,
      activeWallpaperId: null,
    });
  });
});

describe('createSettingsStore', () => {
  it('returns defaults when missing, persists partial updates, and resets cleanly', async () => {
    const dir = await createTempDir();
    const filePath = path.join(dir, 'settings.json');
    const store = createSettingsStore(filePath);

    const initial = await store.load();
    expect(initial).toEqual(DEFAULT_WALLPAPER_SETTINGS);

    const updated = await store.update({
      activeWallpaperId: 'local:witch',
      darkness: 0.6,
      blurPx: 8,
    });

    expect(updated).toEqual({
      ...DEFAULT_WALLPAPER_SETTINGS,
      activeWallpaperId: 'local:witch',
      darkness: 0.6,
      blurPx: 8,
    });

    const reloaded = await store.load();
    expect(reloaded).toEqual(updated);

    const savedJson = JSON.parse(await readFile(filePath, 'utf8'));
    expect(savedJson).toEqual(updated);

    const resetResult = await store.reset();
    expect(resetResult).toEqual(DEFAULT_WALLPAPER_SETTINGS);
  });

  it('warns and falls back to defaults when settings.json is corrupted', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = await createTempDir();
    const filePath = path.join(dir, 'settings.json');
    await writeFile(filePath, '{ broken json', 'utf8');

    const store = createSettingsStore(filePath);
    const loaded = await store.load();

    expect(loaded).toEqual(DEFAULT_WALLPAPER_SETTINGS);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent updates so disjoint field patches do not overwrite each other', async () => {
    const dir = await createTempDir();
    const filePath = path.join(dir, 'settings.json');
    const store = createSettingsStore(filePath);

    await Promise.all([
      store.update({ darkness: 0.7 }),
      store.update({ blurPx: 12 }),
      store.update({ muted: false, volume: 0.8 }),
    ]);

    const finalSettings = await store.load();
    expect(finalSettings.darkness).toBe(0.7);
    expect(finalSettings.blurPx).toBe(12);
    expect(finalSettings.muted).toBe(false);
    expect(finalSettings.volume).toBe(0.8);
  });
});
