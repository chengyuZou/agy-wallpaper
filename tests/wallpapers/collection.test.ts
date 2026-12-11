import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  WALLPAPER_ENGINE_APP_ID,
  createWallpaperCollection,
} from '../../src/wallpapers/index.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-wallpaper-collection-test-'));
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

describe('createWallpaperCollection', () => {
  it('merges local and Steam wallpapers and protects read-only Steam items', async () => {
    const sourceDir = await createTempDir();
    const localWallpapersDir = await createTempDir();
    const steamDrive = await createTempDir();

    const localSource = path.join(sourceDir, 'witch.png');
    await writeFile(localSource, 'png-bytes');

    const steamItemDir = path.join(
      steamDrive,
      'steamapps',
      'workshop',
      'content',
      WALLPAPER_ENGINE_APP_ID,
      '8888',
    );
    await mkdir(steamItemDir, { recursive: true });
    await writeFile(path.join(steamItemDir, 'loop.mp4'), 'mp4-bytes');
    await writeFile(
      path.join(steamItemDir, 'project.json'),
      JSON.stringify({ title: 'Loop Video', type: 'video', file: 'loop.mp4' }),
    );

    const collection = createWallpaperCollection({
      localWallpapersDir,
      resolveSteamLibraryPaths: async () => [steamDrive],
    });

    const imported = await collection.importLocalWallpaper(localSource, 'Witch');

    const allWallpapers = await collection.listWallpapers();
    expect(allWallpapers.map((item) => item.id)).toEqual([imported.id, 'steam:8888']);

    const foundSteam = await collection.findWallpaperById('steam:8888');
    expect(foundSteam?.title).toBe('Loop Video');

    const foundLocal = await collection.findWallpaperById(imported.id);
    expect(foundLocal?.title).toBe('Witch');

    await expect(collection.renameLocalWallpaper('steam:8888', 'Hacked')).rejects.toThrow(
      'Cannot rename read-only wallpaper',
    );
    await expect(collection.deleteLocalWallpaper('steam:8888')).rejects.toThrow(
      'Cannot delete read-only wallpaper',
    );
  });
});
