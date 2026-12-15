import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createWallpaperApp } from '../../../src/server/index.js';
import { createSettingsStore } from '../../../src/settings/index.js';
import {
  DEFAULT_WALLPAPER_ITEM_SETTINGS,
  TEX_FLAG_CLAMP_UV,
  TEX_FLAG_VIDEO_MP4,
  createSceneReader,
  readProjectDir,
} from '../../../src/wallpapers/index.js';
import type { SceneWallpaper, WallpaperCollection } from '../../../src/wallpapers/index.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-scene-reader-test-'));
  tempDirs.push(dir);
  return dir;
}

function buildSyntheticPkg(entries: ReadonlyArray<{ path: string; data: Uint8Array }>): Buffer {
  const versionBytes = Buffer.from('PKGV0001', 'utf8');
  const headerChunks: Buffer[] = [];
  const dataChunks: Buffer[] = [];

  const versionLen = Buffer.alloc(4);
  versionLen.writeInt32LE(versionBytes.length, 0);
  headerChunks.push(versionLen, versionBytes);

  const countBuf = Buffer.alloc(4);
  countBuf.writeInt32LE(entries.length, 0);
  headerChunks.push(countBuf);

  let dataOffset = 0;
  for (const entry of entries) {
    const pathBytes = Buffer.from(entry.path, 'utf8');
    const pathLenBuf = Buffer.alloc(4);
    pathLenBuf.writeInt32LE(pathBytes.length, 0);
    const metaBuf = Buffer.alloc(8);
    metaBuf.writeInt32LE(dataOffset, 0);
    metaBuf.writeInt32LE(entry.data.byteLength, 4);
    headerChunks.push(pathLenBuf, pathBytes, metaBuf);
    dataChunks.push(Buffer.from(entry.data));
    dataOffset += entry.data.byteLength;
  }

  return Buffer.concat([...headerChunks, ...dataChunks]);
}

function buildSyntheticTex(options: {
  readonly formatId: number;
  readonly flags?: number;
  readonly width: number;
  readonly height: number;
  readonly imageWidth?: number;
  readonly imageHeight?: number;
  readonly isVideoMp4?: boolean;
  readonly payload: Uint8Array;
}): Buffer {
  const chunks: Buffer[] = [];
  const pushU32 = (value: number) => {
    const buf = Buffer.alloc(4);
    buf.writeUInt32LE(value >>> 0, 0);
    chunks.push(buf);
  };

  chunks.push(Buffer.from('TEXV0005\0', 'ascii'));
  chunks.push(Buffer.from('TEXI0001\0', 'ascii'));
  pushU32(options.formatId);
  pushU32(options.flags ?? 0);
  pushU32(options.width);
  pushU32(options.height);
  pushU32(options.imageWidth ?? options.width);
  pushU32(options.imageHeight ?? options.height);
  pushU32(0);

  chunks.push(Buffer.from('TEXB0004\0', 'ascii'));
  pushU32(1); // imageCount
  pushU32(0); // freeImageFormat
  pushU32(options.isVideoMp4 ? 1 : 0);
  pushU32(1); // mipCount
  pushU32(options.width);
  pushU32(options.height);
  pushU32(0); // uncompressed
  pushU32(0); // decompressedSize
  pushU32(options.payload.byteLength);
  chunks.push(Buffer.from(options.payload));

  return Buffer.concat(chunks);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('readProjectDir for scene wallpapers', () => {
  it('validates scene.pkg and ignores loose scene directories without a .pkg archive', async () => {
    const rootDir = await createTempDir();

    // 1. Valid packaged scene wallpaper.
    const validDir = path.join(rootDir, 'valid-scene');
    await mkdir(validDir, { recursive: true });
    await writeFile(
      path.join(validDir, 'project.json'),
      JSON.stringify({
        title: 'Night Sky',
        type: 'scene',
        file: 'scene.json',
        preview: 'preview.jpg',
        general: {
          properties: {
            bloom: { text: 'Bloom', type: 'bool', value: true, order: 1 },
          },
        },
      }),
      'utf8',
    );
    await writeFile(path.join(validDir, 'preview.jpg'), 'thumb', 'utf8');
    await writeFile(
      path.join(validDir, 'scene.pkg'),
      buildSyntheticPkg([{ path: 'scene.json', data: Buffer.from('{"objects":[]}', 'utf8') }]),
    );

    const parsed = await readProjectDir({
      source: 'steam',
      itemId: '9001',
      itemDir: validDir,
      allowedTypes: new Set(['scene']),
    });
    expect(parsed).toEqual({
      id: 'steam:9001',
      source: 'steam',
      mediaType: 'scene',
      title: 'Night Sky',
      pkgFilePath: path.resolve(path.join(validDir, 'scene.pkg')),
      sceneFile: 'scene.json',
      previewImagePath: path.resolve(path.join(validDir, 'preview.jpg')),
      customProperties: [
        { key: 'bloom', label: 'Bloom', order: 1, type: 'bool', defaultValue: true },
      ],
    });

    // 2. Loose scene.json without .pkg must be ignored.
    const looseDir = path.join(rootDir, 'loose-scene');
    await mkdir(looseDir, { recursive: true });
    await writeFile(
      path.join(looseDir, 'project.json'),
      JSON.stringify({ title: 'Loose', type: 'scene', file: 'scene.json' }),
      'utf8',
    );
    await writeFile(path.join(looseDir, 'scene.json'), '{"objects":[]}', 'utf8');

    expect(
      await readProjectDir({
        source: 'steam',
        itemId: '9002',
        itemDir: looseDir,
        allowedTypes: new Set(['scene']),
      }),
    ).toBeNull();

    // 3. .pkg missing declared sceneFile must be rejected.
    const brokenDir = path.join(rootDir, 'broken-scene');
    await mkdir(brokenDir, { recursive: true });
    await writeFile(
      path.join(brokenDir, 'project.json'),
      JSON.stringify({ title: 'Broken', type: 'scene', file: 'scene.json' }),
      'utf8',
    );
    await writeFile(
      path.join(brokenDir, 'scene.pkg'),
      buildSyntheticPkg([{ path: 'other.json', data: Buffer.from('{}', 'utf8') }]),
    );

    expect(
      await readProjectDir({
        source: 'steam',
        itemId: '9003',
        itemDir: brokenDir,
        allowedTypes: new Set(['scene']),
      }),
    ).toBeNull();
  });
});

describe('createSceneReader and scene media HTTP routes', () => {
  it('serves scene.json, plain files, raw textures, embedded images, and ranged MP4 slices', async () => {
    const rootDir = await createTempDir();
    const pkgFilePath = path.join(rootDir, 'scene.pkg');
    const settingsFilePath = path.join(rootDir, 'settings.json');

    const sceneJsonBytes = Buffer.from('{"camera":{"origin":"0 0 0"}}', 'utf8');
    const shaderBytes = Buffer.from('void main() { gl_FragColor = vec4(1.0); }', 'utf8');
    const rgbaPixels = Buffer.from([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 255, 1, 2, 3, 255]);
    const rawTexBytes = buildSyntheticTex({
      formatId: 0,
      flags: TEX_FLAG_CLAMP_UV,
      width: 2,
      height: 2,
      imageWidth: 2,
      imageHeight: 1,
      payload: rgbaPixels,
    });
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xaa, 0xbb]);
    const pngTexBytes = buildSyntheticTex({
      formatId: 0,
      width: 64,
      height: 32,
      payload: fakePng,
    });
    const fakeMp4 = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x01, 0x02, 0x03,
      0x04,
    ]);
    const mp4TexBytes = buildSyntheticTex({
      formatId: 0,
      flags: TEX_FLAG_VIDEO_MP4,
      width: 1920,
      height: 1080,
      isVideoMp4: true,
      payload: fakeMp4,
    });

    await writeFile(
      pkgFilePath,
      buildSyntheticPkg([
        { path: 'scene.json', data: sceneJsonBytes },
        { path: 'shaders/demo.frag', data: shaderBytes },
        { path: 'materials/bg.tex', data: rawTexBytes },
        { path: 'materials/photo.tex', data: pngTexBytes },
        { path: 'materials/clip.tex', data: mp4TexBytes },
      ]),
    );

    // Direct SceneReader unit verification.
    const reader = createSceneReader();
    const mp4Slice = await reader.readFile(pkgFilePath, 'materials/clip.tex');
    expect(mp4Slice?.kind).toBe('pkg-slice');
    if (mp4Slice?.kind === 'pkg-slice') {
      expect(mp4Slice.mimeType).toBe('video/mp4');
      expect(mp4Slice.byteLength).toBe(fakeMp4.byteLength);
      expect(mp4Slice.tex?.kind).toBe('video');
    }

    // HTTP route verification through createWallpaperApp.
    const sceneWallpaper: SceneWallpaper = {
      id: 'steam:9001',
      source: 'steam',
      mediaType: 'scene',
      title: 'Demo Scene',
      settings: DEFAULT_WALLPAPER_ITEM_SETTINGS,
      pkgFilePath,
      sceneFile: 'scene.json',
      previewImagePath: null,
      customProperties: [],
    };
    const stubCollection = {
      listWallpapers: async () => [sceneWallpaper],
      findWallpaperById: async (id: string) => (id === sceneWallpaper.id ? sceneWallpaper : null),
    } as unknown as WallpaperCollection;

    const app = createWallpaperApp({
      wallpapers: stubCollection,
      settingsStore: createSettingsStore(settingsFilePath),
      getCdpStatus: () => ({
        state: 'waiting',
        cdpPort: 9222,
        connectedWindowCount: 0,
        lastError: null,
      }),
      syncToWindows: async () => {},
      updateCdpPort: async () => {},
      uiDistDir: null,
      getAllowedPort: () => 41234,
    });

    const baseHeaders = {
      Host: '127.0.0.1:41234',
      Origin: 'vscode-file://vscode-app',
    };

    // 1. Main route GET /media/:id returns scene.json with CORS *.
    const sceneRes = await app.request('http://127.0.0.1:41234/media/steam%3A9001', {
      headers: baseHeaders,
    });
    expect(sceneRes.status).toBe(200);
    expect(sceneRes.headers.get('content-type')).toContain('application/json');
    expect(sceneRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(await sceneRes.text()).toBe(sceneJsonBytes.toString('utf8'));

    // 2. Plain shader file supports text/plain and 206 Range.
    const shaderRes = await app.request(
      'http://127.0.0.1:41234/media/steam%3A9001/files/shaders/demo.frag',
      { headers: { ...baseHeaders, Range: 'bytes=0-10' } },
    );
    expect(shaderRes.status).toBe(206);
    expect(shaderRes.headers.get('content-type')).toContain('text/plain');
    expect(shaderRes.headers.get('content-range')).toBe(`bytes 0-10/${shaderBytes.byteLength}`);
    expect(await shaderRes.text()).toBe('void main()');

    // 3. Raw RGBA texture returns binary body + X-Tex-* metadata headers exposed for CORS.
    const texRes = await app.request(
      'http://127.0.0.1:41234/media/steam%3A9001/files/materials/bg.tex',
      { headers: baseHeaders },
    );
    expect(texRes.status).toBe(200);
    expect(texRes.headers.get('content-type')).toBe('application/octet-stream');
    expect(texRes.headers.get('access-control-expose-headers')).toContain('X-Tex-Format');
    expect(texRes.headers.get('x-tex-kind')).toBe('texture');
    expect(texRes.headers.get('x-tex-format')).toBe('rgba8888');
    expect(texRes.headers.get('x-tex-width')).toBe('2');
    expect(texRes.headers.get('x-tex-height')).toBe('2');
    expect(texRes.headers.get('x-tex-image-width')).toBe('2');
    expect(texRes.headers.get('x-tex-image-height')).toBe('1');
    expect(texRes.headers.get('x-tex-flags')).toBe(String(TEX_FLAG_CLAMP_UV));
    expect(Buffer.from(await texRes.arrayBuffer())).toEqual(rgbaPixels);

    // 4. Embedded PNG .tex returns image/png + X-Tex-Kind: encoded-image.
    const pngRes = await app.request(
      'http://127.0.0.1:41234/media/steam%3A9001/files/materials/photo.tex',
      { headers: baseHeaders },
    );
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get('content-type')).toBe('image/png');
    expect(pngRes.headers.get('x-tex-kind')).toBe('encoded-image');
    expect(Buffer.from(await pngRes.arrayBuffer())).toEqual(fakePng);

    // 5. Embedded MP4 .tex streams exact Range slice with video/mp4 + X-Tex-Kind: video.
    const mp4Res = await app.request(
      'http://127.0.0.1:41234/media/steam%3A9001/files/materials/clip.tex',
      { headers: { ...baseHeaders, Range: 'bytes=4-7' } },
    );
    expect(mp4Res.status).toBe(206);
    expect(mp4Res.headers.get('content-type')).toBe('video/mp4');
    expect(mp4Res.headers.get('x-tex-kind')).toBe('video');
    expect(mp4Res.headers.get('content-range')).toBe(`bytes 4-7/${fakeMp4.byteLength}`);
    expect(Buffer.from(await mp4Res.arrayBuffer()).toString('ascii')).toBe('ftyp');
  });
});
