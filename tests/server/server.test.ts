import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CdpWatcherStatus } from '../../src/cdp/index.js';
import { parseHttpRange, startWallpaperServer } from '../../src/server/index.js';
import type { WallpaperServer } from '../../src/server/index.js';
import { DEFAULT_WALLPAPER_SETTINGS, createSettingsStore } from '../../src/settings/index.js';
import type { WallpaperSettings } from '../../src/settings/index.js';
import {
  PROJECT_JSON_FILE_NAME,
  createWallpaperCollection,
} from '../../src/wallpapers/index.js';

const tempDirs: string[] = [];
const runningServers: WallpaperServer[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-wallpaper-server-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const server = runningServers.pop();
    if (server) {
      await server.close();
    }
  }

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('parseHttpRange', () => {
  it('caps open-ended ranges, parses explicit and suffix ranges, and rejects invalid ranges', () => {
    expect(parseHttpRange('bytes=0-', 10_000_000, 4_000_000)).toEqual({
      start: 0,
      end: 3_999_999,
    });
    expect(parseHttpRange('bytes=10-25', 100)).toEqual({ start: 10, end: 25 });
    expect(parseHttpRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseHttpRange('bytes=200-', 100)).toBeNull();
    expect(parseHttpRange('bytes=50-20', 100)).toBeNull();
    expect(parseHttpRange('items=0-5', 100)).toBeNull();
  });
});

describe('startWallpaperServer', () => {
  it('serves status, settings sync, wallpaper CRUD, media Range streams, and static UI', async () => {
    const rootDir = await createTempDir();
    const localWallpapersDir = path.join(rootDir, 'wallpapers');
    const sourceDir = path.join(rootDir, 'source');
    const uiDistDir = path.join(rootDir, 'ui-dist');
    const settingsFilePath = path.join(rootDir, 'settings.json');

    await mkdir(sourceDir, { recursive: true });
    await mkdir(uiDistDir, { recursive: true });
    await writeFile(path.join(uiDistDir, 'index.html'), '<h1>AGY Panel</h1>', 'utf8');

    const sourceVideo = path.join(sourceDir, 'snow.mp4');
    await writeFile(sourceVideo, '0123456789abcdef', 'utf8');

    const webSourceDir = path.join(sourceDir, 'clock');
    await mkdir(webSourceDir, { recursive: true });
    await writeFile(path.join(webSourceDir, 'index.html'), '<script src="app.js"></script>');
    await writeFile(path.join(webSourceDir, 'app.js'), 'console.log(1);');
    await writeFile(
      path.join(webSourceDir, PROJECT_JSON_FILE_NAME),
      JSON.stringify({ title: 'Clock', type: 'web', file: 'index.html' }),
    );

    const syncedSettings: WallpaperSettings[] = [];
    const updatedPorts: number[] = [];
    const cdpStatus: CdpWatcherStatus = {
      state: 'connected',
      cdpPort: 9222,
      connectedWindowCount: 1,
      lastError: null,
    };

    const server = await startWallpaperServer({
      port: 0,
      wallpapers: createWallpaperCollection({
        localWallpapersDir,
        resolveSteamLibraryPaths: async () => [],
      }),
      settingsStore: createSettingsStore(settingsFilePath),
      getCdpStatus: () => cdpStatus,
      syncToWindows: async (settings) => {
        syncedSettings.push(settings);
      },
      updateCdpPort: async (nextPort) => {
        updatedPorts.push(nextPort);
      },
      uiDistDir,
    });
    runningServers.push(server);

    // 1. Static UI & status route.
    const uiRes = await fetch(`${server.baseUrl}/`);
    expect(uiRes.status).toBe(200);
    expect(await uiRes.text()).toBe('<h1>AGY Panel</h1>');

    const statusRes = await fetch(`${server.baseUrl}/api/status`);
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual(cdpStatus);

    // 2. Import via JSON path list + raw file upload.
    const batchImportRes = await fetch(`${server.baseUrl}/api/wallpapers/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: [sourceVideo, webSourceDir] }),
    });
    expect(batchImportRes.status).toBe(200);
    const batchJson = (await batchImportRes.json()) as {
      imported: Array<{ id: string; mediaType: string; entryUrl: string }>;
      failed: unknown[];
    };
    expect(batchJson.failed).toEqual([]);
    expect(batchJson.imported).toHaveLength(2);

    const uploadRes = await fetch(`${server.baseUrl}/api/wallpapers/import`, {
      method: 'POST',
      headers: { 'X-Filename': encodeURIComponent('witch.png') },
      body: 'png-bytes',
    });
    expect(uploadRes.status).toBe(201);

    const videoItem = batchJson.imported.find((item) => item.mediaType === 'video')!;
    const webItem = batchJson.imported.find((item) => item.mediaType === 'web')!;

    // 3. Media 200, 304 ETag, 206 Range, 416 invalid Range, and web sub-file.
    const fullMediaRes = await fetch(`${server.baseUrl}${videoItem.entryUrl}`);
    expect(fullMediaRes.status).toBe(200);
    expect(await fullMediaRes.text()).toBe('0123456789abcdef');
    const etag = fullMediaRes.headers.get('etag')!;
    expect(etag).toBeTruthy();

    const notModifiedRes = await fetch(`${server.baseUrl}${videoItem.entryUrl}`, {
      headers: { 'If-None-Match': etag },
    });
    expect(notModifiedRes.status).toBe(304);

    const rangeRes = await fetch(`${server.baseUrl}${videoItem.entryUrl}`, {
      headers: { Range: 'bytes=4-9' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe('bytes 4-9/16');
    expect(await rangeRes.text()).toBe('456789');

    const badRangeRes = await fetch(`${server.baseUrl}${videoItem.entryUrl}`, {
      headers: { Range: 'bytes=99-120' },
    });
    expect(badRangeRes.status).toBe(416);

    const webAssetRes = await fetch(
      `${server.baseUrl}/media/${encodeURIComponent(webItem.id)}/files/app.js`,
    );
    expect(webAssetRes.status).toBe(200);
    expect(await webAssetRes.text()).toBe('console.log(1);');

    // 4. Settings PATCH validates JSON object, triggers syncToWindows and updateCdpPort.
    const invalidJsonRes = await fetch(`${server.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: 'not-json',
    });
    expect(invalidJsonRes.status).toBe(400);

    const arrayBodyRes = await fetch(`${server.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: '[]',
    });
    expect(arrayBodyRes.status).toBe(400);

    const patchRes = await fetch(`${server.baseUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        activeWallpaperId: videoItem.id,
        darkness: 0.7,
        cdpPort: 9223,
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(updatedPorts).toEqual([9223]);
    expect(syncedSettings[0]?.activeWallpaperId).toBe(videoItem.id);

    // 5. Rename & delete active wallpaper clears activeWallpaperId and syncs again.
    const renameRes = await fetch(
      `${server.baseUrl}/api/wallpapers/${encodeURIComponent(videoItem.id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Winter Snow' }),
      },
    );
    expect(renameRes.status).toBe(200);

    const deleteRes = await fetch(
      `${server.baseUrl}/api/wallpapers/${encodeURIComponent(videoItem.id)}`,
      { method: 'DELETE' },
    );
    expect(deleteRes.status).toBe(200);
    expect(syncedSettings.at(-1)?.activeWallpaperId).toBeNull();

    // 6. Reset settings restores defaults.
    const resetRes = await fetch(`${server.baseUrl}/api/settings/reset`, {
      method: 'POST',
    });
    expect(resetRes.status).toBe(200);
    expect(await resetRes.json()).toEqual(DEFAULT_WALLPAPER_SETTINGS);
  });
});
