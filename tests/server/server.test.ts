import { createServer } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CdpStatus, PreviewWallpaperSettingsOverride } from '../../src/cdp/index.js';
import { SidecarAlreadyRunningError, startSidecar } from '../../src/main.js';
import type { SidecarRuntime } from '../../src/main.js';
import {
  SIDECAR_IDENTITY_HEADER,
  SIDECAR_IDENTITY_VALUE,
  parseHttpRange,
  startWallpaperServer,
} from '../../src/server/index.js';
import type { WallpaperServer } from '../../src/server/index.js';
import { DEFAULT_GLOBAL_SETTINGS, createSettingsStore } from '../../src/settings/index.js';
import type { GlobalSettings } from '../../src/settings/index.js';
import {
  DEFAULT_WALLPAPER_ITEM_SETTINGS,
  PROJECT_JSON_FILE_NAME,
  createWallpaperCollection,
} from '../../src/wallpapers/index.js';
import type { WallpaperItemSettings } from '../../src/wallpapers/index.js';

const tempDirs: string[] = [];
const runningServers: WallpaperServer[] = [];
const runningSidecars: SidecarRuntime[] = [];
const runningRawServers: HttpServer[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-wallpaper-server-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (runningSidecars.length > 0) {
    const runtime = runningSidecars.pop();
    if (runtime) {
      await runtime.stop();
    }
  }

  while (runningServers.length > 0) {
    const server = runningServers.pop();
    if (server) {
      await server.close();
    }
  }

  while (runningRawServers.length > 0) {
    const rawServer = runningRawServers.pop();
    if (rawServer) {
      await new Promise<void>((resolve) => {
        rawServer.close(() => resolve());
        rawServer.closeAllConnections();
      });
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
      JSON.stringify({
        title: 'Clock',
        type: 'web',
        file: 'index.html',
        general: {
          properties: {
            speed: { text: 'Speed', type: 'slider', min: 0.5, max: 3, value: 1, fraction: true },
          },
        },
      }),
    );

    const syncedPayloads: Array<{
      settings: GlobalSettings;
      previewWallpaperSettings?: PreviewWallpaperSettingsOverride | undefined;
    }> = [];
    const updatedPorts: number[] = [];
    const cdpStatus: CdpStatus = {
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
      syncToWindows: async (settings, previewWallpaperSettings) => {
        syncedPayloads.push({ settings, previewWallpaperSettings });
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
    expect(statusRes.headers.get(SIDECAR_IDENTITY_HEADER)).toBe(SIDECAR_IDENTITY_VALUE);
    expect(await statusRes.json()).toEqual(cdpStatus);

    const heartbeatController = new AbortController();
    const heartbeatRes = await fetch(`${server.baseUrl}/heartbeat`, {
      headers: { Origin: 'vscode-file://vscode-app' },
      signal: heartbeatController.signal,
    });
    expect(heartbeatRes.status).toBe(200);
    expect(heartbeatRes.headers.get('content-type')).toContain('text/event-stream');
    expect(heartbeatRes.headers.get('access-control-allow-origin')).toBe('*');
    const heartbeatReader = heartbeatRes.body?.getReader();
    const firstChunk = await heartbeatReader?.read();
    expect(new TextDecoder().decode(firstChunk?.value)).toContain('connected');
    heartbeatController.abort();
    await heartbeatReader?.cancel().catch(() => {});

    // 2. Import via JSON path list + raw file upload.
    const batchImportRes = await fetch(`${server.baseUrl}/api/wallpapers/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: [sourceVideo, webSourceDir] }),
    });
    expect(batchImportRes.status).toBe(200);
    const batchJson = (await batchImportRes.json()) as {
      imported: Array<{
        id: string;
        mediaType: string;
        mediaUrl: string;
        settings: WallpaperItemSettings;
        customProperties: unknown[];
      }>;
      failed: unknown[];
    };
    expect(batchJson.failed).toEqual([]);
    expect(batchJson.imported).toHaveLength(2);
    expect(batchJson.imported[0]?.settings).toEqual(DEFAULT_WALLPAPER_ITEM_SETTINGS);

    const uploadRes = await fetch(`${server.baseUrl}/api/wallpapers/import`, {
      method: 'POST',
      headers: { 'X-Filename': encodeURIComponent('witch.png') },
      body: 'png-bytes',
    });
    expect(uploadRes.status).toBe(201);
    const uploadedImage = ((await uploadRes.json()) as {
      wallpaper: { id: string; previewUrl: string | null };
    }).wallpaper;

    const thumbRes = await fetch(
      `${server.baseUrl}/api/wallpapers/${encodeURIComponent(uploadedImage.id)}/preview`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg' },
        body: 'jpeg-thumb-bytes',
      },
    );
    expect(thumbRes.status).toBe(200);
    const previewFetch = await fetch(`${server.baseUrl}${uploadedImage.previewUrl!}`);
    expect(previewFetch.status).toBe(200);
    expect(await previewFetch.text()).toBe('jpeg-thumb-bytes');

    const localDirsBeforeInvalid = await readdir(localWallpapersDir);
    const badExtRes = await fetch(`${server.baseUrl}/api/wallpapers/import`, {
      method: 'POST',
      headers: { 'X-Filename': encodeURIComponent('clip.mkv') },
      body: 'mkv-bytes',
    });
    expect(badExtRes.status).toBe(400);
    expect(await badExtRes.json()).toEqual({
      error: 'Unsupported wallpaper file type: .mkv',
    });

    const emptyUploadRes = await fetch(`${server.baseUrl}/api/wallpapers/import`, {
      method: 'POST',
      headers: { 'X-Filename': encodeURIComponent('empty.png') },
      body: '',
    });
    expect(emptyUploadRes.status).toBe(400);
    expect(await readdir(localWallpapersDir)).toEqual(localDirsBeforeInvalid);

    const videoItem = batchJson.imported.find((item) => item.mediaType === 'video')!;
    const webItem = batchJson.imported.find((item) => item.mediaType === 'web')!;
    expect(videoItem.customProperties).toEqual([]);
    expect(webItem.customProperties).toEqual([
      {
        key: 'speed',
        label: 'Speed',
        order: Number.MAX_SAFE_INTEGER,
        type: 'slider',
        min: 0.5,
        max: 3,
        step: 0.01,
        defaultValue: 1,
      },
    ]);

    // 3. Media 200, 304 ETag, 206 Range, 416 invalid Range, and web sub-file.
    const fullMediaRes = await fetch(`${server.baseUrl}${videoItem.mediaUrl}`);
    expect(fullMediaRes.status).toBe(200);
    expect(fullMediaRes.headers.get('cache-control')).toBe('no-cache');
    expect(await fullMediaRes.text()).toBe('0123456789abcdef');
    const etag = fullMediaRes.headers.get('etag')!;
    expect(etag).toBeTruthy();

    const notModifiedRes = await fetch(`${server.baseUrl}${videoItem.mediaUrl}`, {
      headers: { 'If-None-Match': etag },
    });
    expect(notModifiedRes.status).toBe(304);

    const rangeRes = await fetch(`${server.baseUrl}${videoItem.mediaUrl}`, {
      headers: { Range: 'bytes=4-9' },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get('content-range')).toBe('bytes 4-9/16');
    expect(await rangeRes.text()).toBe('456789');

    const badRangeRes = await fetch(`${server.baseUrl}${videoItem.mediaUrl}`, {
      headers: { Range: 'bytes=99-120' },
    });
    expect(badRangeRes.status).toBe(416);

    const webAssetRes = await fetch(
      `${server.baseUrl}/media/${encodeURIComponent(webItem.id)}/files/app.js`,
    );
    expect(webAssetRes.status).toBe(200);
    expect(await webAssetRes.text()).toBe('console.log(1);');

    const webHtmlRes = await fetch(`${server.baseUrl}${webItem.mediaUrl}`);
    expect(webHtmlRes.status).toBe(200);
    expect(webHtmlRes.headers.get('content-type')).toContain('text/html');
    const webHtml = await webHtmlRes.text();
    expect(webHtml).toContain(`<base href="/media/${encodeURIComponent(webItem.id)}/files/">`);
    expect(webHtml).toContain('agy-wallpaper-properties');
    expect(webHtml).toContain('<script src="app.js"></script>');

    const webEtag = webHtmlRes.headers.get('etag')!;
    expect(webEtag).toBeTruthy();
    const webNotModifiedRes = await fetch(`${server.baseUrl}${webItem.mediaUrl}`, {
      headers: { 'If-None-Match': webEtag },
    });
    expect(webNotModifiedRes.status).toBe(304);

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
        panelOverlay: 0.7,
        cdpPort: 9223,
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(updatedPorts).toEqual([9223]);
    expect(syncedPayloads[0]?.settings.activeWallpaperId).toBe(videoItem.id);

    // Live global panelOverlay preview pushes to windows without persisting to settings.json.
    const previewGlobalRes = await fetch(`${server.baseUrl}/api/settings?preview=true`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ panelOverlay: 0.25 }),
    });
    expect(previewGlobalRes.status).toBe(200);
    expect(syncedPayloads.at(-1)?.settings.panelOverlay).toBe(0.25);

    const persistedAfterPreview = (await (
      await fetch(`${server.baseUrl}/api/settings`)
    ).json()) as GlobalSettings;
    expect(persistedAfterPreview.panelOverlay).toBe(0.7);

    // Per-wallpaper settings: PATCH, live preview, and reset.
    const itemPatchRes = await fetch(
      `${server.baseUrl}/api/wallpapers/${encodeURIComponent(videoItem.id)}/settings`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ darkness: 0.65, blurPx: 8, muted: false, volume: 0.8 }),
      },
    );
    expect(itemPatchRes.status).toBe(200);
    const patchedWallpaper = ((await itemPatchRes.json()) as {
      wallpaper: { settings: WallpaperItemSettings };
    }).wallpaper;
    expect(patchedWallpaper.settings).toEqual({
      darkness: 0.65,
      blurPx: 8,
      muted: false,
      volume: 0.8,
      properties: {},
    });

    const itemPreviewRes = await fetch(
      `${server.baseUrl}/api/wallpapers/${encodeURIComponent(videoItem.id)}/settings?preview=true`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blurPx: 14 }),
      },
    );
    expect(itemPreviewRes.status).toBe(200);
    expect(syncedPayloads.at(-1)?.previewWallpaperSettings).toEqual({
      wallpaperId: videoItem.id,
      settings: {
        darkness: 0.65,
        blurPx: 14,
        muted: false,
        volume: 0.8,
        properties: {},
      },
    });

    // Customize a second wallpaper (including web customProperties) and verify preview clamping & persistence.
    const webPatchRes = await fetch(
      `${server.baseUrl}/api/wallpapers/${encodeURIComponent(webItem.id)}/settings`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ darkness: 0.1, properties: { speed: 99, ignored: true } }),
      },
    );
    expect(webPatchRes.status).toBe(200);
    const patchedWeb = ((await webPatchRes.json()) as {
      wallpaper: { settings: WallpaperItemSettings };
    }).wallpaper;
    expect(patchedWeb.settings.properties).toEqual({ speed: 3 });

    const webPreviewRes = await fetch(
      `${server.baseUrl}/api/wallpapers/${encodeURIComponent(webItem.id)}/settings?preview=true`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ properties: { speed: 2 } }),
      },
    );
    expect(webPreviewRes.status).toBe(200);
    const previewedWeb = ((await webPreviewRes.json()) as {
      wallpaper: { settings: WallpaperItemSettings };
    }).wallpaper;
    expect(previewedWeb.settings.properties).toEqual({ speed: 2 });

    const itemResetRes = await fetch(
      `${server.baseUrl}/api/wallpapers/${encodeURIComponent(videoItem.id)}/settings/reset`,
      { method: 'POST' },
    );
    expect(itemResetRes.status).toBe(200);
    expect(
      ((await itemResetRes.json()) as { wallpaper: { settings: WallpaperItemSettings } }).wallpaper
        .settings,
    ).toEqual(DEFAULT_WALLPAPER_ITEM_SETTINGS);

    // 5. Rename & delete active wallpaper clears activeWallpaperId and syncs again.
    const renameMissingRes = await fetch(
      `${server.baseUrl}/api/wallpapers/${encodeURIComponent('local:does-not-exist')}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Missing' }),
      },
    );
    expect(renameMissingRes.status).toBe(404);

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
    expect(syncedPayloads.at(-1)?.settings.activeWallpaperId).toBeNull();

    // 6. Global reset restores only global settings and leaves per-wallpaper overrides intact.
    const resetRes = await fetch(`${server.baseUrl}/api/settings/reset`, {
      method: 'POST',
    });
    expect(resetRes.status).toBe(200);
    expect(await resetRes.json()).toEqual(DEFAULT_GLOBAL_SETTINGS);

    const listAfterReset = (await (
      await fetch(`${server.baseUrl}/api/wallpapers`)
    ).json()) as { wallpapers: Array<{ id: string; settings: WallpaperItemSettings }> };
    const webAfterReset = listAfterReset.wallpapers.find((item) => item.id === webItem.id);
    expect(webAfterReset?.settings.darkness).toBe(0.1);
  });

  it('detects an already-running sidecar on the same port and falls back when another app occupies the port', async () => {
    const dataDir1 = await createTempDir();
    const dataDir2 = await createTempDir();
    // Point CDP at an unused port so the test never connects to a live Antigravity window on 9222.
    await writeFile(path.join(dataDir1, 'settings.json'), JSON.stringify({ cdpPort: 65432 }), 'utf8');
    await writeFile(path.join(dataDir2, 'settings.json'), JSON.stringify({ cdpPort: 65432 }), 'utf8');

    const firstSidecar = await startSidecar({
      port: 0,
      dataDir: dataDir1,
      injectorBundleCode: '',
    });
    runningSidecars.push(firstSidecar);

    await expect(
      startSidecar({
        port: firstSidecar.server.port,
        dataDir: dataDir2,
        injectorBundleCode: '',
      }),
    ).rejects.toThrow(SidecarAlreadyRunningError);

    // Occupy a port with an unrelated HTTP server to verify automatic fallback to an available port.
    const unrelatedServer = createServer((_req, res) => {
      res.statusCode = 404;
      res.end('unrelated');
    });
    runningRawServers.push(unrelatedServer);

    const occupiedPort = await new Promise<number>((resolve, reject) => {
      unrelatedServer.once('error', reject);
      unrelatedServer.listen(0, '127.0.0.1', () => {
        unrelatedServer.off('error', reject);
        resolve((unrelatedServer.address() as AddressInfo).port);
      });
    });

    const fallbackSidecar = await startSidecar({
      port: occupiedPort,
      dataDir: dataDir2,
      injectorBundleCode: '',
    });
    runningSidecars.push(fallbackSidecar);

    expect(fallbackSidecar.server.port).not.toBe(occupiedPort);
    expect(fallbackSidecar.server.port).toBeGreaterThan(0);
  });
});
