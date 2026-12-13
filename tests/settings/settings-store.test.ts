import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GLOBAL_SETTINGS,
  createSettingsStore,
  sanitizeGlobalSettingsPatch,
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

describe('sanitizeGlobalSettingsPatch', () => {
  it('clamps numeric bounds, ignores unknown fields, and rejects invalid ports', () => {
    const patch = sanitizeGlobalSettingsPatch({
      enabled: false,
      activeWallpaperId: '  steam:1001  ',
      panelOverlay: 0.99,
      cdpPort: 80,
      // Legacy per-wallpaper fields in Phase 1 settings.json must be ignored cleanly.
      darkness: 0.8,
      blurPx: 12,
    });

    expect(patch).toEqual({
      enabled: false,
      activeWallpaperId: 'steam:1001',
      panelOverlay: 0.85,
    });

    expect(sanitizeGlobalSettingsPatch({ cdpPort: 9223.5, activeWallpaperId: '   ' })).toEqual({});
    expect(sanitizeGlobalSettingsPatch({ cdpPort: 9223, activeWallpaperId: null })).toEqual({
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
    expect(initial).toEqual(DEFAULT_GLOBAL_SETTINGS);

    const updated = await store.update({
      activeWallpaperId: 'local:witch',
      panelOverlay: 0.6,
      cdpPort: 9223,
    });

    expect(updated).toEqual({
      ...DEFAULT_GLOBAL_SETTINGS,
      activeWallpaperId: 'local:witch',
      panelOverlay: 0.6,
      cdpPort: 9223,
    });

    const reloaded = await store.load();
    expect(reloaded).toEqual(updated);

    const savedJson = JSON.parse(await readFile(filePath, 'utf8'));
    expect(savedJson).toEqual(updated);

    const resetResult = await store.reset();
    expect(resetResult).toEqual(DEFAULT_GLOBAL_SETTINGS);
  });

  it('warns and falls back to defaults when settings.json is corrupted', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dir = await createTempDir();
    const filePath = path.join(dir, 'settings.json');
    await writeFile(filePath, '{ broken json', 'utf8');

    const store = createSettingsStore(filePath);
    const loaded = await store.load();

    expect(loaded).toEqual(DEFAULT_GLOBAL_SETTINGS);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent updates so disjoint field patches do not overwrite each other', async () => {
    const dir = await createTempDir();
    const filePath = path.join(dir, 'settings.json');
    const store = createSettingsStore(filePath);

    await Promise.all([
      store.update({ enabled: false }),
      store.update({ panelOverlay: 0.7 }),
      store.update({ activeWallpaperId: 'steam:123', cdpPort: 9333 }),
    ]);

    const finalSettings = await store.load();
    expect(finalSettings.enabled).toBe(false);
    expect(finalSettings.panelOverlay).toBe(0.7);
    expect(finalSettings.activeWallpaperId).toBe('steam:123');
    expect(finalSettings.cdpPort).toBe(9333);
  });
});
