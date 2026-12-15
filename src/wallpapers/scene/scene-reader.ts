import { open, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { getErrorCode } from '../../platform/fs-helpers.js';
import { openPkgReader } from './pkg-reader.js';
import type { PkgFile, PkgReader } from './pkg-reader.js';
import {
  TEX_HEADER_PEEK_BYTES,
  decodeTexMip,
  inspectTexHeader,
} from './tex-decoder.js';
import type { TexPixelFormat } from './tex-decoder.js';

const DEFAULT_MAX_CACHED_PKGS = 4;

// Texture metadata attached to decoded or streamed .tex files for WebGL2 upload and UV clamping.
export type SceneTexInfo =
  | {
      readonly kind: 'video';
      readonly width: number;
      readonly height: number;
      readonly imageWidth: number;
      readonly imageHeight: number;
      readonly flags: number;
    }
  | {
      readonly kind: 'encoded-image';
      readonly width: number;
      readonly height: number;
      readonly imageWidth: number;
      readonly imageHeight: number;
      readonly flags: number;
    }
  | {
      readonly kind: 'texture';
      readonly format: TexPixelFormat;
      readonly width: number;
      readonly height: number;
      readonly imageWidth: number;
      readonly imageHeight: number;
      readonly flags: number;
    };

// Resolved content of one file inside a scene .pkg archive: either a zero-copy byte slice on disk
// (plain files and embedded MP4s) or decoded bytes in memory (embedded PNG/JPG and raw/DXT textures).
export type SceneFileContent =
  | {
      readonly kind: 'pkg-slice';
      // Absolute disk path to the .pkg archive.
      readonly pkgFilePath: string;
      // Absolute byte offset inside the .pkg file (includes dataBaseOffset and any .tex header offset).
      readonly byteOffset: number;
      readonly byteLength: number;
      // 'video/mp4' for embedded MP4 .tex files; null for non-.tex files so the caller resolves MIME from archivePath.
      readonly mimeType: string | null;
      readonly archivePath: string;
      readonly mtimeMs: number;
      readonly tex: SceneTexInfo | null;
    }
  | {
      readonly kind: 'bytes';
      readonly bytes: Uint8Array;
      readonly mimeType: string;
      readonly archivePath: string;
      readonly mtimeMs: number;
      readonly tex: SceneTexInfo;
    };

export interface SceneReader {
  readFile(pkgFilePath: string, relativePath: string): Promise<SceneFileContent | null>;
}

interface CachedPkgReader {
  readonly mtimeMs: number;
  readonly sizeBytes: number;
  // Shared promise so concurrent requests on cold load parse the .pkg header only once.
  readonly readerPromise: Promise<PkgReader>;
}

async function readExactBytesAt(
  handle: FileHandle,
  fileOffset: number,
  byteLength: number,
  description: string,
): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(byteLength);
  let totalRead = 0;

  while (totalRead < byteLength) {
    const { bytesRead } = await handle.read(
      buffer,
      totalRead,
      byteLength - totalRead,
      fileOffset + totalRead,
    );
    if (bytesRead === 0) {
      throw new Error(`Unexpected end of file while reading ${description}.`);
    }
    totalRead += bytesRead;
  }

  return buffer;
}

async function readTexFile(
  pkgFilePath: string,
  file: PkgFile,
  mtimeMs: number,
): Promise<SceneFileContent> {
  // Reuse one FileHandle for both the 256-byte header peek and optional mip0 read so Windows
  // never keeps the .pkg locked after this call returns.
  const handle = await open(pkgFilePath, 'r');
  try {
    const peekLength = Math.min(TEX_HEADER_PEEK_BYTES, file.byteLength);
    const headBytes = await readExactBytesAt(
      handle,
      file.byteOffset,
      peekLength,
      `TEX header "${file.path}"`,
    );
    const header = inspectTexHeader(headBytes, file.byteLength);

    if (header.isVideoMp4) {
      return {
        kind: 'pkg-slice',
        pkgFilePath,
        byteOffset: file.byteOffset + header.dataOffset,
        byteLength: header.byteLength,
        mimeType: 'video/mp4',
        archivePath: file.path,
        mtimeMs,
        tex: {
          kind: 'video',
          width: header.mipWidth,
          height: header.mipHeight,
          imageWidth: header.imageWidth,
          imageHeight: header.imageHeight,
          flags: header.flags,
        },
      };
    }

    const rawMipBytes = await readExactBytesAt(
      handle,
      file.byteOffset + header.dataOffset,
      header.byteLength,
      `TEX mip0 "${file.path}"`,
    );
    const decoded = decodeTexMip(header, rawMipBytes);

    if (decoded.kind === 'video') {
      return {
        kind: 'pkg-slice',
        pkgFilePath,
        byteOffset: file.byteOffset + decoded.dataOffset,
        byteLength: decoded.byteLength,
        mimeType: decoded.mime,
        archivePath: file.path,
        mtimeMs,
        tex: {
          kind: 'video',
          width: header.mipWidth,
          height: header.mipHeight,
          imageWidth: header.imageWidth,
          imageHeight: header.imageHeight,
          flags: header.flags,
        },
      };
    }

    if (decoded.kind === 'encoded-image') {
      return {
        kind: 'bytes',
        bytes: decoded.bytes,
        mimeType: decoded.mime,
        archivePath: file.path,
        mtimeMs,
        tex: {
          kind: 'encoded-image',
          width: header.mipWidth,
          height: header.mipHeight,
          imageWidth: header.imageWidth,
          imageHeight: header.imageHeight,
          flags: header.flags,
        },
      };
    }

    return {
      kind: 'bytes',
      bytes: decoded.bytes,
      mimeType: 'application/octet-stream',
      archivePath: file.path,
      mtimeMs,
      tex: {
        kind: 'texture',
        format: decoded.pixelFormat,
        width: decoded.width,
        height: decoded.height,
        imageWidth: header.imageWidth,
        imageHeight: header.imageHeight,
        flags: header.flags,
      },
    };
  } finally {
    await handle.close();
  }
}

// Creates a stateless-handle scene file reader that caches recent .pkg directory tables in memory
// (keyed by path + mtimeMs + size) and decodes .tex textures or slices embedded MP4s on demand.
export function createSceneReader(maxCachedPkgs = DEFAULT_MAX_CACHED_PKGS): SceneReader {
  const maxEntries = Math.max(1, Math.trunc(maxCachedPkgs));
  // Insertion-ordered map used as a small LRU cache of parsed .pkg directory tables (zero open FDs).
  const pkgCache = new Map<string, CachedPkgReader>();

  async function getPkgReader(
    pkgFilePath: string,
  ): Promise<{ readonly reader: PkgReader; readonly mtimeMs: number } | null> {
    let fileInfo;
    try {
      fileInfo = await stat(pkgFilePath);
    } catch (error) {
      const code = getErrorCode(error);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return null;
      }
      throw error;
    }

    if (!fileInfo.isFile()) {
      return null;
    }

    const cached = pkgCache.get(pkgFilePath);
    if (cached && cached.mtimeMs === fileInfo.mtimeMs && cached.sizeBytes === fileInfo.size) {
      // Refresh LRU order so the active wallpaper's package stays cached.
      pkgCache.delete(pkgFilePath);
      pkgCache.set(pkgFilePath, cached);
      try {
        const reader = await cached.readerPromise;
        return { reader, mtimeMs: fileInfo.mtimeMs };
      } catch {
        return null;
      }
    }

    const readerPromise = openPkgReader(pkgFilePath);
    const cachedPkg: CachedPkgReader = {
      mtimeMs: fileInfo.mtimeMs,
      sizeBytes: fileInfo.size,
      readerPromise,
    };
    pkgCache.set(pkgFilePath, cachedPkg);

    while (pkgCache.size > maxEntries) {
      const oldestKey = pkgCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      pkgCache.delete(oldestKey);
    }

    try {
      const reader = await readerPromise;
      return { reader, mtimeMs: fileInfo.mtimeMs };
    } catch (error) {
      // Evict failed opens so a transient I/O error does not permanently poison the cache.
      if (pkgCache.get(pkgFilePath) === cachedPkg) {
        pkgCache.delete(pkgFilePath);
      }
      console.warn(`[agy-wallpaper] Failed to open scene package "${pkgFilePath}":`, error);
      return null;
    }
  }

  async function readFile(
    pkgFilePath: string,
    relativePath: string,
  ): Promise<SceneFileContent | null> {
    const loaded = await getPkgReader(pkgFilePath);
    if (!loaded) {
      return null;
    }

    const { reader, mtimeMs } = loaded;
    const file = reader.findFile(relativePath);
    if (!file) {
      return null;
    }

    if (!file.path.toLowerCase().endsWith('.tex')) {
      return {
        kind: 'pkg-slice',
        pkgFilePath,
        byteOffset: file.byteOffset,
        byteLength: file.byteLength,
        mimeType: null,
        archivePath: file.path,
        mtimeMs,
        tex: null,
      };
    }

    try {
      return await readTexFile(pkgFilePath, file, mtimeMs);
    } catch (error) {
      console.warn(
        `[agy-wallpaper] Failed to decode TEX "${file.path}" in "${pkgFilePath}":`,
        error,
      );
      return null;
    }
  }

  return { readFile };
}
