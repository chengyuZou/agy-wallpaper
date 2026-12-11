import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PROJECT_JSON_FILE_NAME,
  deleteLocalWallpaper,
  importLocalWallpaper,
  renameLocalWallpaper,
  scanLocalWallpapers,
} from '../../src/wallpapers/index.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-wallpaper-local-test-'));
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

describe('local wallpaper scan and management', () => {
  it('imports into Wallpaper Engine style project.json folders, renames, and deletes', async () => {
    const sourceDir = await createTempDir();
    const localDir = await createTempDir();

    const imageSource = path.join(sourceDir, 'witch.png');
    const videoSource = path.join(sourceDir, 'rain.mp4');
    await writeFile(imageSource, 'png-bytes');
    await writeFile(videoSource, 'mp4-bytes');

    const importedImage = await importLocalWallpaper(localDir, imageSource);
    const importedVideo = await importLocalWallpaper(localDir, videoSource, 'Rainy Window');

    expect(importedImage.source).toBe('local');
    expect(importedImage.mediaType).toBe('image');
    expect(importedImage.title).toBe('witch');
    expect(importedImage.fileName).toBe('witch.png');
    expect(path.basename(importedImage.filePath)).toBe('witch.png');

    // Verify project.json matches Wallpaper Engine format inside the random-ID folder.
    const imageProjectDir = path.dirname(importedImage.filePath);
    const savedProjectJson = JSON.parse(
      await readFile(path.join(imageProjectDir, PROJECT_JSON_FILE_NAME), 'utf8'),
    );
    expect(savedProjectJson).toEqual({
      title: 'witch',
      type: 'image',
      file: 'witch.png',
    });

    expect(importedVideo.mediaType).toBe('video');
    expect(importedVideo.title).toBe('Rainy Window');
    if (importedVideo.mediaType === 'video') {
      expect(importedVideo.previewImagePath).toBeNull();
    }

    const renamedImage = await renameLocalWallpaper(localDir, importedImage.id, 'Snow Witch');
    expect(renamedImage.title).toBe('Snow Witch');
    if (renamedImage.mediaType === 'image') {
      expect(renamedImage.filePath).toBe(importedImage.filePath);
    }

    const listed = await scanLocalWallpapers(localDir);
    expect(listed.map((item) => item.title)).toEqual(['Rainy Window', 'Snow Witch']);

    const videoProjectDir = path.dirname(importedVideo.filePath);
    const deleted = await deleteLocalWallpaper(localDir, importedVideo.id);
    expect(deleted).toBe(true);
    await expect(access(videoProjectDir)).rejects.toThrow();

    const afterDelete = await scanLocalWallpapers(localDir);
    expect(afterDelete).toHaveLength(1);
    expect(afterDelete[0]?.id).toBe(importedImage.id);
  });

  it('rejects unsupported extensions, recognizes copied web folders, and surfaces loose root files', async () => {
    const sourceDir = await createTempDir();
    const localDir = await createTempDir();

    const badSource = path.join(sourceDir, 'notes.txt');
    await writeFile(badSource, 'hello');

    await expect(importLocalWallpaper(localDir, badSource)).rejects.toThrow(
      'Unsupported wallpaper file type',
    );

    const droppedImage = path.join(localDir, 'manual-art.webp');
    await writeFile(droppedImage, 'webp-bytes');

    const copiedWebDir = path.join(localDir, 'custom-clock');
    await mkdir(copiedWebDir, { recursive: true });
    await writeFile(path.join(copiedWebDir, 'index.html'), '<html></html>');
    await writeFile(
      path.join(copiedWebDir, PROJECT_JSON_FILE_NAME),
      JSON.stringify({ title: 'Custom Clock', type: 'web', file: 'index.html' }),
    );

    const listed = await scanLocalWallpapers(localDir);
    expect(listed).toEqual([
      {
        id: 'local:custom-clock',
        source: 'local',
        mediaType: 'web',
        title: 'Custom Clock',
        rootDir: path.resolve(copiedWebDir),
        entryHtmlFile: 'index.html',
        previewImagePath: null,
      },
      {
        id: 'local:manual-art.webp',
        source: 'local',
        mediaType: 'image',
        title: 'manual-art',
        fileName: 'manual-art.webp',
        filePath: droppedImage,
      },
    ]);
  });
});
