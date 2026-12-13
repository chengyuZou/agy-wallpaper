import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildWebWallpaperBaseHref,
  getMediaMimeType,
  inspectMediaFile,
  openMediaReadStream,
  resolveWallpaperAsset,
} from '../../src/media/index.js';
import { DEFAULT_WALLPAPER_ITEM_SETTINGS } from '../../src/wallpapers/index.js';
import type { ImageWallpaper, VideoWallpaper, WebWallpaper } from '../../src/wallpapers/index.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-wallpaper-media-test-'));
  tempDirs.push(dir);
  return dir;
}

async function readStreamToString(stream: AsyncIterable<Buffer | string>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe('getMediaMimeType', () => {
  it('maps common wallpaper media extensions and falls back to octet-stream', () => {
    expect(getMediaMimeType('bg.mp4')).toBe('video/mp4');
    expect(getMediaMimeType('witch.PNG')).toBe('image/png');
    expect(getMediaMimeType('hero.avif')).toBe('image/avif');
    expect(getMediaMimeType('font.ttf')).toBe('font/ttf');
    expect(getMediaMimeType('app.js')).toBe('text/javascript; charset=utf-8');
    expect(getMediaMimeType('archive.bin')).toBe('application/octet-stream');
  });
});

describe('resolveWallpaperAsset', () => {
  it('resolves entry, preview, and safe web sub-files while blocking traversal', () => {
    const imageWallpaper: ImageWallpaper = {
      id: 'local:img1',
      source: 'local',
      mediaType: 'image',
      title: 'Witch',
      settings: DEFAULT_WALLPAPER_ITEM_SETTINGS,
      filePath: path.resolve('/wallpapers/img1/witch.png'),
      previewImagePath: null,
    };

    const imageWithThumb: ImageWallpaper = {
      ...imageWallpaper,
      previewImagePath: path.resolve('/wallpapers/img1/preview.jpg'),
    };

    const videoWallpaper: VideoWallpaper = {
      id: 'steam:1001',
      source: 'steam',
      mediaType: 'video',
      title: 'Snow',
      settings: DEFAULT_WALLPAPER_ITEM_SETTINGS,
      filePath: path.resolve('/steam/1001/snow.mp4'),
      previewImagePath: null,
    };

    const webWallpaper: WebWallpaper = {
      id: 'steam:2002',
      source: 'steam',
      mediaType: 'web',
      title: 'Clock',
      settings: DEFAULT_WALLPAPER_ITEM_SETTINGS,
      rootDir: path.resolve('/steam/2002'),
      entryHtmlFile: 'dist/index.html',
      previewImagePath: path.resolve('/steam/2002/preview.jpg'),
      customProperties: [],
    };

    expect(resolveWallpaperAsset(imageWallpaper, { kind: 'preview' })).toBe(
      imageWallpaper.filePath,
    );
    expect(resolveWallpaperAsset(imageWithThumb, { kind: 'preview' })).toBe(
      imageWithThumb.previewImagePath,
    );
    expect(resolveWallpaperAsset(videoWallpaper, { kind: 'preview' })).toBeNull();
    expect(resolveWallpaperAsset(videoWallpaper, { kind: 'web-file', relativePath: 'a.js' })).toBeNull();

    expect(resolveWallpaperAsset(webWallpaper, { kind: 'entry' })).toBe(
      path.resolve('/steam/2002/dist/index.html'),
    );
    expect(
      resolveWallpaperAsset(webWallpaper, { kind: 'web-file', relativePath: 'dist/app.js' }),
    ).toBe(path.resolve('/steam/2002/dist/app.js'));
    // Child directories whose names start with ".." stay inside rootDir and must not be falsely blocked.
    expect(
      resolveWallpaperAsset(webWallpaper, { kind: 'web-file', relativePath: '..assets/app.js' }),
    ).toBe(path.resolve('/steam/2002/..assets/app.js'));

    expect(
      resolveWallpaperAsset(webWallpaper, { kind: 'web-file', relativePath: '../secret.txt' }),
    ).toBeNull();
    expect(
      resolveWallpaperAsset(webWallpaper, { kind: 'web-file', relativePath: 'a\0b.js' }),
    ).toBeNull();

    expect(buildWebWallpaperBaseHref({ id: 'steam:2002', entryHtmlFile: 'index.html' })).toBe(
      '/media/steam%3A2002/files/',
    );
    expect(
      buildWebWallpaperBaseHref({ id: 'steam:2002', entryHtmlFile: 'dist/sub folder/index.html' }),
    ).toBe('/media/steam%3A2002/files/dist/sub%20folder/');
  });
});

describe('inspectMediaFile and openMediaReadStream', () => {
  it('inspects metadata and reads full or partial byte ranges', async () => {
    const dir = await createTempDir();
    const videoFile = path.join(dir, 'sample.mp4');
    await writeFile(videoFile, '0123456789abcdef', 'utf8');

    const metadata = await inspectMediaFile(videoFile);
    expect(metadata).not.toBeNull();
    expect(metadata?.sizeBytes).toBe(16);
    expect(metadata?.mimeType).toBe('video/mp4');
    expect(metadata?.etag).toMatch(/^W\/"16-\d+"$/);

    const fullContent = await readStreamToString(openMediaReadStream(videoFile));
    expect(fullContent).toBe('0123456789abcdef');

    const sliceContent = await readStreamToString(
      openMediaReadStream(videoFile, { start: 4, end: 9 }),
    );
    expect(sliceContent).toBe('456789');

    expect(await inspectMediaFile(path.join(dir, 'missing.mp4'))).toBeNull();
  });
});
