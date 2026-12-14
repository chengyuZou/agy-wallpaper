import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { decompressLz4Block, openPkgReader } from '../../../src/wallpapers/scene/index.js';

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'agy-scene-pkg-test-'));
  tempDirs.push(dir);
  return dir;
}

async function collectStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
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

interface SyntheticPkgFileInput {
  readonly path: string;
  readonly data: Buffer;
}

function buildSyntheticPkg(
  files: readonly SyntheticPkgFileInput[],
  formatVersion = 'PKGV0024',
): { readonly bytes: Buffer; readonly expectedDataBaseOffset: number } {
  const magicBytes = Buffer.from(formatVersion, 'utf8');
  const headerChunks: Buffer[] = [];

  const magicLenBuf = Buffer.alloc(4);
  magicLenBuf.writeInt32LE(magicBytes.length, 0);
  headerChunks.push(magicLenBuf, magicBytes);

  const countBuf = Buffer.alloc(4);
  countBuf.writeInt32LE(files.length, 0);
  headerChunks.push(countBuf);

  const payloadChunks: Buffer[] = [];
  let runningOffset = 0;

  for (const file of files) {
    const pathBytes = Buffer.from(file.path, 'utf8');
    const pathLenBuf = Buffer.alloc(4);
    pathLenBuf.writeInt32LE(pathBytes.length, 0);

    const metaBuf = Buffer.alloc(8);
    metaBuf.writeUInt32LE(runningOffset, 0);
    metaBuf.writeUInt32LE(file.data.length, 4);

    headerChunks.push(pathLenBuf, pathBytes, metaBuf);
    payloadChunks.push(file.data);
    runningOffset += file.data.length;
  }

  const headerBytes = Buffer.concat(headerChunks);
  return {
    bytes: Buffer.concat([headerBytes, ...payloadChunks]),
    expectedDataBaseOffset: headerBytes.length,
  };
}

describe('decompressLz4Block', () => {
  it('decompresses single-byte fills, non-overlapping copies, and overlapping RGBA repeats', () => {
    const overlapping = new Uint8Array([
      0x43,
      0x52, 0x47, 0x42, 0x41, // "RGBA"
      0x04, 0x00, // matchDistance = 4 (< matchLength 7)
    ]);
    expect(Buffer.from(decompressLz4Block(overlapping, 11)).toString('utf8')).toBe('RGBARGBARGB');

    const singleByteFill = new Uint8Array([
      0x1f,
      0x41, // 'A'
      0x01, 0x00, // matchDistance = 1
      0x01, // extra match length byte
    ]);
    expect(Buffer.from(decompressLz4Block(singleByteFill, 21)).toString('utf8')).toBe(
      'A'.repeat(21),
    );

    const prefix = 'ABCDEFGHIJKLMNOP';
    const nonOverlapping = new Uint8Array([
      0xf2,
      0x01,
      ...Buffer.from(prefix, 'ascii'),
      0x10, 0x00,
    ]);
    expect(Buffer.from(decompressLz4Block(nonOverlapping, 22)).toString('ascii')).toBe(
      `${prefix}ABCDEF`,
    );
  });

  it('rejects invalid distances or mismatched output sizes', () => {
    expect(() => decompressLz4Block(new Uint8Array([0x10, 0x41, 0x05, 0x00]), 5)).toThrow(
      'Invalid LZ4 match distance',
    );
    expect(() => decompressLz4Block(new Uint8Array([0x20, 0x41, 0x42]), 5)).toThrow(
      'LZ4 decoded 2 bytes, expected 5',
    );
  });
});

describe('openPkgReader', () => {
  it('parses directory table, exposes dataBaseOffset, reads files concurrently, and streams byte ranges', async () => {
    const rootDir = await createTempDir();
    const pkgPath = path.join(rootDir, 'scene.pkg');

    const built = buildSyntheticPkg([
      { path: 'scene.json', data: Buffer.from('{"objects":[]}', 'utf8') },
      { path: 'Materials\\Bg.tex', data: Buffer.from('0123456789abcdef', 'utf8') },
    ]);
    await writeFile(pkgPath, built.bytes);

    const reader = await openPkgReader(pkgPath);
    expect(reader.formatVersion).toBe('PKGV0024');
    expect(reader.dataBaseOffset).toBe(built.expectedDataBaseOffset);
    expect(Array.from(reader.files.values()).map((file) => file.path)).toEqual([
      'scene.json',
      'Materials/Bg.tex',
    ]);

    const bgFile = reader.findFile('materials/bg.tex');
    const sceneFile = reader.findFile('SCENE.JSON');
    expect(bgFile).not.toBeNull();
    expect(sceneFile).not.toBeNull();

    const [sceneBytes, bgBytes] = await Promise.all([
      reader.readFile(sceneFile!),
      reader.readFile(bgFile!),
    ]);
    expect(sceneBytes.toString('utf8')).toBe('{"objects":[]}');
    expect(bgBytes.toString('utf8')).toBe('0123456789abcdef');

    const partialStream = reader.createFileReadStream(bgFile!, { start: 4, end: 9 });
    expect((await collectStream(partialStream)).toString('utf8')).toBe('456789');
  });

  it('appends additional header chunks when directory table exceeds 64 KB', async () => {
    const rootDir = await createTempDir();
    const pkgPath = path.join(rootDir, 'large-header.pkg');

    // 1,200 entries with long paths (~80 KB header) exceed the 64 KB initial header chunk.
    const syntheticFiles: SyntheticPkgFileInput[] = [];
    for (let index = 0; index < 1200; index += 1) {
      syntheticFiles.push({
        path: `effects/layer_${index}/shaders/very_long_shader_name_${index}.frag`,
        data: Buffer.from(`payload-${index}`, 'utf8'),
      });
    }

    const built = buildSyntheticPkg(syntheticFiles);
    expect(built.expectedDataBaseOffset).toBeGreaterThan(64 * 1024);
    await writeFile(pkgPath, built.bytes);

    const reader = await openPkgReader(pkgPath);
    expect(reader.dataBaseOffset).toBe(built.expectedDataBaseOffset);
    expect(reader.files.size).toBe(1200);

    const first = reader.findFile(syntheticFiles[0]!.path)!;
    const last = reader.findFile(syntheticFiles[1199]!.path)!;
    expect((await reader.readFile(first)).toString('utf8')).toBe('payload-0');
    expect((await reader.readFile(last)).toString('utf8')).toBe('payload-1199');
  });
});
