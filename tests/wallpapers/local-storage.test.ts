import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PROJECT_JSON_FILE_NAME,
  deleteLocalWallpaper,
  importLocalWallpaper,
  importLocalWallpaperFolder,
  importLocalWallpapers,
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

  it('imports project.json folders intact, plain media folders non-recursively, and mixed batches with partial failures', async () => {
    const sourceRoot = await createTempDir();
    const localDir = await createTempDir();

    // Case 1: complete Wallpaper Engine style web folder with project.json and sibling assets.
    const webProjectDir = path.join(sourceRoot, 'clock-project');
    await mkdir(webProjectDir, { recursive: true });
    await writeFile(path.join(webProjectDir, 'index.html'), '<html></html>');
    await writeFile(path.join(webProjectDir, 'app.js'), 'console.log("clock")');
    await writeFile(
      path.join(webProjectDir, PROJECT_JSON_FILE_NAME),
      JSON.stringify({ title: 'Neon Clock', type: 'web', file: 'index.html' }),
    );

    const webResult = await importLocalWallpaperFolder(localDir, webProjectDir);
    expect(webResult.failed).toEqual([]);
    expect(webResult.imported).toHaveLength(1);
    const importedWeb = webResult.imported[0];
    expect(importedWeb?.mediaType).toBe('web');
    if (importedWeb?.mediaType === 'web') {
      await expect(access(path.join(importedWeb.rootDir, 'app.js'))).resolves.toBeUndefined();
    }

    // Case 2: plain media folder without project.json (top-level only, skips txt and nested dirs).
    const plainFolder = path.join(sourceRoot, 'my-pack');
    const nestedDir = path.join(plainFolder, 'nested');
    await mkdir(nestedDir, { recursive: true });
    await writeFile(path.join(plainFolder, 'sky.png'), 'png-bytes');
    await writeFile(path.join(plainFolder, 'ocean.mp4'), 'mp4-bytes');
    await writeFile(path.join(plainFolder, 'readme.txt'), 'ignore me');
    await writeFile(path.join(nestedDir, 'deep.png'), 'should-not-recurse');

    // Case 3: mixed batch with a single file, the plain folder, and an invalid file.
    const extraImage = path.join(sourceRoot, 'solo.webp');
    const invalidFile = path.join(sourceRoot, 'broken.txt');
    await writeFile(extraImage, 'webp-bytes');
    await writeFile(invalidFile, 'text');

    const batchResult = await importLocalWallpapers(localDir, [
      extraImage,
      plainFolder,
      invalidFile,
    ]);

    expect(batchResult.imported.map((item) => item.title).sort()).toEqual([
      'ocean',
      'sky',
      'solo',
    ]);
    expect(batchResult.failed).toHaveLength(1);
    expect(batchResult.failed[0]?.sourcePath).toBe(path.resolve(invalidFile));

    // Guard against copying localDir into itself or re-importing already-managed children.
    const selfImport = await importLocalWallpaperFolder(localDir, localDir);
    expect(selfImport.imported).toEqual([]);
    expect(selfImport.failed).toHaveLength(1);

    const existingWebDir = importedWeb?.mediaType === 'web' ? importedWeb.rootDir : '';
    const childFolderImport = await importLocalWallpaperFolder(localDir, existingWebDir);
    expect(childFolderImport.imported).toEqual([]);
    expect(childFolderImport.failed).toHaveLength(1);

    const existingImage = batchResult.imported.find((item) => item.mediaType === 'image');
    if (existingImage?.mediaType === 'image') {
      await expect(importLocalWallpaper(localDir, existingImage.filePath)).rejects.toThrow(
        'already inside the local wallpaper directory',
      );
    }
  });
});
